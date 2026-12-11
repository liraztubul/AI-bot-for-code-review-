/**
 * Analysis routes — the two AI-powered audits.
 *
 *  - POST /:projectId/analyze            -> two-agent review over 13 criteria (services/review.js)
 *  - POST /:projectId/check-requirements -> compliance vs. the requirements doc
 *
 * Both pull the repo's code via the shared GitHub service (so branch/subpath are
 * handled identically) and call Gemini through the key-pool failover helper.
 * Both are rate limited because each call is expensive and the routes are open.
 * Mounted at /api/projects.
 */
const express = require('express');
const fs = require('fs');
const router = express.Router();
const Project = require('../models/Project');
const { executeWithFallback } = require('../services/ai');
const { getRepoContext, fetchRepoTree } = require('../services/github');
const { selectCodeFiles, fetchCodeFiles, loadCodeFiles } = require('../services/codeFiles');
const rateLimit = require('../middleware/rateLimit');
const { extractRequirementsText } = require('../services/requirements');
const { parseAiJson } = require('../services/aiJson');
const { runReview } = require('../services/review');
const { normalizeReviewerInput, runSecondReview } = require('../services/secondReview');
const { CRITERIA_NAMES } = require('../services/rubric');
const { startReview, usage } = require('../services/reviewGuard');

// Per-IP throttle shared by both AI endpoints. Generous enough for legitimate
// re-runs, low enough to stop a runaway loop from draining the Gemini quota.
// NOTE: keyed by IP, so a whole class behind one NAT shares the budget — tune
// `max` for your cohort, or switch to auth-based keying if that becomes a problem.
const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 40,
  message: 'Too many AI requests from this network. Please wait a few minutes and try again.'
});

/**
 * Concatenates the fetched files into one labelled blob for the prompt.
 * `numbered` prefixes each line with its number so the model can cite lines.
 */
async function fetchCodebaseText(ctx, files, { numbered }) {
  const fetched = await fetchCodeFiles(ctx, files);
  return fetched.map(({ path, content }) => {
    const body = numbered
      ? content.split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n')
      : content;
    return `\n--- FILE: ${path} ---\n${body}\n`;
  }).join('');
}

/**
 * Resolves the repo and downloads the code files to review (same selection for
 * the first and the second review). Returns { codeFiles, skippedFiles } or { status, error }.
 */
async function loadReviewFiles(githubUrl) {
  const ctx = await getRepoContext(githubUrl);
  if (!ctx) return { status: 400, error: 'Invalid GitHub URL' };
  // At most 100 files, in priority order; review.js then fits whole files into the size limit
  const { codeFiles, skippedFiles } = await loadCodeFiles(ctx, await fetchRepoTree(ctx), 100);
  if (!codeFiles.length) return { status: 400, error: 'No reviewable code files found in this repository.' };
  return { codeFiles, skippedFiles };
}

/**
 * One cost line per review (also when it fails): Gemini calls and approximate prompt
 * characters (~4 characters per token). Retries of 5xx errors inside ai.js are not counted.
 */
function logCost(projectId, kind, startedAt, outcome, stats) {
  const { used, max } = usage(projectId);
  const chars = stats?.promptChars || 0;
  console.log(`[cost] project ${projectId} ${kind}: ${outcome}, ${stats?.geminiCalls || 0} Gemini calls, ~${chars} prompt chars (~${Math.round(chars / 4)} tokens), ${((Date.now() - startedAt) / 1000).toFixed(1)}s, reviews in 24h: ${used}/${max || 'no limit'}`);
}

/** 409 (already running) and 429 (daily limit) from the review guard. */
function sendGuardError(res, error) {
  if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
  return res.status(error.status).json({ error: error.message });
}

/** Maps known failure modes to a tidy HTTP response; returns true if it handled it. */
function handleAiError(res, error, fallbackMsg) {
  if (error.code === 'AI_BAD_JSON') {
    res.status(502).json({ error: 'The AI returned an unexpected response. Please try again.' });
    return true;
  }
  if (error.message && error.message.includes('503')) {
    res.status(503).json({ error: 'The AI model is currently experiencing high demand. Please try again in a few moments.' });
    return true;
  }
  if (error.status) {
    res.status(error.status).json({ error: error.message });
    return true;
  }
  res.status(500).json({ error: fallbackMsg });
  return true;
}

// API Endpoint to run the two-agent review (first review)
router.post('/:projectId/analyze', aiLimiter, async (req, res) => {
  let release = null;
  let refund = false;
  let startedAt = null;
  try {
    const project = await Project.findById(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    // Cost guard: one review at a time per project, and a daily limit (409 / 429)
    try {
      release = startReview(project._id, 'analyze');
    } catch (guardErr) {
      return sendGuardError(res, guardErr);
    }

    // 1-2. Resolve the repo and download the code files (no AI cost yet: refund on failure)
    refund = true;
    const loaded = await loadReviewFiles(project.githubUrl);
    if (loaded.error) return res.status(loaded.status).json({ error: loaded.error });
    const { codeFiles, skippedFiles } = loaded;

    // 3. Two agents review, then argue (max 3 rounds)
    refund = false;
    startedAt = new Date();
    let analysisResults, meta;
    try {
      ({ results: analysisResults, meta } = await runReview(codeFiles, { label: `project ${project._id}`, skippedFiles }));
    } catch (err) {
      // A size-limit 400 is thrown before any Gemini call: do not count it
      if (!err.costStats) refund = true;
      else logCost(project._id, 'analyze', startedAt, `failed (${err.code || err.status || err.message})`, err.costStats);
      throw err;
    }
    logCost(project._id, 'analyze', startedAt, 'ok', meta);

    // 4. Save results to DB; a new first review invalidates the old reviewer response and second review
    project.analysisResults = analysisResults;
    project.argumentLog = { ...meta, startedAt, finishedAt: new Date() };
    project.reviewerResponse = null;
    project.secondReview = null;
    await project.save();

    // Push the fresh scorecard to everyone viewing this project + the dashboard.
    const io = req.app.get('io');
    if (io) {
      io.to(`project_${project._id}`).emit('projectUpdated', project);
      io.to('lecturers').emit('projectUpdated', project);
    }

    // argumentLog carries filesIncluded / filesTotal / skippedFiles / truncated
    res.json({ analysisResults, argumentLog: project.argumentLog });
  } catch (error) {
    console.error('Error analyzing project:', error);
    handleAiError(res, error, 'Failed to analyze project');
  } finally {
    if (release) release({ refund });
  }
});

// API Endpoint for the second review: the same two agents review again, taking the human
// reviewer's response into account, and argue again (services/secondReview.js)
// Body: { general?: string, perCriterion?: { [criterion]: string } } (at least one non-empty)
router.post('/:projectId/second-review', aiLimiter, async (req, res) => {
  let release = null;
  let refund = false;
  try {
    const project = await Project.findById(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const firstReview = project.analysisResults || [];
    if (firstReview.length !== CRITERIA_NAMES.length || !firstReview.every(r => r.status)) {
      return res.status(400).json({ error: 'Run the two-agent review first.' });
    }

    const input = normalizeReviewerInput(req.body);
    if (!input) {
      return res.status(400).json({ error: 'Write a response: a general comment or at least one note on a criterion.' });
    }

    // Cost guard before anything is saved, so a rejected request changes nothing (409 / 429)
    try {
      release = startReview(project._id, 'second-review');
    } catch (guardErr) {
      return sendGuardError(res, guardErr);
    }
    refund = true; // until the AI is called

    // Save the reviewer's text first so it is not lost if the AI call fails
    project.reviewerResponse = { ...input, submittedAt: new Date() };
    project.secondReview = null;
    await project.save();

    // The agents review the full code again (same file selection and size cap as the first review)
    const loaded = await loadReviewFiles(project.githubUrl);
    if (loaded.error) return res.status(loaded.status).json({ error: loaded.error });

    refund = false;
    const startedAt = new Date();
    let result;
    try {
      result = await runSecondReview(firstReview, input, loaded.codeFiles, { label: `project ${project._id} second review`, skippedFiles: loaded.skippedFiles });
    } catch (err) {
      if (!err.costStats) refund = true;
      else logCost(project._id, 'second-review', startedAt, `failed (${err.code || err.status || err.message})`, err.costStats);
      throw err;
    }
    logCost(project._id, 'second-review', startedAt, 'ok', result.meta);
    project.secondReview = { ...result, startedAt, finishedAt: new Date() };
    await project.save();

    const io = req.app.get('io');
    if (io) {
      io.to(`project_${project._id}`).emit('projectUpdated', project);
      io.to('lecturers').emit('projectUpdated', project);
    }

    res.json(project.secondReview);
  } catch (error) {
    console.error('Error running second review:', error);
    handleAiError(res, error, 'Failed to run the second review');
  } finally {
    if (release) release({ refund });
  }
});

// API Endpoint to check requirements against codebase
router.post('/:projectId/check-requirements', aiLimiter, async (req, res) => {
  try {
    const project = await Project.findById(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    // Prefer the requirements text stored in the DB; fall back to the on-disk
    // file for projects uploaded before that field existed.
    let requirementsText = project.requirementsText;
    if (!requirementsText && project.requirementsFilePath && fs.existsSync(project.requirementsFilePath)) {
      requirementsText = await extractRequirementsText(project.requirementsFilePath, project.requirementsFileName);
    }
    if (!requirementsText) {
      return res.status(400).json({ error: 'Requirements document not found.' });
    }

    // 1. Get default branch & tree
    const ctx = await getRepoContext(project.githubUrl);
    if (!ctx) return res.status(400).json({ error: 'Invalid GitHub URL' });

    const tree = await fetchRepoTree(ctx);
    // Filter to code files only
    // Take top 15 files to avoid massive context
    const files = selectCodeFiles(tree, ctx, 15); // smaller sample to bound context
    // 2. Fetch code for these files
    const fullCodebase = await fetchCodebaseText(ctx, files, { numbered: false });

    // 3. Prepare AI Prompt
    const prompt = `You are an expert technical auditor.
I will provide you with a requirements document and a codebase.
Compare the codebase against the requirements document and determine compliance.

REQUIREMENTS DOCUMENT:
${requirementsText.slice(0, 10000)}

CODEBASE:
${fullCodebase.slice(0, 50000)}

Return ONLY a valid JSON object matching exactly this structure:
{
  "overallStatus": "Pass" | "Partial" | "Fail",
  "score": <number 0-100>,
  "summary": "<string explaining the result>",
  "criticalIssues": ["<string issue>", ...],
  "missingFeatures": ["<string missing feature>", ...],
  "implementedFeatures": ["<string implemented feature>", ...]
}
`;

    // 4. Run AI Analysis
    const aiText = await executeWithFallback(async (genAI) => {
      const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
      const result = await model.generateContent(prompt);
      return result.response.text();
    });

    // Clean up markdown formatting if returned
    const requirementsResults = parseAiJson(aiText);

    // Save to DB
    project.requirementsCheckResults = requirementsResults;
    await project.save();

    const io = req.app.get('io');
    if (io) {
      io.to(`project_${project._id}`).emit('projectUpdated', project);
      io.to('lecturers').emit('projectUpdated', project);
    }

    res.json(requirementsResults);
  } catch (error) {
    console.error('Error checking requirements:', error);
    handleAiError(res, error, 'Failed to check requirements');
  }
});

module.exports = router;
