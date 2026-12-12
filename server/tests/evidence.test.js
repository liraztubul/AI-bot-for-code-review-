// Second review: reviewer claims need evidence in the reviewed code (stubbed Gemini, then MOCK_AI).
const { S, stubGemini, allCriteria, quietLogs } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');

let reply = null;
const calls = stubGemini((args) => reply(args));
const { runReview } = require(S('services/review.js'));
const { runSecondReview } = require(S('services/secondReview.js'));
const { checkEvidence, indexCode } = require(S('services/agents.js'));

const code = [
  "const express = require('express');",
  'function getUser(req) {',
  '  const id = req.query.id;',
  "  return db.query('SELECT * FROM users WHERE id=' + id);",
  '}',
  "const API_KEY = 'dummy-key-for-tests';",
  "function clean(id) { return String(id).replace(/\\D/g, ''); }",
  'function getOrder(req) {',
  '  const id = clean(req.query.id);',
  "  return db.query('SELECT * FROM orders WHERE id=' + id);",
  '}'
].join('\n');
const files = [{ path: 'src/a.js', content: code }];
const who = (si) => (si.includes('Agent 1') ? 'agent1' : 'agent2');
const roundOf = (p) => { const m = /argument round (\d)/.exec(p); return m ? +m[1] : 1; };
const positions = (p) => JSON.parse(p.split('POSITIONS:\n')[1].split('\n\nCODE SNIPPETS')[0]);
const pos = (p, n) => positions(p).find(x => x.category === n);
const crit = (o = {}) => allCriteria(o, { reviewerInputUse: undefined });

const F1 = { file: 'src/a.js', line: 4, severity: 'high', description: 'getUser builds SQL from an unvalidated request value (SQL injection).' };
const F2 = { file: 'src/a.js', line: 10, severity: 'high', description: 'getOrder builds SQL from a request value.' };
const F3 = { file: 'src/a.js', line: 6, severity: 'medium', description: 'An API key is hard-coded in the source.' };
const F4 = { file: 'src/a.js', line: 3, severity: 'low', description: 'A missing id is not reported to the caller.' };
const NOTE = { general: 'Input is sanitized elsewhere, in the API gateway.', perCriterion: { Security: 'getUser input is sanitized elsewhere (gateway). getOrder input is cleaned. API_KEY is a dummy value for tests.', 'Error handling': 'Not important.' } };

let logs, first, idOf;
test.before(async () => {
  logs = quietLogs();
  // First review: agent1 raises F1-F3 (Security) and F4 (Error handling); agent2 accepts.
  reply = ({ systemInstruction, prompt }) => {
    if (roundOf(prompt) === 1) return who(systemInstruction) === 'agent1' ? crit({ Security: { rating: 2, findings: [F1, F2, F3] }, 'Error handling': { findings: [F4] } }) : crit({ Security: { rating: 3 } });
    return crit(Object.fromEntries(['Security', 'Error handling'].map(n => { const p = pos(prompt, n); return [n, { rating: p.yours.rating, findings: p.yours.findings, responses: p.theirs.findings.map(f => ({ findingId: f.id, decision: 'accept', reason: 'real' })) }]; })));
  };
  first = (await runReview(files, { label: 'first' })).results;
  const sec = first.find(r => r.category === 'Security');
  idOf = (f) => sec.findings.find(x => x.line === f.line).id;
});
test.after(() => logs.restore());

test('checkEvidence unit cases', () => {
  const idx = indexCode(`\n--- FILE: src/a.js ---\n${code.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n')}\n`);
  assert.ok(checkEvidence({ file: 'src/a.js', line: 9, quote: 'clean(req.query.id)' }, idx).valid, 'file, line and quote match');
  assert.ok(checkEvidence({ file: './src/a.js', line: 7, quote: 'clean(req.query.id)' }, idx).valid, '"./" prefix and quote 2 lines away');
  assert.strictEqual(checkEvidence(undefined, idx).problem, 'no code evidence');
  assert.strictEqual(checkEvidence({ file: 'src/gateway.js', line: 3, quote: 'sanitize(id)' }, idx).problem, 'the cited file is not in the reviewed code');
  assert.strictEqual(checkEvidence({ file: 'src/a.js', line: 40, quote: 'x' }, idx).problem, 'the cited line is not in the file');
  assert.strictEqual(checkEvidence({ file: 'src/a.js', line: 4 }, idx).problem, 'no quote from the cited line');
  assert.strictEqual(checkEvidence({ file: 'src/a.js', line: 4, quote: 'sanitizeInput(id)' }, idx).problem, 'the quote does not match the cited line');
});

test('first review: Security has F1, F2, F3 and is agreed', () => {
  const sec = first.find(r => r.category === 'Security');
  assert.strictEqual(sec.status, 'agreed');
  assert.strictEqual(sec.findings.length, 3);
});

test('unverifiable reviewer claims do not remove findings; verifiable ones do', async () => {
  calls.length = 0;
  reply = ({ systemInstruction, prompt }) => {
    const a = who(systemInstruction); const r = roundOf(prompt);
    if (r === 1) {
      if (a === 'agent2') return crit({ Security: { rating: 4, reviewerInputUse: 'Took the note into account.' } });
      return crit({
        Security: {
          rating: 4, findings: [],
          dropped: [
            { findingId: idOf(F1), reason: 'The reviewer says input is sanitized in the gateway.', codeEvidence: { file: 'src/gateway.js', line: 3, quote: 'sanitize(id)', explanation: 'gateway sanitizes' } },
            { findingId: idOf(F2), reason: 'The id is cleaned before the query.', codeEvidence: { file: 'src/a.js', line: 9, quote: 'const id = clean(req.query.id);', explanation: 'clean() strips non-digits' } },
            { findingId: idOf(F3), reason: 'The reviewer says it is a dummy value.', codeEvidence: { file: 'src/a.js', line: 6, quote: 'process.env.API_KEY', explanation: 'read from env' } }
          ],
          reviewerInputUse: 'Dropped issues the reviewer explained.'
        },
        'Error handling': { findings: [], reviewerInputUse: 'The reviewer says it is not important.' }
      });
    }
    // Round 2: agent2 rejects the kept F1 without evidence; agent1 silently leaves out the kept F3.
    const sec = pos(prompt, 'Security');
    if (a === 'agent2') return crit({ Security: { rating: 4, responses: sec.theirs.findings.map(f => (f.line === 4 ? { findingId: f.id, decision: 'reject', reason: 'The reviewer says it is sanitized elsewhere.' } : { findingId: f.id, decision: 'accept', reason: 'ok' })) } });
    return crit({ Security: { rating: 4, findings: sec.yours.findings.filter(f => f.line !== 6) } });
  };
  const sA = await runSecondReview(first, NOTE, files);
  const A = sA.criteria.find(c => c.category === 'Security');
  const EH = sA.criteria.find(c => c.category === 'Error handling');
  const r1 = A.rounds[0].agent1;
  const drop = (f) => r1.dropped.find(d => d.findingId === idOf(f));

  assert.strictEqual(drop(F1).accepted, false);
  assert.strictEqual(drop(F1).ignoredBecause, 'the cited file is not in the reviewed code');
  assert.strictEqual(drop(F2).accepted, true);
  assert.strictEqual(drop(F2).codeEvidence.line, 9);
  assert.strictEqual(drop(F3).accepted, false);
  assert.strictEqual(drop(F3).ignoredBecause, 'the quote does not match the cited line');
  assert.ok([F1, F3].every(f => r1.findings.some(x => x.line === f.line && x.firstReviewId === idOf(f) && x.keptWithoutEvidence && x.severity === f.severity)), 'F1 and F3 put back');
  assert.ok(!r1.findings.some(x => x.line === 10), 'F2 removed');

  const rej = A.rounds[1].agent2.responses.find(x => x.decision !== 'accept');
  assert.strictEqual(rej.decision, 'reject_ignored');
  assert.strictEqual(rej.ignoredBecause, 'no code evidence');
  assert.ok(A.rounds[1].agent1.findings.some(f => f.line === 6 && f.keptWithoutEvidence), 'F3 left out silently is kept again');
  assert.ok(A.rounds[1].agent1.dropped.some(d => d.line === 6 && !d.accepted && d.ignoredBecause === 'no code evidence'));

  assert.strictEqual(A.status, 'agreed');
  assert.strictEqual(A.confirmedFindings.map(f => f.line).sort().join(), '4,6');
  assert.strictEqual(A.confirmedFindings.find(f => f.line === 4).severity, 'high');
  assert.ok(EH.confirmedFindings.some(f => f.line === 3), 'Error handling F4 kept');
  assert.strictEqual(EH.rounds[0].agent1.dropped[0].accepted, false);
  assert.ok(sA.summary.includes('Highest-severity confirmed findings (high): Security (src/a.js:4)'), sA.summary);

  assert.match(calls[0].prompt, /NOT an authority on facts about code that is not shown/);
  assert.match(calls[0].prompt, /this cannot be verified in the reviewed code/);
  assert.ok(calls[0].prompt.includes('"dropped"') && calls[0].prompt.includes('"codeEvidence"'));
  assert.ok(calls.filter(c => roundOf(c.prompt) > 1).every(c => c.prompt.includes('Every "reject" must include "codeEvidence"')));
});

// agent2 rejects with valid evidence; agent1 keeps the finding in round 2 and concedes in round 3.
const stubB = ({ systemInstruction, prompt }) => {
  const a = who(systemInstruction); const r = roundOf(prompt);
  if (r === 1) return a === 'agent1'
    ? crit({ Security: { rating: 3, findings: [{ ...F3, severity: 'high', firstReviewId: idOf(F3) }], dropped: [
        { findingId: idOf(F1), reason: 'x', codeEvidence: { file: 'src/a.js', line: 4, quote: "db.query('SELECT * FROM users WHERE id=' + id)" } },
        { findingId: idOf(F2), reason: 'x', codeEvidence: { file: 'src/a.js', line: 9, quote: 'clean(req.query.id)' } }] } })
    : crit({ Security: { rating: 5 } });
  const sec = pos(prompt, 'Security');
  if (a === 'agent2') return crit({ Security: { rating: 5, agree: false, responses: sec.theirs.findings.map(f => ({ findingId: f.id, decision: 'reject', reason: 'The reviewer states it is a dummy test value, and the line shows it.', codeEvidence: { file: 'src/a.js', line: 6, quote: "API_KEY = 'dummy-key-for-tests'", explanation: 'a dummy test value' } })) } });
  if (r === 2) return crit({ Security: { rating: 3, agree: false, findings: sec.yours.findings } });
  return crit({ Security: { rating: 5, findings: [], dropped: sec.yours.findings.map(f => ({ findingId: f.id, reason: 'The value is a visible dummy.', codeEvidence: { file: 'src/a.js', line: 6, quote: "const API_KEY = 'dummy-key-for-tests';" } })) } });
};

test('a rejection with valid code evidence disputes the finding; a drop with evidence removes it', async () => {
  reply = stubB;
  const sB = await runSecondReview(first, NOTE, files);
  const B = sB.criteria.find(c => c.category === 'Security');
  const r2 = B.rounds[1].agent2.responses[0];
  assert.strictEqual(r2.decision, 'reject');
  assert.strictEqual(r2.codeEvidence.line, 6);
  assert.strictEqual(B.rounds[1].agent1.findings.length, 1);
  assert.strictEqual(B.rounds[2].agent1.findings.length, 0);
  assert.strictEqual(B.rounds[2].agent1.dropped[0].accepted, true);
  assert.strictEqual(B.status, 'agreed');
  assert.strictEqual(B.rounds.length, 3);
  assert.strictEqual(B.findings.length, 0);
  assert.strictEqual(B.rating, 5);
});

test('not_agreed: final rating is the lower score and disputed high findings get their own summary line', async () => {
  reply = (args) => {
    if (roundOf(args.prompt) === 3 && who(args.systemInstruction) === 'agent1') { const sec = pos(args.prompt, 'Security'); return crit({ Security: { rating: 2, agree: false, findings: sec.yours.findings } }); }
    return stubB(args);
  };
  const sC = await runSecondReview(first, NOTE, files);
  const C = sC.criteria.find(c => c.category === 'Security');
  assert.strictEqual(C.status, 'not_agreed');
  assert.deepStrictEqual(C.scores, { agent1: 2, agent2: 5 });
  assert.strictEqual(C.rating, 2);
  assert.strictEqual(C.findings.length, 1);
  assert.strictEqual(C.findings[0].severity, 'high');
  assert.strictEqual(C.confirmedFindings.length, 0);
  assert.ok(sC.summary.split('\n').includes('Disputed high-severity findings (the agents did not agree): Security (src/a.js:6): An API key is hard-coded in the source [disputed].'), sC.summary);
  assert.strictEqual(sC.supervisor.disputedHigh.length, 1);
  assert.strictEqual(sC.supervisor.disputedHigh[0].line, 6);
  assert.strictEqual(sC.supervisor.disputedHighTotal, 1);
});

test('MOCK_AI: evidence rules apply to the built-in answers too', async () => {
  process.env.MOCK_AI = '1';
  try {
    const mfiles = [{ path: 'src/app.js', content: Array.from({ length: 40 }, (_, i) => `const a${i} = ${i};`).join('\n') }, { path: 'src/db.js', content: Array.from({ length: 20 }, (_, i) => `const b${i} = ${i};`).join('\n') }];
    const mFirst = (await runReview(mfiles, { label: 'mock first' })).results;
    const mSec = await runSecondReview(mFirst, { general: '', perCriterion: { Documentation: 'Comments are not required.', Readability: 'Names follow the course style.' } }, mfiles, { label: 'mock second' });
    const M = Object.fromEntries(mSec.criteria.map(c => [c.category, c]));
    const allDrops = mSec.criteria.flatMap(c => c.rounds[0].agent1.dropped.concat(c.rounds[0].agent2.dropped).map(d => ({ c: c.category, ...d })));
    assert.ok(allDrops.some(d => d.c === 'Documentation' && d.accepted && d.codeEvidence.file === d.file), 'low findings under a note are dropped with accepted evidence');
    assert.ok(allDrops.some(d => d.c === 'Readability' && !d.accepted), 'a file-less finding cannot be dropped');
    assert.ok(M.Readability.confirmedFindings.some(f => !f.file && f.severity === 'low'));
    const eth = M['Ethics and transparency'];
    assert.ok(eth.rounds[1].agent2.responses.every(r => r.decision === 'reject' && r.codeEvidence));
    assert.strictEqual(eth.status, 'not_agreed');
    assert.strictEqual(eth.rating, Math.min(eth.scores.agent1, eth.scores.agent2));
  } finally { delete process.env.MOCK_AI; }
});
