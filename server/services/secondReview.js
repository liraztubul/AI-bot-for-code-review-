/**
 * Second review: the same two agents (Strict Reviewer and Skeptic) review the
 * code again with the same argument loop (services/review.js: max 3 rounds,
 * same agreement rule, same MOCK_AI switch). In their first round they also get
 * the first review's final result and the human reviewer's input, and they
 * report per criterion how that input affected their position.
 *
 * The final summary is not written by an AI: the Supervisor (supervise() below)
 * builds it deterministically from the results.
 */
const { runReview } = require('./review');
const { AGENTS } = require('./agents');
const { SEVERITY_LEVELS, normalizeCriterionName } = require('./rubric');

const MAX_GENERAL_CHARS = 5000;
const MAX_PER_CRITERION_CHARS = 2000;
const MAX_TOP_FINDINGS = 5;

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

// The first review's final result per criterion, as the agents see it (no round history).
function compactFirstReview(firstResults) {
  return firstResults.map(r => ({
    category: r.category,
    status: r.status,
    rating: r.rating,
    scores: r.scores,
    findings: (r.findings || []).map(({ id, file, line, severity, description, raisedBy }) => ({ id, file, line, severity, description, raisedBy }))
  }));
}

const isNoInput = (text) => !text || /^\s*no input\.?\s*$/i.test(text);

function verdictFor(status, previousRating, rating) {
  if (status === 'not_agreed') return 'not_agreed';
  if (previousRating === null || previousRating === undefined || rating === previousRating) return 'unchanged';
  return rating > previousRating ? 'improved' : 'lowered';
}

/** One criterion of the second review, keeping the fields the client already uses. */
function buildCriterion(result, first) {
  const last = result.rounds[result.rounds.length - 1];
  const inputUse = ['agent1', 'agent2']
    .filter(id => !isNoInput(last[id].reviewerInputUse))
    .map(id => `${AGENTS[id].name}: ${last[id].reviewerInputUse}`)
    .join('\n');
  const previousRating = first ? first.rating : null;

  return {
    category: result.category,
    rating: result.rating,
    previousRating,
    firstReviewStatus: first ? first.status : null,
    status: result.status,
    scores: result.scores,
    verdict: verdictFor(result.status, previousRating, result.rating),
    reasoning: result.reasoning,
    reviewerInputApplied: inputUse,
    severity: result.severity,
    offendingFile: result.offendingFile,
    offendingLine: result.offendingLine,
    confirmedFindings: result.findings
      .filter(f => f.otherDecision !== 'reject')
      .map(({ id, file, line, severity, description, raisedBy }) => ({ id, file, line, severity, description, raisedBy })),
    findings: result.findings,
    rounds: result.rounds
  };
}

/**
 * The Supervisor: builds the final summary from the results, with no AI involved.
 * overallRating = average of the 13 final ratings, rounded DOWN to one decimal.
 */
function supervise(criteria) {
  const total = criteria.reduce((s, c) => s + c.rating, 0);
  const overallRating = Math.floor((total * 10) / criteria.length) / 10; // integer math avoids float drift
  const agreed = criteria.filter(c => c.status === 'agreed').length;
  const notAgreed = criteria.filter(c => c.status === 'not_agreed').map(c => c.category);
  const changed = criteria
    .filter(c => c.previousRating !== null && c.previousRating !== c.rating)
    .map(c => ({ category: c.category, from: c.previousRating, to: c.rating }));

  // Findings each criterion still shows: confirmed ones, and (for not_agreed) disputed ones.
  const remaining = criteria.flatMap(c => c.findings.map(f => ({
    category: c.category, id: f.id, file: f.file, line: f.line, severity: f.severity,
    description: f.description, raisedBy: f.raisedBy, disputed: f.otherDecision === 'reject'
  })));
  const confirmed = remaining.filter(f => !f.disputed).map(({ disputed, ...f }) => f);
  const topSeverity = SEVERITY_LEVELS.find(s => confirmed.some(f => f.severity === s)) || null;
  const atTop = confirmed.filter(f => f.severity === topSeverity);
  const topFindings = atTop.slice(0, MAX_TOP_FINDINGS);
  const disputedHighAll = remaining.filter(f => f.disputed && f.severity === 'high').map(({ disputed, ...f }) => f);
  const disputedHigh = disputedHighAll.slice(0, MAX_TOP_FINDINGS);

  const where = (f) => (f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : '');
  const firstLine = (text) => text.split('\n')[0].replace(/[.\s]+$/, '');
  const list = (shown, total, mark = '') => `${shown.map(f => `${f.category}${where(f)}: ${firstLine(f.description)}${mark}`).join('; ')}${total > shown.length ? `; and ${total - shown.length} more` : ''}.`;
  const lines = [
    `Overall score: ${overallRating} / 5 (average of the 13 final ratings, rounded down; a not-agreed criterion counts with the lower of the two scores).`,
    `The agents agreed on ${agreed} of ${criteria.length} criteria.`,
    notAgreed.length ? `Not agreed: ${notAgreed.join(', ')}.` : 'Not agreed: none.',
    changed.length
      ? `Rating changed versus the first review: ${changed.map(c => `${c.category} ${c.from} -> ${c.to}`).join('; ')}.`
      : 'No rating changed versus the first review.',
    topFindings.length
      ? `Highest-severity confirmed findings (${topSeverity}): ${list(topFindings, atTop.length)}`
      : 'No confirmed findings remain.',
    disputedHigh.length
      ? `Disputed high-severity findings (the agents did not agree): ${list(disputedHigh, disputedHighAll.length, ' [disputed]')}`
      : 'Disputed high-severity findings: none.'
  ];

  return {
    summary: lines.join('\n'),
    overallRating,
    agreed,
    notAgreed,
    changed,
    topSeverity,
    topFindings,
    topFindingsTotal: atTop.length,
    disputedHigh,
    disputedHighTotal: disputedHighAll.length
  };
}

/**
 * @param {object[]} firstResults  The 13 first-review items (project.analysisResults).
 * @param {{general, perCriterion}} reviewerInput  Output of normalizeReviewerInput.
 * @param {Array<{path, content}>} files  The code files (same selection as the first review).
 * @param {{label?: string, skippedFiles?: object[]}} [opts]  skippedFiles: as in runReview.
 * @returns {Promise<{summary, overallRating, supervisor, criteria, meta}>}
 */
async function runSecondReview(firstResults, reviewerInput, files, { label = 'second review', skippedFiles = [] } = {}) {
  const reviewContext = { firstReview: compactFirstReview(firstResults), reviewerInput };
  const { results, meta } = await runReview(files, { label, reviewContext, skippedFiles });

  const criteria = results.map(r => buildCriterion(r, firstResults.find(f => f.category === r.category)));
  const { summary, overallRating, ...supervisor } = supervise(criteria);

  return { summary, overallRating, supervisor, criteria, meta };
}

module.exports = { normalizeReviewerInput, runSecondReview, supervise };
