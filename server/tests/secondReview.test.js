// Second review with the same two agents: MOCK_AI flow, then stubbed Gemini.
const { S, stubGemini, allCriteria, quietLogs } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');

// Fake Gemini (set before agents.js loads): the reply sees the agent's system instruction and the prompt.
let reply = null;
const calls = stubGemini((args) => reply(args));
const { runReview } = require(S('services/review.js'));
const { runSecondReview, supervise } = require(S('services/secondReview.js'));

const files = [{ path: 'src/a.js', content: Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') }];
const who = (si) => (si.includes('Agent 1') ? 'agent1' : 'agent2');
const isArg = (p) => /argument round/.test(p);
const isSecond = (p) => p.includes('THIS IS A SECOND REVIEW');
const crit = (o = {}) => allCriteria(o, { rating: 3, reviewerInputUse: undefined });
const positionsOf = (p, n) => JSON.parse(p.split('POSITIONS:\n')[1].split('\n\nCODE SNIPPETS')[0]).find(x => x.category === n);

let logs;
test.before(() => { logs = quietLogs(); });
test.after(() => logs.restore());

test('MOCK_AI: full second review', async () => {
  process.env.MOCK_AI = '1';
  try {
    const mockFiles = [{ path: 'src/app.js', content: Array.from({ length: 40 }, (_, i) => `a${i}`).join('\n') }, { path: 'src/db.js', content: Array.from({ length: 20 }, (_, i) => `b${i}`).join('\n') }];
    const first = (await runReview(mockFiles, { label: 'mock first' })).results;
    const input = { general: 'Tests were out of scope.', perCriterion: { Security: 'The id is validated by middleware.', Testing: 'Not required.' } };
    const sr = await runSecondReview(first, input, mockFiles, { label: 'mock second' });
    const C = Object.fromEntries(sr.criteria.map(c => [c.category, c]));
    const firstSec = first.find(r => r.category === 'Security');

    assert.strictEqual(sr.criteria.length, 13);
    assert.strictEqual(sr.meta.geminiCalls, 0);
    assert.strictEqual(Object.keys(sr).join(), 'summary,overallRating,supervisor,criteria,meta');
    assert.ok(sr.criteria.every(c => ['category', 'rating', 'previousRating', 'firstReviewStatus', 'verdict', 'reviewerInputApplied', 'confirmedFindings', 'rounds', 'status'].every(k => k in c)));

    assert.strictEqual(firstSec.severity, 'high');
    assert.strictEqual(C.Security.severity, 'medium');
    assert.strictEqual(C.Security.status, 'agreed');
    assert.strictEqual(C.Security.verdict, 'improved');
    assert.strictEqual(C.Security.previousRating, 2);
    assert.strictEqual(C.Security.rating, 3);
    assert.strictEqual(C.Security.reviewerInputApplied.split('\n').length, 2);
    assert.ok(C.Security.reviewerInputApplied.startsWith('Strict Reviewer: '));

    const eth = C['Ethics and transparency'];
    assert.strictEqual(eth.status, 'not_agreed');
    assert.strictEqual(eth.rounds.length, 3);
    assert.strictEqual(eth.verdict, 'not_agreed');
    assert.strictEqual(C.Modularity.reviewerInputApplied, '');
    assert.strictEqual(C.Modularity.verdict, 'unchanged');

    assert.ok(sr.criteria.flatMap(c => c.findings).every(f => /-s\d-\d+$/.test(f.id)), 'second-review finding ids use "-s"');
    assert.ok(sr.criteria.every(c => c.rounds.every(r => typeof r.agent1.reviewerInputUse === 'string' && typeof r.agent2.reviewerInputUse === 'string')));
    const total = sr.criteria.reduce((s, c) => s + c.rating, 0);
    assert.strictEqual(sr.overallRating, Math.floor(total * 10 / 13) / 10, 'overall rating is rounded down');
    assert.ok(sr.summary.includes('Not agreed: Ethics and transparency.'), sr.summary);
    assert.ok(sr.summary.includes('Security 2 -> 3'), sr.summary);
    assert.strictEqual(supervise(sr.criteria).summary, sr.summary, 'the supervisor is deterministic');
    assert.ok(sr.criteria.every(c => c.confirmedFindings.every(cf => c.findings.find(f => f.id === cf.id).otherDecision !== 'reject')));
  } finally { delete process.env.MOCK_AI; }
});

// First review used by the stub tests: agent1 reports a high Security issue; agent2 accepts it.
let f1, f1Sec;
const firstReview = async () => {
  if (f1) return;
  reply = ({ systemInstruction, prompt }) => {
    const a = who(systemInstruction);
    if (!isArg(prompt)) return crit(a === 'agent1' ? { Security: { findings: [{ file: 'src/a.js', line: 5, severity: 'high', description: 'Unvalidated id used in a query.' }] } } : {});
    const p = positionsOf(prompt, 'Security');
    return crit({ Security: { responses: p.theirs.findings.map(f => ({ findingId: f.id, decision: 'accept', reason: 'real' })), findings: p.yours.findings } });
  };
  calls.length = 0;
  f1 = (await runReview(files, { label: 'stub first' })).results;
  f1Sec = f1.find(r => r.category === 'Security');
  assert.strictEqual(f1Sec.severity, 'high');
  assert.strictEqual(f1Sec.status, 'agreed');
  assert.strictEqual(calls.length, 4);
};

test('stub: the reviewer\'s note makes an agent lower an issue', async () => {
  await firstReview();
  reply = ({ systemInstruction, prompt }) => {
    const a = who(systemInstruction);
    if (!isArg(prompt)) {
      return crit(a === 'agent1'
        ? { Security: { rating: 4, findings: [{ file: 'src/a.js', line: 5, severity: 'low', description: 'Id is validated upstream; only a missing type check remains.' }], reviewerInputUse: 'The reviewer showed the id is validated by middleware, which the code confirms; lowered to low.' } }
        : { Security: { rating: 4, reviewerInputUse: 'no input' } });
    }
    const p = positionsOf(prompt, 'Security');
    return crit({ Security: { rating: 4, responses: p.theirs.findings.map(f => ({ findingId: f.id, decision: 'accept', reason: 'agreed' })), findings: p.yours.findings, reviewerInputUse: a === 'agent1' ? 'Lowered to low after the reviewer\'s note.' : 'no input' } });
  };
  calls.length = 0;
  const s1 = await runSecondReview(f1, { general: 'Context: ids are validated by middleware.', perCriterion: { Security: 'Validated by middleware in auth.js.' } }, files);
  const sec = s1.criteria.find(c => c.category === 'Security');
  const firstPrompts = calls.filter(c => !isArg(c.prompt));
  const argPrompts = calls.filter(c => isArg(c.prompt));

  assert.strictEqual(calls.length, 4);
  assert.strictEqual(s1.meta.geminiCalls, 4);
  assert.strictEqual(firstPrompts.length, 2);
  for (const c of firstPrompts) {
    assert.ok(isSecond(c.prompt));
    for (const part of ['FIRST REVIEW, FINAL RESULT', f1Sec.findings[0].id, 'Validated by middleware in auth.js.', 'Context: ids are validated by middleware.', 'NOT an authority on facts about code that is not shown', '"firstReviewId"', '--- FILE: src/a.js ---', '30: line 30']) {
      assert.ok(c.prompt.includes(part), `round-1 prompt has ${part}`);
    }
  }
  assert.strictEqual(argPrompts.length, 2);
  assert.ok(argPrompts.every(c => c.prompt.includes('Validated by middleware in auth.js.') && !c.prompt.includes('FIRST REVIEW, FINAL RESULT')));
  assert.ok(calls.every(c => /Agent 1|Agent 2/.test(c.systemInstruction)) && !calls.some(c => /Lead Reviewer/.test(c.systemInstruction)), 'only the two agents');

  assert.strictEqual(sec.severity, 'low');
  assert.strictEqual(sec.previousRating, 3);
  assert.strictEqual(sec.rating, 4);
  assert.strictEqual(sec.verdict, 'improved');
  assert.strictEqual(sec.reviewerInputApplied, 'Strict Reviewer: Lowered to low after the reviewer\'s note.');
  assert.ok(s1.criteria.filter(c => c.category !== 'Security').every(c => c.status === 'agreed' && c.rounds.length === 1 && c.verdict === 'unchanged'));
});

test('stub: the agents still disagree after 3 rounds', async () => {
  await firstReview();
  reply = ({ systemInstruction, prompt }) => {
    const a = who(systemInstruction);
    if (!isArg(prompt)) return crit(a === 'agent1' ? { Security: { rating: 1, findings: [{ file: 'src/a.js', line: 5, severity: 'high', description: 'Unvalidated id.' }], reviewerInputUse: 'The code contradicts the note: no middleware is applied to this route.' } } : { Security: { rating: 5, reviewerInputUse: 'The reviewer says it is validated; I agree.' } });
    const p = positionsOf(prompt, 'Security');
    return a === 'agent1'
      ? crit({ Security: { rating: 1, agree: false, findings: p.yours.findings, reviewerInputUse: 'Still contradicted by the code.' } })
      : crit({ Security: { rating: 5, agree: false, responses: p.theirs.findings.map(f => ({ findingId: f.id, decision: 'reject', reason: 'The reviewer explained it.', codeEvidence: { file: 'src/a.js', line: 5, quote: 'line 5', explanation: 'the id is checked here' } })), reviewerInputUse: 'Following the reviewer.' } });
  };
  calls.length = 0;
  const s2 = await runSecondReview(f1, { general: '', perCriterion: { Security: 'Validated by middleware.' } }, files);
  const sec = s2.criteria.find(c => c.category === 'Security');
  assert.strictEqual(calls.length, 6);
  assert.strictEqual(s2.meta.rounds, 3);
  assert.strictEqual(sec.status, 'not_agreed');
  assert.strictEqual(sec.verdict, 'not_agreed');
  assert.deepStrictEqual(sec.scores, { agent1: 1, agent2: 5 });
  assert.strictEqual(sec.rating, 1);
  assert.strictEqual(sec.rounds.length, 3);
  assert.strictEqual(sec.findings.length, 1);
  assert.strictEqual(sec.findings[0].otherDecision, 'reject');
  assert.strictEqual(sec.confirmedFindings.length, 0);
  assert.ok(s2.summary.includes('Not agreed: Security.'), s2.summary);
  assert.ok(s2.summary.split('\n').includes('Disputed high-severity findings (the agents did not agree): Security (src/a.js:5): Unvalidated id [disputed].'), s2.summary);
  assert.ok(s2.summary.includes('No confirmed findings remain.'), s2.summary);
  assert.strictEqual(s2.supervisor.disputedHigh.length, 1);
  assert.strictEqual(s2.supervisor.topSeverity, null);
  assert.ok(sec.reviewerInputApplied.includes('Strict Reviewer: Still contradicted by the code.'));
  assert.ok(sec.reviewerInputApplied.includes('Skeptic: Following the reviewer.'));
});

test('stub: malformed JSON in the second review -> AI_BAD_JSON after one retry', async () => {
  await firstReview();
  reply = () => 'not json';
  calls.length = 0;
  await assert.rejects(runSecondReview(f1, { general: 'x', perCriterion: {} }, files), (e) => e.code === 'AI_BAD_JSON');
  assert.strictEqual(calls.length, 2);
});
