// Run with: npm test (node's built-in test runner). Renders the review components to HTML with Vite's
// SSR loader (no browser, no network). reviewUi.fixture.json holds real server output, made offline
// with MOCK_AI and a stubbed Gemini: mock = a MOCK_AI second review, evidence = the second-review
// evidence cases (A: claims without evidence, C: not agreed), truncation = a review with skipped files.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

// One spelling of the drive letter, so React is loaded once (a "c:" / "C:" mix loads it twice on Windows).
const clientRoot = fileURLToPath(new URL('../../../', import.meta.url)).replace(/^[a-z]:/, d => d.toUpperCase());
const require = createRequire(clientRoot + 'package.json');
const React = require('react');
const { renderToString } = require('react-dom/server');
const fixture = JSON.parse(fs.readFileSync(new URL('./reviewUi.fixture.json', import.meta.url), 'utf8'));

// Test-only transform: open the collapsible rounds so their content is rendered.
const openRounds = { name: 'open-rounds', transform(code, id) { return id.endsWith('ArgumentRounds.jsx') ? code.replace('useState(false)', 'useState(true)') : null; } };
const viteOptions = (plugins = []) => ({ root: clientRoot, logLevel: 'silent', plugins, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });

let vite, viteOpen;
const load = (server, file) => server.ssrLoadModule(`/src/components/Workspace/${file}`);
const strip = (s) => s.replace(/<!-- -->/g, '').replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const noop = () => {};

before(async () => {
  vite = await createServer(viteOptions());
  viteOpen = await createServer(viteOptions([openRounds]));
});
after(async () => {
  await vite?.close();
  await viteOpen?.close();
});

async function renderChecklist(props) {
  const { default: Checklist } = await load(vite, 'Checklist.jsx');
  const { INITIAL_CHECKLIST } = await load(vite, 'workspaceConstants.js');
  return strip(renderToString(React.createElement(Checklist, {
    items: INITIAL_CHECKLIST, onToggle: noop, analysisResults: fixture.truncation.secondReview.criteria, argumentLog: null,
    studentOverrides: {}, markAsNonIssue: noop, saveChecklistComment: noop, isAnalyzing: false, runAnalysis: noop,
    onFileSelect: noop, projectName: 'p', reviewerResponse: null, isRunningSecondReview: false, onSubmitResponse: noop, ...props
  })));
}

async function renderSecondReview(server, secondReview, reviewerResponse = null) {
  const { default: SecondReview } = await load(server, 'SecondReview.jsx');
  return strip(renderToString(React.createElement(SecondReview, { secondReview, reviewerResponse, isRunning: false, onViewCode: noop })));
}

// The <button ...> tag that contains a given label.
const button = (html, label) => {
  const i = html.indexOf(label);
  assert.ok(i !== -1, `label "${label}" is rendered`);
  const start = html.lastIndexOf('<button', i);
  return html.slice(start, html.indexOf('>', start) + 1);
};
const isDisabled = (tag) => tag.includes(' disabled=""');

test('buttons: both enabled when no review is running', async () => {
  const html = await renderChecklist({ studentOverrides: { Testing: { comment: 'note' } } });
  assert.ok(!isDisabled(button(html, 'Re-run Review')));
  assert.ok(!isDisabled(button(html, 'Send and run second review')));
});

test('buttons: while the first review runs, Run and the second-review button are disabled', async () => {
  const html = await renderChecklist({ studentOverrides: { Testing: { comment: 'note' } }, isAnalyzing: true });
  assert.ok(isDisabled(button(html, 'Agents reviewing...')));
  assert.ok(isDisabled(button(html, 'Wait for the review to finish')));
});

test('buttons: while the second review runs, Run is disabled with a tooltip', async () => {
  const html = await renderChecklist({ studentOverrides: { Testing: { comment: 'note' } }, isRunningSecondReview: true });
  const run = button(html, 'Re-run Review');
  assert.ok(isDisabled(run));
  assert.ok(run.includes('Wait for the second review to finish.'));
  assert.ok(isDisabled(button(html, 'Running second review...')));
});

test('skipped files: the Review tab lists every file that was not reviewed', async () => {
  const { meta } = fixture.truncation;
  const html = await renderChecklist({ argumentLog: meta });
  assert.ok(html.includes(`Only ${meta.filesIncluded} of ${meta.filesTotal} code files were reviewed. These ${meta.skippedFiles.length} files were NOT reviewed:`));
  for (const f of meta.skippedFiles) assert.ok(html.includes(`<code>${f.path}</code>`), f.path);
  assert.ok(html.includes('did not fit the size limit'));
  assert.ok(html.includes('could not be downloaded'));
  assert.ok(html.includes('beyond the 100-file limit'));
  assert.ok(html.includes('role="alert"'));
});

test('skipped files: no notice when nothing was skipped, or for an old argumentLog', async () => {
  const { meta } = fixture.truncation;
  assert.ok(!(await renderChecklist({ argumentLog: { ...meta, truncated: false, skippedFiles: [] } })).includes('were NOT reviewed'));
  assert.ok(!(await renderChecklist({ argumentLog: { rounds: 3, files: 7 } })).includes('were NOT reviewed'));
  assert.ok(!(await renderChecklist({ argumentLog: null })).includes('were NOT reviewed'));
});

test('skipped files: the Final Review tab shows the same notice from secondReview.meta', async () => {
  const { meta, secondReview } = fixture.truncation;
  const html = await renderSecondReview(vite, secondReview);
  assert.ok(html.includes(`Only ${meta.filesIncluded} of ${meta.filesTotal} code files were reviewed.`));
  for (const f of meta.skippedFiles) assert.ok(html.includes(`<code>${f.path}</code>`), f.path);
});

test('final review: summary, verdict labels, status badges and the reviewer input', async () => {
  const { secondReview, reviewerResponse } = fixture.mock;
  const html = await renderSecondReview(vite, secondReview, reviewerResponse);
  assert.ok(html.includes('Overall score:'));
  assert.ok(html.includes('>Improved<') && html.includes('>Unchanged<') && html.includes('>Agents still disagree<'));
  assert.ok(!html.includes('>not_agreed<') && !html.includes('>improved<'), 'raw verdict codes are not shown');
  assert.ok(html.includes('>Not agreed<'));
  assert.ok(html.includes('Your input: Strict Reviewer:'));
  assert.strictEqual((html.match(/the agents' argument/g) || []).length, 13);
});

test('final review: the rounds of a criterion render (collapsed)', async () => {
  const { default: ArgumentRounds } = await load(vite, 'ArgumentRounds.jsx');
  const sec = fixture.mock.secondReview.criteria.find(c => c.category === 'Security');
  const html = strip(renderToString(React.createElement(ArgumentRounds, { rounds: sec.rounds, onViewCode: noop })));
  assert.ok(html.includes(`(${sec.rounds.length} round`));
});

test('final review: an old stored format (no rounds) still renders', async () => {
  const old = { summary: 'Old lead summary', overallRating: 3.7, criteria: [{ category: 'Testing', rating: 5, previousRating: 4, firstReviewStatus: 'agreed', verdict: 'Keeps the agreed first-review result.', reviewerInputApplied: 'Took the note into account', confirmedFindings: [] }] };
  const html = await renderSecondReview(vite, old);
  assert.ok(html.includes('Keeps the agreed first-review result.'));
  assert.ok(html.includes('>Agreed<'));
  assert.ok(!html.includes('argument'));
});

test('evidence: accepted and refused drops, put-back findings and ignored rejections are explained', async () => {
  const html = await renderSecondReview(viteOpen, fixture.evidence.A, fixture.evidence.reviewerResponse);
  assert.ok(html.includes('Drops') && html.includes('const id = clean(req.query.id);'));
  assert.ok(html.includes('Tried to drop'));
  assert.ok(html.includes('(kept: the cited file is not in the reviewed code)'));
  assert.ok(html.includes('(kept: the quote does not match the cited line)'));
  assert.ok(html.includes('kept: dropped without code evidence'));
  assert.ok(html.includes('Rejects without evidence') && html.includes('(ignored: no code evidence)'));
  assert.ok(html.includes('Highest-severity confirmed findings (high)'));
});

test('evidence: not agreed shows both scores, the lower-score note and the disputed high line', async () => {
  const html = await renderSecondReview(viteOpen, fixture.evidence.C, fixture.evidence.reviewerResponse);
  assert.ok(html.includes('Strict Reviewer: 2 / 5 · Skeptic: 5 / 5'));
  assert.ok(html.includes('the final score is the lower one'));
  assert.ok(html.includes('>Rejects<') && html.includes("API_KEY = 'dummy-key-for-tests'"));
  assert.ok(html.includes('Disputed high-severity findings (the agents did not agree): Security (src/a.js:6)'));
  assert.ok(html.includes('[disputed]'));
});

const ONE_POINT_NOTE = 'the agents agreed; scores one point apart count as agreement, and the final score is the lower one.';
const withScores = (criterion, status, agent1, agent2) => ({ ...criterion, status, scores: { agent1, agent2 }, rating: Math.min(agent1, agent2) });

test('scores one point apart on an agreed criterion are explained in both reviews', async () => {
  const { criteria } = fixture.truncation.secondReview;
  const only = (status, a, b) => criteria.map((c, i) => (i === 0 ? withScores(c, status, a, b) : withScores(c, 'agreed', 4, 4)));
  const both = async (list) => [
    await renderChecklist({ analysisResults: list }),
    await renderSecondReview(vite, { ...fixture.truncation.secondReview, criteria: list })
  ];
  for (const html of await both(only('agreed', 4, 5))) assert.strictEqual(html.split(ONE_POINT_NOTE).length - 1, 1);
  for (const html of await both(only('agreed', 4, 4))) assert.ok(!html.includes(ONE_POINT_NOTE), 'equal scores need no explanation');
  for (const html of await both(only('not_agreed', 4, 5))) assert.ok(!html.includes(ONE_POINT_NOTE), 'not agreed has its own note');
});

test('a failed review is shown on the page', async () => {
  const html = await renderChecklist({ reviewError: 'Analysis failed: GitHub rate limit reached.' });
  assert.match(html, /role="alert"[^>]*>Analysis failed: GitHub rate limit reached\.</);
  assert.ok(!(await renderChecklist({ reviewError: null })).includes('role="alert"'));
});

test('no browser alert() is left in the client', () => {
  const src = fileURLToPath(new URL('../../', import.meta.url));
  const files = fs.readdirSync(src, { recursive: true }).filter(f => /\.jsx?$/.test(f) && !/\.test\.js$/.test(f));
  assert.ok(files.length > 10);
  assert.deepStrictEqual(files.filter(f => /\balert\(/.test(fs.readFileSync(src + f, 'utf8'))), []);
});
