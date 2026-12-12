// Cost guard: one review at a time per project (409), daily limit (429), cost log lines.
// Routes run on a loopback port with stubbed Project model, GitHub and Gemini.
const { S, stubGemini, allCriteria, CRITERIA_NAMES, stubProjectModel, startAnalysisApp, quietLogs } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');

process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY = '3';

// Gemini stub: every agent agrees with no findings (1 round = 2 calls). `hold` keeps the first call open.
let hold = null;
let mode = 'ok';
const geminiError = (status, message) => Object.assign(new Error(message), { status });
const calls = stubGemini(async () => {
  if (hold && !hold.used) { hold.used = true; await hold.promise; }
  if (mode === '503') throw geminiError(503, 'Gemini is overloaded (503)');
  if (mode === '400') throw geminiError(400, '[GoogleGenerativeAI Error]: [400 Bad Request] invalid argument');
  if (mode === 'badjson') return 'not json';
  return allCriteria();
});
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

const firstReview = CRITERIA_NAMES.map(c => ({ category: c, rating: 4, status: 'agreed', scores: { agent1: 4, agent2: 4 }, findings: [] }));
const projects = {};
const mk = (id) => (projects[id] = { _id: id, githubUrl: `https://github.com/a/${id}`, analysisResults: firstReview, reviewerResponse: null, secondReview: null, save: async () => {} });
['p1', 'p2', 'p3', 'p4'].forEach(mk);
stubProjectModel(projects);

const gh = require(S('services/github.js'));
let ghFail = false;
gh.getRepoContext = async () => ({ owner: 'a', repo: 'b', branch: 'main', subpath: null });
gh.fetchRepoTree = async () => { if (ghFail) throw geminiError(404, 'Failed to fetch repo info'); return [{ type: 'blob', path: 'src/app.js' }]; };
gh.githubFetch = async () => ({ ok: true, text: async () => 'const a = 1;\nmodule.exports = a;' });

const guard = require(S('services/reviewGuard.js'));
let app, logs;
test.before(async () => { logs = quietLogs(); app = await startAnalysisApp(null); });
test.after(async () => { logs.restore(); await app.close(); delete process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY; });

test('one review at a time per project (409)', async () => {
  hold = deferred();
  const running = app.post('/p1/analyze');
  while (calls.length === 0) await new Promise(r => setTimeout(r, 5)); // the first Gemini call has started
  const dup = await app.post('/p1/analyze');
  assert.strictEqual(dup.status, 409);
  assert.match(dup.body.error, /A review is already running for this project \(started .+\)\. Wait for it to finish, then try again\./);
  projects.p1.reviewerResponse = { general: 'keep me' };
  const dup2 = await app.post('/p1/second-review', { general: 'new text' });
  assert.strictEqual(dup2.status, 409);
  assert.strictEqual(projects.p1.reviewerResponse.general, 'keep me', 'nothing saved');
  assert.strictEqual((await app.post('/p2/second-review', { general: 'x' })).status, 200, 'another project is not blocked');
  hold.resolve(); hold = null;
  const first = await running;
  assert.strictEqual(first.status, 200);
  assert.strictEqual(first.body.analysisResults.length, 13);
  assert.strictEqual((await app.post('/p1/analyze')).status, 200, 'lock released after it finishes');
});

test('the lock is released after a failure', async () => {
  mode = '503';
  const failed = await app.post('/p3/analyze');
  mode = 'ok';
  assert.strictEqual(failed.status, 503);
  assert.strictEqual((await app.post('/p3/analyze')).status, 200);
  const before = guard.usage('p3').used;
  const invalid = await app.post('/p3/second-review', {});
  assert.strictEqual(invalid.status, 400);
  assert.strictEqual(guard.usage('p3').used, before, 'a validation error is not counted');
});

test('daily limit (MAX_REVIEWS_PER_PROJECT_PER_DAY=3): 429 with Retry-After', async () => {
  assert.strictEqual(guard.usage('p1').used, 2);
  assert.strictEqual(guard.usage('p2').used, 1);
  ghFail = true;
  const ghErr = await app.post('/p1/analyze');
  ghFail = false;
  assert.strictEqual(ghErr.status, 404);
  assert.strictEqual(guard.usage('p1').used, 2, 'a GitHub failure (no AI call) is not counted');
  assert.strictEqual((await app.post('/p1/second-review', { general: 'ok' })).status, 200);
  assert.strictEqual(guard.usage('p1').used, 3);
  const fourth = await app.post('/p1/analyze');
  assert.strictEqual(fourth.status, 429);
  assert.match(fourth.body.error, /This project has reached its limit of 3 reviews in 24 hours \(MAX_REVIEWS_PER_PROJECT_PER_DAY\)\. The next review is possible after \d{4}-\d\d-\d\dT/);
  assert.doesNotMatch(fourth.body.error, /Too many AI requests/, 'not the per-IP limiter');
  assert.ok(Number(fourth.retryAfter) > 86000 && Number(fourth.retryAfter) <= 86400, fourth.retryAfter);
  const fourthSr = await app.post('/p1/second-review', { general: 'again' });
  assert.strictEqual(fourthSr.status, 429);
  assert.strictEqual(projects.p1.reviewerResponse.general, 'ok', 'reviewer text not overwritten');
  assert.strictEqual((await app.post('/p4/analyze')).status, 200, 'other projects still allowed');
});

test('guard unit cases: rolling window, 0 = no limit, defaults, refund', () => {
  guard.resetGuard();
  const t0 = Date.parse('2026-12-09T10:00:00Z');
  for (let i = 0; i < 3; i++) guard.startReview('u', 'analyze', t0 + i * 1000)();
  assert.throws(() => guard.startReview('u', 'analyze', t0 + 5000), (e) => e.status === 429);
  const rel = guard.startReview('u', 'analyze', t0 + 24 * 3600 * 1000 + 1);
  assert.strictEqual(typeof rel, 'function', 'allowed again 24 hours after the oldest review');
  rel();
  const saved = process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY;
  try {
    process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY = '0';
    for (let i = 0; i < 25; i++) guard.startReview('z', 'analyze')();
    process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY = '';
    assert.strictEqual(guard.maxReviewsPerDay(), 10);
    process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY = 'abc';
    assert.strictEqual(guard.maxReviewsPerDay(), 10);
    delete process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY;
    assert.strictEqual(guard.maxReviewsPerDay(), 10);
    const r1 = guard.startReview('q', 'analyze'); r1(); r1();
    const r2 = guard.startReview('q', 'analyze'); r2({ refund: true });
    assert.strictEqual(guard.usage('q').used, 1, 'release twice is harmless; refund removes only that review');
  } finally { process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY = saved; }
});

test('cost log: one line per review, also for a failed one', async () => {
  guard.resetGuard();
  process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY = '';
  logs.length = 0; calls.length = 0;
  await app.post('/p2/analyze');
  const chars = calls.reduce((s, c) => s + c.prompt.length, 0);
  assert.strictEqual(logs.length, 1);
  assert.ok(logs[0].includes('project p2 analyze: ok, 2 Gemini calls'), logs[0]);
  assert.ok(logs[0].includes(`~${chars} prompt chars (~${Math.round(chars / 4)} tokens)`), logs[0]);
  assert.match(logs[0], /reviews in 24h: 1\/10/);

  logs.length = 0; calls.length = 0; mode = 'badjson';
  const bad = await app.post('/p2/second-review', { general: 'x' });
  mode = 'ok';
  const badChars = calls.reduce((s, c) => s + c.prompt.length, 0);
  assert.strictEqual(bad.status, 502);
  assert.strictEqual(logs.length, 1);
  assert.ok(logs[0].includes('second-review: failed (AI_BAD_JSON), 2 Gemini calls'), logs[0]);
  assert.ok(logs[0].includes(`~${badChars} prompt chars`), logs[0]);
});

test('failures after Gemini calls still count: malformed JSON twice, Gemini 400', async () => {
  mk('p6'); mode = 'badjson';
  const badRun = await app.post('/p6/analyze');
  mk('p7'); mode = '400';
  const badReq = await app.post('/p7/analyze');
  mode = 'ok';
  assert.strictEqual(badRun.status, 502);
  assert.strictEqual(guard.usage('p6').used, 1);
  assert.strictEqual(badReq.status, 400);
  assert.strictEqual(guard.usage('p7').used, 1);
});
