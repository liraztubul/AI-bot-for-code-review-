// /analyze and /second-review end to end (MOCK_AI; stubbed Project model and GitHub; loopback port).
const { S, stubProjectModel, startAnalysisApp, quietLogs } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');

process.env.MOCK_AI = '1';

// The real schema keeps the review fields (no database connection needed).
const RealProject = require(S('models/Project.js'));

let saves = [];
const project = {
  _id: 'p1', githubUrl: 'https://github.com/a/b', analysisResults: [],
  reviewerResponse: { general: 'old' }, secondReview: { old: true },
  save: async () => { saves.push(JSON.parse(JSON.stringify({ rr: project.reviewerResponse, sr: project.secondReview, log: project.argumentLog }))); }
};
stubProjectModel({ p1: project });

const gh = require(S('services/github.js'));
let repoFails = false;
let TREE = [
  { type: 'blob', path: 'src/app.js' }, { type: 'blob', path: 'src/util.js' },
  { type: 'blob', path: 'node_modules/x/index.js' }, { type: 'blob', path: 'README.md' },
  { type: 'blob', path: 'package-lock.json' }, { type: 'blob', path: 'src/app.min.js' }, { type: 'tree', path: 'src' }];
gh.getRepoContext = async () => { if (repoFails) throw new gh.GithubError('Failed to fetch repo info', 404); return { owner: 'a', repo: 'b', branch: 'main', subpath: null }; };
gh.fetchRepoTree = async () => TREE;
gh.githubFetch = async () => ({ ok: true, text: async () => Array.from({ length: 30 }, (_, i) => `code ${i}`).join('\n') });

const emitted = [];
let app, logs;
test.before(async () => {
  logs = quietLogs();
  app = await startAnalysisApp({ to: (room) => ({ emit: (ev) => emitted.push(`${room}:${ev}`) }) });
});
test.after(async () => { logs.restore(); await app.close(); delete process.env.MOCK_AI; });

test('Project schema keeps argumentLog, reviewerResponse and secondReview', () => {
  const doc = new RealProject({ githubUrl: 'https://github.com/a/b' });
  doc.argumentLog = { rounds: 3 }; doc.reviewerResponse = { general: 'hi' }; doc.secondReview = { summary: 's' };
  const j = doc.toJSON();
  assert.strictEqual(j.argumentLog.rounds, 3);
  assert.strictEqual(j.reviewerResponse.general, 'hi');
  assert.strictEqual(j.secondReview.summary, 's');
  assert.strictEqual(new RealProject({}).toJSON().secondReview, null);
});

test('second review before any first review -> 400', async () => {
  assert.strictEqual((await app.post('/p1/second-review', { general: 'x' })).status, 400);
});

test('/analyze -> { analysisResults, argumentLog }, saved, old response cleared, event sent', async () => {
  saves = []; emitted.length = 0;
  const r = await app.post('/p1/analyze');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(Object.keys(r.body).join(), 'analysisResults,argumentLog');
  assert.strictEqual(r.body.analysisResults.length, 13);
  const log = r.body.argumentLog;
  assert.strictEqual(log.filesIncluded, 2, 'node_modules, README, lock and minified files are not reviewed');
  assert.strictEqual(log.filesTotal, 2);
  assert.strictEqual(log.truncated, false);
  assert.deepStrictEqual(log.skippedFiles, []);
  assert.deepStrictEqual(log, JSON.parse(JSON.stringify(project.argumentLog)));
  assert.strictEqual(saves.length, 1);
  assert.strictEqual(project.reviewerResponse, null);
  assert.strictEqual(project.secondReview, null);
  assert.strictEqual(emitted.join(), 'project_p1:projectUpdated,lecturers:projectUpdated');
  const cited = new Set(r.body.analysisResults.flatMap(x => x.findings.map(f => f.file)).filter(Boolean));
  assert.ok([...cited].every(f => f === 'src/app.js' || f === 'src/util.js'), [...cited].join());
});

test('/analyze: unknown project -> 404, no code files -> 400', async () => {
  const nf = await app.post('/nope/analyze');
  assert.strictEqual(nf.status, 404);
  assert.strictEqual(nf.body.error, 'Project not found');
  const saved = TREE;
  TREE = [{ type: 'blob', path: 'README.md' }];
  try {
    const empty = await app.post('/p1/analyze');
    assert.strictEqual(empty.status, 400);
    assert.strictEqual(empty.body.error, 'No reviewable code files found in this repository.');
  } finally { TREE = saved; }
});

test('/second-review: input validation', async () => {
  assert.strictEqual((await app.post('/p1/second-review', { general: ' ' })).status, 400, 'empty input');
  assert.strictEqual((await app.post('/nope/second-review', { general: 'x' })).status, 404, 'unknown project');
});

test('/second-review -> 200 with the documented keys; response saved before the result', async () => {
  saves = []; emitted.length = 0;
  const r = await app.post('/p1/second-review', { general: 'Out of scope.', perCriterion: { security: 'Validated upstream.' } });
  assert.strictEqual(r.status, 200);
  const body = r.body;
  assert.strictEqual(Object.keys(body).join(), 'summary,overallRating,supervisor,criteria,meta,startedAt,finishedAt');
  assert.strictEqual(body.criteria.length, 13);
  assert.ok(body.criteria.every(c => ['previousRating', 'rating', 'verdict', 'reviewerInputApplied', 'confirmedFindings', 'rounds', 'status', 'firstReviewStatus'].every(k => k in c)));
  assert.strictEqual(saves.length, 2);
  assert.strictEqual(saves[0].rr.perCriterion.Security, 'Validated upstream.', 'criterion name normalized');
  assert.strictEqual(saves[0].sr, null);
  assert.strictEqual(saves[1].sr.summary, body.summary);
  assert.strictEqual(emitted.join(), 'project_p1:projectUpdated,lecturers:projectUpdated');
  assert.ok(body.meta.rounds >= 1);
  assert.strictEqual(body.meta.geminiCalls, 0);
  assert.strictEqual(body.meta.files, 2);
  assert.strictEqual(body.meta.mock, true);
});

test('/second-review: a GitHub failure returns GitHub\'s status, but the reviewer response is saved first', async () => {
  saves = []; emitted.length = 0; repoFails = true;
  try {
    const r = await app.post('/p1/second-review', { general: 'keep me' });
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.body.error, 'Failed to fetch repo info');
    assert.strictEqual(project.reviewerResponse.general, 'keep me');
    assert.strictEqual(project.secondReview, null);
    assert.strictEqual(emitted.length, 0);
  } finally { repoFails = false; }
});
