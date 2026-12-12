/**
 * Cost guard for the AI reviews (first review and second review), per project:
 *  - only one review may run at a time (the second request gets HTTP 409);
 *  - at most MAX_REVIEWS_PER_PROJECT_PER_DAY reviews in any 24 hours (HTTP 429).
 * State lives in server memory: it is per server process and resets on restart.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_PER_DAY = 10;

// Empty or invalid -> 10; 0 -> no daily limit. Read on every check so tests and restarts see the current value.
function maxReviewsPerDay() {
  const raw = process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY;
  if (raw === undefined || String(raw).trim() === '') return DEFAULT_MAX_PER_DAY;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_PER_DAY;
}

const running = new Map(); // projectId -> { kind, startedAt }
const history = new Map(); // projectId -> start times (ms) of reviews in the last 24 hours

function recentStarts(projectId, now) {
  const kept = (history.get(projectId) || []).filter(t => now - t < DAY_MS);
  history.set(projectId, kept);
  return kept;
}

function guardError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

/**
 * Checks both limits and, if allowed, marks the project as running and counts the review.
 * Returns release({ refund }) (call it in finally); refund: true un-counts a review that
 * stopped before the AI was called (e.g. a GitHub error). Throws an error with status 409 or 429.
 */
function startReview(projectId, kind, now = Date.now()) {
  const id = String(projectId);
  const current = running.get(id);
  if (current) {
    const what = current.kind === 'second-review' ? 'A second review' : 'A review';
    throw guardError(409, `${what} is already running for this project (started ${new Date(current.startedAt).toISOString()}). Wait for it to finish, then try again.`);
  }

  const max = maxReviewsPerDay();
  const starts = recentStarts(id, now);
  if (max > 0 && starts.length >= max) {
    const freeAt = starts[0] + DAY_MS;
    throw guardError(429, `This project has reached its limit of ${max} reviews in 24 hours (MAX_REVIEWS_PER_PROJECT_PER_DAY). The next review is possible after ${new Date(freeAt).toISOString()}.`, {
      retryAfterSeconds: Math.max(1, Math.ceil((freeAt - now) / 1000))
    });
  }

  starts.push(now);
  running.set(id, { kind, startedAt: now });
  let released = false;
  return ({ refund = false } = {}) => {
    if (released) return;
    released = true;
    running.delete(id);
    if (refund) {
      const list = history.get(id) || [];
      const i = list.lastIndexOf(now);
      if (i !== -1) list.splice(i, 1);
    }
  };
}

/** Reviews counted for this project in the last 24 hours, and the limit (0 = none). */
function usage(projectId, now = Date.now()) {
  return { used: recentStarts(String(projectId), now).length, max: maxReviewsPerDay() };
}

// Tests only.
function resetGuard() {
  running.clear();
  history.clear();
}

module.exports = { startReview, usage, maxReviewsPerDay, resetGuard, DEFAULT_MAX_PER_DAY };
