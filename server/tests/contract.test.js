// CONTRACT.md stays true: its JSON examples, error messages and constants are checked against the code (MOCK_AI).
const { S, quietLogs } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

process.env.MOCK_AI = '1';
const doc = fs.readFileSync(path.join(S('..'), 'CONTRACT.md'), 'utf8').split(String.fromCharCode(13)).join('');
const { runReview, isAgreed, mergeFindings, MAX_ROUNDS } = require(S('services/review.js'));
const { runSecondReview, normalizeReviewerInput, supervise } = require(S('services/secondReview.js'));
const { CRITERIA_NAMES, SCORE_SCALE, SEVERITY_LEVELS } = require(S('services/rubric.js'));
const { CODE_EXTENSIONS, SKIP_DIRS } = require(S('services/codeFiles.js'));
const { AGENTS, MAX_CODE_CHARS_PER_AGENT, checkEvidence } = require(S('services/agents.js'));

// Code loading for both sources lives in services/projectSource.js; text checks look there as well.
const projectSourceText = () => (fs.existsSync(S('services/projectSource.js')) ? fs.readFileSync(S('services/projectSource.js'), 'utf8') : '');
const check = (label, ok, detail = '') => assert.ok(ok, detail ? `${label} -> ${detail}` : label);
const example = (name) => { const m = doc.match(new RegExp(`<!-- example:${name} -->\\s*\`\`\`json\\n([\\s\\S]*?)\`\`\``)); if (!m) throw new Error('missing example ' + name); return JSON.parse(m[1]); };
const keys = (o) => Object.keys(o).sort().join(',');

// A real MOCK_AI review to compare the examples with.
const files = [{ path: 'src/app.js', content: Array.from({ length: 40 }, (_, i) => `a${i}`).join('\n') }, { path: 'src/db.js', content: Array.from({ length: 20 }, (_, i) => `b${i}`).join('\n') }];
let results, meta, real, realItem, realFinal, realMerged, realR1, realR2, realResp, logs;
test.before(async () => {
  logs = quietLogs();
  ({ results, meta } = await runReview(files, { label: 'contract' }));
  real = Object.fromEntries(results.map(r => [r.category, r]));
  realItem = real['Security'];
  realFinal = realItem.findings[0];
  realMerged = real['Readability'].findings.find(f => f.mergedIds);
  realR1 = real['Implementation'].rounds[0].agent1;
  realR2 = real['Implementation'].rounds[1].agent1;
  realResp = real['Implementation'].rounds[1].agent2.responses[0];
});
test.after(() => { logs.restore(); delete process.env.MOCK_AI; });

test('CONTRACT.md: the /analyze response example matches the code', async () => {
  const ex = example('analyze-response');
  for (const item of ex) {
    const tag = item.category;
    check(`${tag}: item keys = real item keys`, keys(item) === keys(realItem), `${keys(item)} vs ${keys(realItem)}`);
    for (const f of item.findings) check(`${tag}: final finding keys`, keys(f) === keys(f.mergedIds ? realMerged : realFinal) && Array.isArray(f.raisedBy));
    item.rounds.forEach(r => ['agent1', 'agent2'].forEach(a => {
      const p = r[a];
      check(`${tag} round ${r.round} ${a}: position keys`, keys(p) === keys(r.round === 1 ? realR1 : realR2), `${keys(p)} vs ${keys(r.round === 1 ? realR1 : realR2)}`);
      (p.findings || []).forEach(f => check(`${tag} round ${r.round} ${a}: round finding keys`, keys(f) === keys(realR1.findings[0] || realR2.findings[0])));
      (p.responses || []).forEach(x => check(`${tag} round ${r.round} ${a}: response keys`, keys(x) === keys(realResp)));
    }));
    // Rebuild the item from its own rounds with the code's rules
    let status = null; let frozenAt = null;
    item.rounds.forEach(r => { if (!status && isAgreed(r.agent1, r.agent2, r.round)) { status = 'agreed'; frozenAt = r.round; } });
    status = status || 'not_agreed';
    check(`${tag}: status follows the agreement rule (${status})`, status === item.status && (status === 'agreed' ? frozenAt === item.rounds.length : item.rounds.length === MAX_ROUNDS));
    const last = item.rounds[item.rounds.length - 1];
    check(`${tag}: rating = floor(avg) (agreed) or min (not_agreed), scores = last round`, item.rating === (item.status === 'not_agreed' ? Math.min(last.agent1.rating, last.agent2.rating) : Math.floor((last.agent1.rating + last.agent2.rating) / 2)) && item.scores.agent1 === last.agent1.rating && item.scores.agent2 === last.agent2.rating);
    check(`${tag}: reasoning built from the last round`, item.reasoning === `${AGENTS.agent1.name}: ${last.agent1.reasoning}\n${AGENTS.agent2.name}: ${last.agent2.reasoning}`);
    const dec = (resp, id) => { const r = (resp || []).find(x => x.findingId === id); return r ? r.decision : null; };
    const all = mergeFindings([...last.agent1.findings.map(f => ({ ...f, raisedBy: 'agent1', otherDecision: dec(last.agent2.responses, f.id) })), ...last.agent2.findings.map(f => ({ ...f, raisedBy: 'agent2', otherDecision: dec(last.agent1.responses, f.id) }))]);
    const undisputed = all.filter(f => f.otherDecision !== 'reject');
    const expected = status === 'agreed' ? undisputed : all;
    check(`${tag}: findings match the code's merge/filter`, JSON.stringify(expected) === JSON.stringify(item.findings), JSON.stringify(expected));
    const ranked = (undisputed.length ? undisputed : all).slice().sort((x, y) => SEVERITY_LEVELS.indexOf(x.severity) - SEVERITY_LEVELS.indexOf(y.severity));
    const wf = ranked.find(f => f.file) || null;
    check(`${tag}: severity/offendingFile/offendingLine`, item.severity === (ranked[0] ? ranked[0].severity : null) && item.offendingFile === (wf ? wf.file : null) && item.offendingLine === (wf ? wf.line : null));
  }
});

test('CONTRACT.md: the merged finding example equals mergeFindings()', async () => {
  const mf = example('merged-finding');
  const rebuilt = mergeFindings([
    { id: 'agent1-r1-2', file: mf.file, line: mf.line, severity: 'medium', description: mf.description.split('\n')[1], raisedBy: 'agent1', otherDecision: 'accept' },
    { id: 'agent2-r1-3', file: mf.file, line: mf.line, severity: 'high', description: mf.description.split('\n')[0], raisedBy: 'agent2', otherDecision: 'accept' }])[0];
  check('merged example equals mergeFindings() output', JSON.stringify(rebuilt) === JSON.stringify(mf), JSON.stringify(rebuilt));
  check('merged example keys = real merged keys', keys(mf) === keys(realMerged));
});

test('CONTRACT.md: the second-review request and response examples match the code', async () => {
  const reqEx = example('second-review-request');
  const norm = normalizeReviewerInput(reqEx);
  check('request example is accepted; "security" -> "Security"', norm && keys(norm.perCriterion) === 'Security,Testing');
  check('missing body -> null (400)', normalizeReviewerInput(undefined) === null);
  check('unknown/empty notes dropped', keys(normalizeReviewerInput({ perCriterion: { Nope: 'x', Testing: '  ' }, general: 'g' }).perCriterion) === '');
  const sr = await runSecondReview(results, { general: 'g', perCriterion: { Security: 'note' } }, files);
  const realSr = { ...sr, startedAt: 1, finishedAt: 1 };
  const resEx = example('second-review-response');
  check('second review top-level keys', keys(resEx) === keys(realSr), `${keys(resEx)} vs ${keys(realSr)}`);
  check('criteria item keys', resEx.criteria.every(c => keys(c) === keys(sr.criteria[0])), keys(sr.criteria[0]));
  check('supervisor keys + topFindings item keys', keys(resEx.supervisor) === keys(sr.supervisor) && resEx.supervisor.topFindings.every(f => keys(f) === keys(sr.supervisor.topFindings[0])));
  check('meta keys', keys(resEx.meta) === keys(sr.meta), keys(sr.meta));
  const realSec = sr.criteria.find(c => c.category === 'Security');
  const realCf = sr.criteria.flatMap(c => c.confirmedFindings)[0];
  check('confirmedFindings keys', resEx.criteria.flatMap(c => c.confirmedFindings).every(f => keys(f) === keys(realCf)));
  resEx.criteria.forEach(c => c.rounds.forEach(r => ['agent1', 'agent2'].forEach(a => {
    const realPos = realSec.rounds[Math.min(r.round, realSec.rounds.length) - 1][a];
    const want = r.round === 1 ? keys(sr.criteria.find(x => x.rounds.length >= 1).rounds[0][a]) : keys(sr.criteria.find(x => x.rounds.length >= 2).rounds[1][a]);
    check(`${c.category} round ${r.round} ${a}: position keys (with reviewerInputUse)`, keys(r[a]) === want, `${keys(r[a])} vs ${want}`);
  })));
  const NO = (t) => !t || /^\s*no input\.?\s*$/i.test(t);
  for (const c of resEx.criteria) {
    let status = null; let at = null;
    c.rounds.forEach(r => { if (!status && isAgreed(r.agent1, r.agent2, r.round)) { status = 'agreed'; at = r.round; } });
    status = status || 'not_agreed';
    const last = c.rounds[c.rounds.length - 1];
    check(`${c.category}: status by the agreement rule`, status === c.status && (status === 'agreed' ? at === c.rounds.length : c.rounds.length === 3));
    check(`${c.category}: rating = floor(avg) (agreed) or min (not_agreed), scores = last round`, c.rating === (c.status === 'not_agreed' ? Math.min(last.agent1.rating, last.agent2.rating) : Math.floor((last.agent1.rating + last.agent2.rating) / 2)) && c.scores.agent1 === last.agent1.rating && c.scores.agent2 === last.agent2.rating);
    const v = c.status === 'not_agreed' ? 'not_agreed' : c.rating === c.previousRating ? 'unchanged' : c.rating > c.previousRating ? 'improved' : 'lowered';
    check(`${c.category}: verdict "${c.verdict}" follows the rule`, v === c.verdict);
    const applied = ['agent1', 'agent2'].filter(a => !NO(last[a].reviewerInputUse)).map(a => `${AGENTS[a].name}: ${last[a].reviewerInputUse}`).join('\n');
    check(`${c.category}: reviewerInputApplied built from last round`, applied === c.reviewerInputApplied);
    check(`${c.category}: reasoning from last round`, c.reasoning === `${AGENTS.agent1.name}: ${last.agent1.reasoning}\n${AGENTS.agent2.name}: ${last.agent2.reasoning}`);
    const dec = (resp, id) => { const r = (resp || []).find(x => x.findingId === id); return r ? r.decision : null; };
    const all = mergeFindings([...last.agent1.findings.map(f => ({ ...f, raisedBy: 'agent1', otherDecision: dec(last.agent2.responses, f.id) })), ...last.agent2.findings.map(f => ({ ...f, raisedBy: 'agent2', otherDecision: dec(last.agent1.responses, f.id) }))]);
    const fnd = c.status === 'agreed' ? all.filter(f => f.otherDecision !== 'reject') : all;
    check(`${c.category}: findings and confirmedFindings follow the code`, JSON.stringify(fnd) === JSON.stringify(c.findings) && JSON.stringify(fnd.filter(f => f.otherDecision !== 'reject').map(({ id, file, line, severity, description, raisedBy }) => ({ id, file, line, severity, description, raisedBy }))) === JSON.stringify(c.confirmedFindings));
    check(`${c.category}: finding ids use "-s"`, c.findings.every(f => /-s\d-\d+$/.test(f.id)));
  }
  const lines = resEx.summary.split('\n');
  const where = (f) => `${f.category} (${f.file}:${f.line}): ${f.description.split('\n')[0].replace(/[.\s]+$/, '')}`;
  check('summary: 6 lines in the documented format', lines.length === 6 && lines[0] === `Overall score: ${resEx.overallRating} / 5 (average of the 13 final ratings, rounded down; a not-agreed criterion counts with the lower of the two scores).` && lines[1] === `The agents agreed on ${resEx.supervisor.agreed} of 13 criteria.` && lines[2] === `Not agreed: ${resEx.supervisor.notAgreed.join(', ')}.` && lines[3] === `Rating changed versus the first review: ${resEx.supervisor.changed.map(x => `${x.category} ${x.from} -> ${x.to}`).join('; ')}.` && lines[4] === `Highest-severity confirmed findings (${resEx.supervisor.topSeverity}): ${resEx.supervisor.topFindings.map(where).join('; ')}.`);
  check('summary line 6 matches disputedHigh', resEx.supervisor.disputedHigh.length ? lines[5] === `Disputed high-severity findings (the agents did not agree): ${resEx.supervisor.disputedHigh.map(f => where(f) + ' [disputed]').join('; ')}.` : lines[5] === 'Disputed high-severity findings: none.');
  check('supervisor.disputedHigh: topFindings shape, total matches', resEx.supervisor.disputedHigh.every(f => keys(f) === keys(resEx.supervisor.topFindings[0])) && resEx.supervisor.disputedHighTotal === resEx.supervisor.disputedHigh.length);
  const exDrop = resEx.criteria.flatMap(c => c.rounds.flatMap(r => [...r.agent1.dropped, ...r.agent2.dropped]));
  const analyzeSec = example('analyze-response').find(c => c.category === 'Security');
  check('example drop: documented keys and evidence keys, drops the section-3 finding', exDrop.length === 1 && keys(exDrop[0]) === keys({ findingId: 1, file: 1, line: 1, severity: 1, description: 1, reason: 1, codeEvidence: 1, accepted: 1 }) && keys(exDrop[0].codeEvidence) === keys(checkEvidence({ file: 'x', line: 1, quote: 'abc' }, {}).evidence) && exDrop[0].accepted === true && exDrop[0].findingId === analyzeSec.findings[0].id && exDrop[0].description === analyzeSec.findings[0].description && exDrop[0].file === analyzeSec.findings[0].file && exDrop[0].line === analyzeSec.findings[0].line);
  check('example: no second-review finding keeps the dropped file:line', !resEx.criteria.some(c => c.findings.some(f => f.file === exDrop[0].file && f.line === exDrop[0].line)));
  check('example changes listed in supervisor.changed', resEx.criteria.filter(c => c.rating !== c.previousRating).every(c => resEx.supervisor.changed.some(x => x.category === c.category && x.from === c.previousRating && x.to === c.rating)));
  check('Supervisor summary format equals the code for the same data', (() => { const out = supervise(sr.criteria); return out.summary === sr.summary && out.summary.split('\n').length === 6; })());
  check('overallRating rounded DOWN to one decimal', sr.overallRating === Math.floor(sr.criteria.reduce((s, c) => s + c.rating, 0) * 10 / 13) / 10);
});

test('CONTRACT.md: the Project field examples match the code', async () => {
  check('argumentLog keys', keys(example('argument-log')) === keys({ ...meta, startedAt: 1, finishedAt: 1 }));
  const al = example('argument-log');
  check('argumentLog example: totals, reasons and truncated are consistent', al.files === al.filesIncluded && al.filesTotal === al.filesIncluded + al.skippedFiles.length && al.truncated === al.skippedFiles.length > 0 && al.skippedFiles.every(s => ['size_limit', 'file_limit', 'download_failed'].includes(s.reason) && (s.reason === 'size_limit') === ('chars' in s)) && al.codeChars <= MAX_CODE_CHARS_PER_AGENT);
  const cf = require(S('services/codeFiles.js'));
  check('section 8: lock files and exclusions match the code', cf.LOCK_FILES.every(n => doc.includes('`' + n + '`')) && ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'a.min.js', 'a.js.map', 'x/data.json'].every(cf.isExcludedFile) && !cf.isExcludedFile('x/package.json'));
  const srcAnalysis = fs.readFileSync(S('routes/analysis.js'), 'utf8');
  check('analyze responds { analysisResults, argumentLog }', srcAnalysis.includes('res.json({ analysisResults, argumentLog: project.argumentLog })'));
  check('reviewerResponse keys', keys(example('reviewer-response')) === keys({ general: 1, perCriterion: 1, submittedAt: 1 }));
  check('Project model has the documented fields', ['analysisResults', 'argumentLog', 'reviewerResponse', 'secondReview', 'studentOverrides', 'checkedChecklistIds', 'githubUrl', 'uploadedAt'].every(f => require(S('models/Project.js')).schema.path(f)));
});

test('CONTRACT.md: error messages, limits and constants match the code', async () => {
  const code = ['routes/analysis.js', 'routes/projects.js'].map(f => fs.readFileSync(S(f), 'utf8')).join('\n');
  const errStrings = [...doc.matchAll(/^\| [0-9][^|]*\| `([^`]+)`/gm)].map(m => m[1]).flatMap(s => s.split('` / `'));
  const codeAll = code + fs.readFileSync(S('services/github.js'), 'utf8') + fs.readFileSync(S('services/review.js'), 'utf8') + projectSourceText();
  // "<N>" in the docs stands for the size limit, built with ${MAX_CODE_CHARS_PER_AGENT} in review.js
  // Guard messages contain times: compare them with real messages from reviewGuard (placeholders as patterns)
  const guardMod = require(S('services/reviewGuard.js'));
  const guardMsgs = [];
  process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY = '1';
  guardMod.resetGuard();
  guardMod.startReview('vc', 'analyze');
  try { guardMod.startReview('vc', 'analyze'); } catch (e) { guardMsgs.push(e.message); }
  guardMod.resetGuard(); guardMod.startReview('vc2', 'analyze')();
  try { guardMod.startReview('vc2', 'analyze'); } catch (e) { guardMsgs.push(e.message); }
  guardMod.resetGuard(); delete process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY;
  const asPattern = (s) => new RegExp('^' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('<ISO time>', '\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z').replace('<N>', '\\d+') + '$');
  const missing = errStrings.filter(s => s.includes('<ISO time>')
    ? !guardMsgs.some(m => asPattern(s).test(m))
    : !codeAll.includes(s.split('<N>').join('${MAX_CODE_CHARS_PER_AGENT}')));
  check('guard: real 409 and 429 messages produced', guardMsgs.length === 2, guardMsgs.join(' | '));
  check(`all ${errStrings.length} error messages in the tables exist verbatim in the code`, missing.length === 0, missing.join(' | '));
  const limiterText = fs.readFileSync(S('routes/analysis.js'), 'utf8');
  check('rate limit 40 / 15 min and its message', /max: 40/.test(limiterText) && /15 \* 60 \* 1000/.test(limiterText));
  const tableNames = [...doc.matchAll(/^\| (\d+) \| ([A-Za-z ]+) \|$/gm)].map(m => m[2].trim());
  check('criteria table = CRITERIA_NAMES in order', JSON.stringify(tableNames) === JSON.stringify(CRITERIA_NAMES), JSON.stringify(tableNames));
  check('score table = SCORE_SCALE', Object.entries(SCORE_SCALE).every(([k, v]) => doc.includes(`| ${k} | ${v} |`)));
  check('extension list', doc.includes(CODE_EXTENSIONS.join(' ')));
  check('skip dirs', SKIP_DIRS.every(d => doc.includes('`' + d + '`')));
  check('MAX_ROUNDS = 3, MAX_CODE_CHARS_PER_AGENT default 400000 (as documented)', MAX_ROUNDS === 3 && MAX_CODE_CHARS_PER_AGENT === 400000 && doc.includes('(default 400,000)') && doc.includes('| `MAX_CODE_CHARS_PER_AGENT` | `400000` |'));
  const rv = fs.readFileSync(S('services/review.js'), 'utf8');
  check('snippet constants 5 / 20 / 40000', /SNIPPET_CONTEXT_LINES = 5;/.test(rv) && /SNIPPET_LINES_WITHOUT_LINE = 20;/.test(rv) && /MAX_SNIPPET_CHARS = 40000;/.test(rv));
  const sv = fs.readFileSync(S('services/secondReview.js'), 'utf8');
  check('input limits 5000 / 2000', /MAX_GENERAL_CHARS = 5000;/.test(sv) && /MAX_PER_CRITERION_CHARS = 2000;/.test(sv));
  check('100 files in the shared file loader', (limiterText + projectSourceText()).includes('loadCodeFiles(ctx, await fetchRepoTree(ctx), 100)'));
  check("default model 'gemini-3.5-flash-lite'", fs.readFileSync(S('services/agents.js'), 'utf8').includes("process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'"));
  check('key cooldown 1 hour', /COOLDOWN_MS = 60 \* 60 \* 1000/.test(fs.readFileSync(S('services/ai.js'), 'utf8')));
  check('mock: Performance 4/5 -> 4 and not_agreed = Security, Ethics', real['Performance'].rating === 4 && results.filter(r => r.status === 'not_agreed').map(r => r.category).sort().join() === 'Ethics and transparency,Security');
  check('mock: Bugs and errors + Performance agreed in round 1', real['Bugs and errors'].rounds.length === 1 && real['Performance'].rounds.length === 1);
  check('mock: Implementation agreed in round 3, Error handling in round 2', real['Implementation'].rounds.length === 3 && real['Error handling'].rounds.length === 2);
});
