/**
 * Second review: one Gemini request by a "Lead Reviewer" that reads the first
 * (two-agent) review, the human reviewer's response, and the code snippets the
 * findings cite, and returns the final per-criterion verdict plus a summary.
 * MOCK_AI=1 returns a deterministic fake result.
 */
const { SHARED_RULES, isMockAi, requestJson, badOutput, clampRating } = require('./agents');
const { CRITERIA_NAMES, normalizeCriterionName, rubricText } = require('./rubric');

const LEAD_REVIEWER = {
  id: 'lead',
  name: 'Lead Reviewer',
  temperature: 0.3,
  systemInstruction: `You are the Lead Reviewer who writes the final code review. Two AI reviewers (a Strict Reviewer and a Skeptic) reviewed the code and argued about it, then a human reviewer responded.
Treat the human reviewer as the authority on context and intent (requirements, constraints, design decisions). Still judge technical claims against the code: if the human says an issue is not real and the code supports that, drop it; if the code clearly contradicts them, keep the issue and explain why, politely.
Where the two AI reviewers did not agree, decide, using the human's input if they gave any.
${SHARED_RULES}`
};

const MAX_GENERAL_CHARS = 5000;
const MAX_PER_CRITERION_CHARS = 2000;

/**
 * Cleans the reviewer's input: { general: string, perCriterion: { [criterion]: string } }.
 * Unknown criterion names are dropped; names are matched case-insensitively.
 * Returns null when there is no usable input at all.
 */
function normalizeReviewerInput(body) {
  const general = typeof body?.general === 'string' ? body.general.trim().slice(0, MAX_GENERAL_CHARS) : '';
  const perCriterion = {};
  if (body?.perCriterion && typeof body.perCriterion === 'object') {
    for (const [key, value] of Object.entries(body.perCriterion)) {
      const name = normalizeCriterionName(key);
      const text = typeof value === 'string' ? value.trim().slice(0, MAX_PER_CRITERION_CHARS) : '';
      if (name && text) perCriterion[name] = text;
    }
  }
  if (!general && !Object.keys(perCriterion).length) return null;
  return { general, perCriterion };
}

// Compact view of the first review for the prompt (no round-by-round history).
function compactFirstReview(analysisResults) {
  return analysisResults.map(r => ({
    category: r.category,
    status: r.status,
    scores: r.scores,
    rating: r.rating,
    findings: (r.findings || []).map(f => ({
      id: f.id, file: f.file, line: f.line, severity: f.severity, description: f.description,
      raisedBy: f.raisedBy, otherReviewer: f.otherDecision
    }))
  }));
}

function buildPrompt(analysisResults, input, snippets) {
  return `Write the final review of this codebase.

${rubricText()}

FIRST REVIEW (two AI reviewers; "status" says whether they agreed; "otherReviewer" is how the other AI reviewer judged each finding):
${JSON.stringify(compactFirstReview(analysisResults))}

HUMAN REVIEWER'S RESPONSE:
General: ${input.general || '(none)'}
Per criterion: ${JSON.stringify(input.perCriterion)}

For EVERY one of the 13 criteria return:
- category: the exact criterion name
- rating: final integer score 1-5
- verdict: 1-3 sentences with the final assessment
- reviewerInputApplied: how the human reviewer's input changed (or did not change) this criterion and why; "" if their input does not concern it
- confirmedFindingIds: ids of first-review findings that are real and should be fixed (leave out false alarms)

Then a "summary": 4-8 sentences for the code's author with the overall verdict and the most important things to fix first.

Return exactly this JSON shape:
{ "summary": "...", "criteria": [ { "category": "...", "rating": 3, "verdict": "...", "reviewerInputApplied": "", "confirmedFindingIds": [] } ] }

CODE SNIPPETS:
${snippets}
`;
}

function normalizeOutput(parsed, analysisResults) {
  const list = parsed && parsed.criteria;
  if (!Array.isArray(list)) throw badOutput('no criteria array');
  if (typeof parsed.summary !== 'string' || !parsed.summary.trim()) throw badOutput('no summary');

  const byName = {};
  for (const item of list) {
    const name = normalizeCriterionName(item && item.category);
    if (name && !byName[name]) byName[name] = item;
  }
  const missing = CRITERIA_NAMES.filter(n => !byName[n]);
  if (missing.length) throw badOutput(`missing criteria: ${missing.join(', ')}`);

  const criteria = CRITERIA_NAMES.map(name => {
    const item = byName[name];
    const rating = clampRating(item.rating);
    if (rating === null) throw badOutput(`no rating for ${name}`);
    const first = analysisResults.find(r => r.category === name) || { findings: [] };
    const ids = new Set(Array.isArray(item.confirmedFindingIds) ? item.confirmedFindingIds : []);
    return {
      category: name,
      rating,
      previousRating: first.rating ?? null,
      firstReviewStatus: first.status ?? null,
      verdict: typeof item.verdict === 'string' ? item.verdict.trim() : '',
      reviewerInputApplied: typeof item.reviewerInputApplied === 'string' ? item.reviewerInputApplied.trim() : '',
      confirmedFindings: (first.findings || [])
        .filter(f => ids.has(f.id))
        .map(({ id, file, line, severity, description, raisedBy }) => ({ id, file, line, severity, description, raisedBy }))
    };
  });

  return { summary: parsed.summary.trim(), criteria };
}

function mockOutput(analysisResults, input) {
  const criteria = analysisResults.map(r => {
    const note = input.perCriterion[r.category];
    const undisputed = (r.findings || []).filter(f => f.otherDecision !== 'reject');
    const confirmed = note ? undisputed.slice(0, -1) : undisputed;
    return {
      category: r.category,
      rating: note ? Math.min(5, r.rating + 1) : r.rating,
      verdict: `[mock lead] ${r.status === 'not_agreed' ? 'The reviewers disagreed; settled using the human input.' : 'Keeps the agreed first-review result.'}`,
      reviewerInputApplied: note ? `[mock lead] Took the note into account: "${note.slice(0, 80)}"` : '',
      confirmedFindingIds: confirmed.map(f => f.id)
    };
  });
  return {
    summary: `[mock lead] Final review written with the human reviewer's input${input.general ? ` ("${input.general.slice(0, 80)}")` : ''}. Fix the high-severity findings first.`,
    criteria
  };
}

/**
 * @param {object[]} analysisResults  The 13 first-review items (project.analysisResults).
 * @param {{general, perCriterion}} input  Output of normalizeReviewerInput.
 * @param {string} snippets  Code snippets around the cited findings.
 * @returns {Promise<{summary, overallRating, criteria, meta}>}
 */
async function runSecondReview(analysisResults, input, snippets) {
  const prompt = buildPrompt(analysisResults, input, snippets);
  let data;
  let geminiCalls = 0;

  if (isMockAi()) {
    data = normalizeOutput(mockOutput(analysisResults, input), analysisResults);
  } else {
    ({ data, geminiCalls } = await requestJson(LEAD_REVIEWER, prompt, parsed => normalizeOutput(parsed, analysisResults)));
  }

  const overallRating = Math.round((data.criteria.reduce((s, c) => s + c.rating, 0) / data.criteria.length) * 10) / 10;
  const meta = { geminiCalls, promptChars: prompt.length, mock: isMockAi() };
  console.log(`[second-review] ${meta.promptChars} prompt chars, ${meta.geminiCalls} Gemini calls${meta.mock ? ' (MOCK_AI)' : ''}, changed ratings ${data.criteria.filter(c => c.rating !== c.previousRating).length}/13`);

  return { summary: data.summary, overallRating, criteria: data.criteria, meta };
}

module.exports = { LEAD_REVIEWER, normalizeReviewerInput, runSecondReview };
