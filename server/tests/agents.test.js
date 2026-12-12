// One agent call: output normalization and the malformed-JSON retry (stubbed Gemini).
const { S, CRITERIA_NAMES, quietLogs } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');

const ai = require(S('services/ai.js'));
let replies = [];
let calls = 0;
ai.executeWithFallback = async () => { calls++; return replies.shift(); };
const { AGENTS, runAgent } = require(S('services/agents.js'));

const code = '\n--- FILE: src/app.js ---\n1: const a = 1;\n\n--- FILE: src/db.js ---\n1: x\n';
let logs;
test.before(() => { logs = quietLogs(); });
test.after(() => logs.restore());

test('MOCK_AI: both agents answer all 13 criteria with no Gemini call', async () => {
  process.env.MOCK_AI = '1';
  try {
    calls = 0;
    const a1 = await runAgent(AGENTS.agent1, code);
    const a2 = await runAgent(AGENTS.agent2, code);
    assert.strictEqual(a1.criteria.length, 13);
    assert.strictEqual(a2.criteria.length, 13);
    assert.strictEqual(a1.meta.geminiCalls, 0);
    assert.strictEqual(calls, 0);
    assert.match(a1.criteria[0].findings[0].id, /^agent1-r1-\d+$/);
  } finally { delete process.env.MOCK_AI; }
});

test('malformed JSON is retried once; output is normalized (rating clamped, empty finding dropped)', async () => {
  const good = { criteria: CRITERIA_NAMES.map(n => ({ category: n.toUpperCase(), rating: '7', reasoning: 'r', findings: [{ file: 'a.js', line: '3', severity: 'HIGH', description: 'd' }, { description: '' }] })) };
  replies = ['not json at all', '```json\n' + JSON.stringify(good) + '\n```'];
  calls = 0;
  const r = await runAgent(AGENTS.agent1, code);
  assert.strictEqual(calls, 2);
  assert.strictEqual(r.meta.geminiCalls, 2);
  assert.strictEqual(r.criteria[0].category, 'Implementation');
  assert.strictEqual(r.criteria[0].rating, 5);
  assert.deepStrictEqual(r.criteria[0].findings, [{ id: 'agent1-r1-1', file: 'a.js', line: 3, severity: 'high', description: 'd' }]);
});

test('malformed JSON twice -> AI_BAD_JSON after 2 calls', async () => {
  replies = ['{"criteria":[]}', '{"criteria":[{"category":"Security","rating":3}]}'];
  calls = 0;
  await assert.rejects(runAgent(AGENTS.agent2, code), (err) => {
    assert.strictEqual(err.code, 'AI_BAD_JSON');
    assert.match(err.message, /missing criteria: Implementation/);
    return true;
  });
  assert.strictEqual(calls, 2);
});
