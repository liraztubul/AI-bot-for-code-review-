// Agreement rule, final rating and merged findings in the first review (MOCK_AI, no Gemini).
const { S, quietLogs } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');

process.env.MOCK_AI = '1';
const { runReview, isAgreed, mergeFindings } = require(S('services/review.js'));
const { runSecondReview } = require(S('services/secondReview.js'));

const files = [{ path: 'src/app.js', content: Array.from({ length: 40 }, (_, i) => `a${i}`).join('\n') },
               { path: 'src/db.js', content: Array.from({ length: 20 }, (_, i) => `b${i}`).join('\n') }];
let results, R, logs;

test.before(async () => {
  logs = quietLogs();
  ({ results } = await runReview(files, { label: 'agreement-test' }));
  R = Object.fromEntries(results.map(r => [r.category, r]));
});
test.after(() => logs.restore());

test('agreement: both 5, no findings, agree flags false -> agreed in round 1', () => {
  const bugs = R['Bugs and errors'];
  assert.strictEqual(bugs.status, 'agreed');
  assert.strictEqual(bugs.rounds.length, 1);
});

test('agreement: agent concedes with both flags false -> agreed in round 2', () => {
  const eh = R['Error handling'];
  assert.strictEqual(eh.status, 'agreed');
  assert.strictEqual(eh.rounds.length, 2);
  assert.ok(!eh.rounds[1].agent1.agree && !eh.rounds[1].agent2.agree);
});

test('agreement: disputed in round 2, resolved in round 3 -> agreed in round 3', () => {
  assert.strictEqual(R.Implementation.status, 'agreed');
  assert.strictEqual(R.Implementation.rounds.length, 3);
});

test('agreement: a finding disputed every round -> not_agreed even with agree flags true', () => {
  const sec = R.Security;
  assert.strictEqual(sec.status, 'not_agreed');
  assert.ok(sec.rounds[2].agent1.agree && sec.rounds[2].agent2.agree);
});

test('agreement: only real disagreements are not_agreed', () => {
  assert.strictEqual(results.filter(r => r.status === 'not_agreed').map(r => r.category).join(','), 'Ethics and transparency,Security');
  const special = ['Implementation', 'Error handling', 'Bugs and errors', 'Performance', 'Security', 'Ethics and transparency', 'Readability'];
  assert.ok(results.filter(r => !special.includes(r.category)).every(r => r.status === 'agreed'));
});

test('rating: agreed = floor(average), not_agreed = the lower score', () => {
  assert.strictEqual(R.Performance.rating, 4);
  assert.deepStrictEqual(R.Performance.scores, { agent1: 4, agent2: 5 });
  assert.strictEqual(R['Ethics and transparency'].rating, 2);
  assert.strictEqual(R.Implementation.rating, 2);
  for (const r of results) {
    const want = r.status === 'not_agreed' ? Math.min(r.scores.agent1, r.scores.agent2) : Math.floor((r.scores.agent1 + r.scores.agent2) / 2);
    assert.strictEqual(r.rating, want, r.category);
  }
});

test('merge: duplicate findings from both agents are merged', () => {
  const rd = R.Readability;
  assert.strictEqual(rd.findings.length, 2);
  const loc = rd.findings.find(f => f.file);
  const txt = rd.findings.find(f => !f.file);
  assert.deepStrictEqual(loc.raisedBy, ['agent1', 'agent2']);
  assert.strictEqual(loc.severity, 'high');
  assert.strictEqual(loc.description.split('\n').length, 2);
  assert.strictEqual(loc.mergedIds.length, 2);
  assert.deepStrictEqual(txt.raisedBy, ['agent1', 'agent2']);
  assert.ok(!txt.description.includes('\n'));
  assert.strictEqual(rd.severity, 'high');
  assert.strictEqual(rd.offendingFile, loc.file);
  assert.strictEqual(rd.offendingLine, loc.line);
  assert.ok(results.every(r => r.findings.every(f => Array.isArray(f.raisedBy))));
});

test('isAgreed unit cases', () => {
  const A = (rating, findings = [], responses = [], agree = false) => ({ rating, findings, responses, agree });
  const f1 = { id: 'agent1-r1-1' };
  assert.ok(!isAgreed(A(4, [f1]), A(4), 1), 'round 1 with a finding is not agreed yet');
  assert.ok(!isAgreed(A(4, [f1]), A(4, [], [{ findingId: f1.id, decision: 'reject' }]), 2), 'author keeps a rejected finding');
  assert.ok(isAgreed(A(4), A(4, [], [{ findingId: f1.id, decision: 'reject' }]), 2), 'author dropped the rejected finding');
  assert.ok(!isAgreed(A(3), A(5), 2), 'ratings 3 and 5');
});

test('mergeFindings: same file+line merged ("./" ignored), other file kept apart', () => {
  const m = mergeFindings([
    { id: 'a', file: 'x.js', line: 3, severity: 'low', description: 'one', raisedBy: 'agent1', otherDecision: 'reject' },
    { id: 'b', file: 'y.js', line: 3, severity: 'low', description: 'one', raisedBy: 'agent2', otherDecision: null },
    { id: 'c', file: './x.js', line: 3, severity: 'medium', description: 'One!', raisedBy: 'agent2', otherDecision: null }]);
  assert.strictEqual(m.length, 2);
  assert.strictEqual(m[0].id, 'c');
  assert.strictEqual(m[0].mergedIds.join(), 'a,c');
  assert.strictEqual(m[0].description, 'One!');
  assert.strictEqual(m[0].severity, 'medium');
  assert.strictEqual(m[0].otherDecision, 'accept');
});

test('second review keeps merged findings with raisedBy from both agents', async () => {
  const sr = await runSecondReview(results, { general: 'ok', perCriterion: {} }, files);
  const rd = sr.criteria.find(c => c.category === 'Readability');
  assert.strictEqual(rd.confirmedFindings.length, 2);
  assert.ok(rd.confirmedFindings.some(f => f.raisedBy.length === 2));
});
