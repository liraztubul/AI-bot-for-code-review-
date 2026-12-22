// File selection and whole-file packing: no file is cut, skipped files are reported (stubbed GitHub and Gemini).
const { S, stubGemini, allCriteria, quietLogs } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');

process.env.MAX_CODE_CHARS_PER_AGENT = '50000'; // small limit for the test (read when agents.js loads)

// Stub GitHub before codeFiles.js destructures it.
const github = require(S('services/github.js'));
const FAIL_DOWNLOAD = new Set(['src/broken.js']);
github.toRawUrl = (ctx, p) => `raw://${p}`;
github.githubFetch = async (url) => {
  const p = url.replace('raw://', '');
  if (FAIL_DOWNLOAD.has(p)) return { ok: false, status: 404 };
  return { ok: true, text: async () => `// ${p}\n` };
};
const { planCodeFiles, loadCodeFiles, isExcludedFile } = require(S('services/codeFiles.js'));

// Gemini stub: everyone agrees with no findings (1 round); prompts are recorded.
const calls = stubGemini(() => allCriteria());
const prompts = { get length() { return calls.length; }, at: (i) => calls[i].prompt };
const { runReview, packFiles } = require(S('services/review.js'));
const { runSecondReview } = require(S('services/secondReview.js'));
const { MAX_CODE_CHARS_PER_AGENT } = require(S('services/agents.js'));

const blob = (p) => ({ type: 'blob', path: p });
const lines = (prefix, n, width = 60) => Array.from({ length: n }, (_, i) => `${prefix} line ${i + 1} `.padEnd(width, 'x')).join('\n');

// Priority order: a huge file first (cannot fit alone), then 25 files of ~6,500 chars, then small ones.
const files = [{ path: 'src/huge.js', content: lines('huge', 1200) }];
for (let i = 0; i < 25; i++) files.push({ path: `src/mod${String(i).padStart(2, '0')}.js`, content: lines(`m${i}`, 100) });
for (let i = 0; i < 3; i++) files.push({ path: `src/small${i}.js`, content: lines(`s${i}`, 5) });
const pre = [{ path: 'src/broken.js', reason: 'download_failed' }, { path: 'src/extra.js', reason: 'file_limit' }];

let logs;
test.before(() => { logs = quietLogs(); });
test.after(() => logs.restore());

test('the test uses the small size limit', () => {
  assert.strictEqual(MAX_CODE_CHARS_PER_AGENT, 50000);
});

test('selection: exclusions and priority order', () => {
  const tree = [
    'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'web/app.min.js', 'web/app.js.map', 'web/style.css.map',
    'data/users.json', 'tsconfig.json', 'package.json', 'node_modules/lib/index.js', 'dist/bundle.js',
    'README.md', 'src/z.js', 'src/a.js', 'src/a.test.js', 'tests/helpers.js', 'index.js', 'web/index.html', 'web/style.css',
    'src/deep/inner/util.js', 'server/app.py'
  ].map(blob).concat([{ type: 'tree', path: 'src' }]);
  const chosen = planCodeFiles(tree, {}, 100).files.map(f => f.path);
  for (const p of ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'web/app.min.js', 'web/app.js.map', 'web/style.css.map', 'data/users.json', 'tsconfig.json']) {
    assert.ok(!chosen.includes(p), `${p} is skipped`);
  }
  assert.strictEqual(chosen.join(','), 'index.js,server/app.py,src/a.js,src/z.js,src/deep/inner/util.js,src/a.test.js,tests/helpers.js,web/index.html,web/style.css,package.json');
  assert.ok(isExcludedFile('a/Package-Lock.json') && !isExcludedFile('client/package.json') && isExcludedFile('x/app.MIN.js'));

  const limited = planCodeFiles(tree, {}, 4);
  assert.strictEqual(limited.files.map(f => f.path).join(','), 'index.js,server/app.py,src/a.js,src/z.js');
  assert.strictEqual(limited.overLimit.length, 6);
  assert.strictEqual(limited.overLimit[0], 'src/deep/inner/util.js');

  const sub = planCodeFiles([blob('client/src/x.js'), blob('client/package-lock.json'), blob('server/y.js')], { subpath: 'client' }, 100);
  assert.strictEqual(sub.files.map(f => f.path).join(), 'src/x.js');
});

test('loadCodeFiles: download failures and the file limit are reported as skippedFiles', async () => {
  const loaded = await loadCodeFiles({}, [blob('src/a.js'), blob('src/broken.js'), blob('src/c.js'), blob('src/d.js')], 3);
  assert.strictEqual(loaded.codeFiles.map(f => f.path).join(), 'src/a.js,src/c.js');
  assert.deepStrictEqual(loaded.skippedFiles, [{ path: 'src/broken.js', reason: 'download_failed' }, { path: 'src/d.js', reason: 'file_limit' }]);
});

let meta, included;
test('packing many large files: whole files only, skipped files listed in meta', async () => {
  const before = prompts.length;
  ({ meta } = await runReview(files, { label: 'stub truncation', skippedFiles: pre }));
  const prompt = prompts.at(before);
  const blocks = prompt.split('\n--- FILE: ').slice(1).map(b => { const [h, ...rest] = b.split('\n'); return { path: h.replace(/ ---$/, ''), numbered: rest.filter(l => /^\d+: /.test(l)) }; });
  const byPath = Object.fromEntries(files.map(f => [f.path, f.content.split('\n')]));
  assert.ok(blocks.length > 0);
  for (const b of blocks) {
    const src = byPath[b.path];
    assert.strictEqual(b.numbered.length, src.length, `${b.path} is complete`);
    assert.strictEqual(b.numbered[b.numbered.length - 1], `${src.length}: ${src[src.length - 1]}`);
  }
  assert.ok(meta.codeChars <= MAX_CODE_CHARS_PER_AGENT);
  assert.ok(prompt.includes(packFiles(files, MAX_CODE_CHARS_PER_AGENT).codebase));
  assert.ok(!prompt.includes('--- FILE: src/huge.js ---'), 'the huge file is skipped, not cut');
  assert.strictEqual(blocks[0].path, 'src/mod00.js');
  assert.ok(blocks.some(b => b.path === 'src/small2.js'), 'later small files are still included');

  included = blocks.map(b => b.path);
  const sizeSkipped = meta.skippedFiles.filter(s => s.reason === 'size_limit');
  assert.strictEqual(meta.filesIncluded, included.length);
  assert.strictEqual(meta.files, included.length);
  assert.strictEqual(meta.filesTotal, files.length + pre.length);
  assert.ok(sizeSkipped.some(s => s.path === 'src/huge.js'));
  assert.strictEqual(sizeSkipped.length, files.length - included.length);
  assert.ok(sizeSkipped.every(s => s.chars > 0));
  assert.ok(pre.every(p => meta.skippedFiles.some(s => s.path === p.path && s.reason === p.reason)));
  assert.ok(!sizeSkipped.some(s => included.includes(s.path)));
  assert.strictEqual(meta.truncated, true);
});

test('second review returns the same file meta as the first', async () => {
  const first = (await runReview(files, { label: 'stub first', skippedFiles: pre })).results;
  const sr = await runSecondReview(first, { general: 'ok', perCriterion: {} }, files, { label: 'stub second', skippedFiles: pre });
  for (const k of ['filesIncluded', 'filesTotal', 'skippedFiles', 'truncated']) assert.deepStrictEqual(sr.meta[k], meta[k], k);
});

test('nothing over the limit -> truncated false and no skipped files', async () => {
  const small = await runReview([{ path: 'a.js', content: 'const a = 1;' }], { label: 'stub small' });
  assert.strictEqual(small.meta.truncated, false);
  assert.deepStrictEqual(small.meta.skippedFiles, []);
  assert.strictEqual(small.meta.filesTotal, 1);
  assert.strictEqual(small.meta.filesIncluded, 1);
});

test('every file too large -> 400 with a clear message and no Gemini call', async () => {
  const before = prompts.length;
  await assert.rejects(runReview([{ path: 'big.js', content: lines('b', 1200) }], { label: 'stub too big' }), (err) => {
    assert.strictEqual(err.status, 400);
    assert.match(err.message, /No code file fits the review size limit of 50000/);
    return true;
  });
  assert.strictEqual(prompts.length, before);
});

test('MOCK_AI: same packing and meta, findings cite only reviewed files', async () => {
  process.env.MOCK_AI = '1';
  try {
    const mock = await runReview(files, { label: 'mock truncation', skippedFiles: pre });
    assert.strictEqual(mock.meta.geminiCalls, 0);
    assert.strictEqual(mock.meta.filesIncluded, meta.filesIncluded);
    assert.deepStrictEqual(mock.meta.skippedFiles, meta.skippedFiles);
    assert.strictEqual(mock.meta.truncated, true);
    const cited = mock.results.flatMap(r => r.findings).map(f => f.file).filter(Boolean);
    assert.ok(cited.length > 0);
    assert.ok(cited.every(f => included.includes(f)));
  } finally { delete process.env.MOCK_AI; }
});

test('skip folders match whole folder names, not parts of file names', () => {
  const tree = ['src/distance.js', 'lib/rebuild.js', 'src/node_modules_helper.js',
    'dist/a.js', 'src/build/b.js', 'node_modules/x/index.js'].map(blob);
  const { files } = planCodeFiles(tree, {}, 100);
  assert.deepStrictEqual(files.map(f => f.path).sort(),
    ['lib/rebuild.js', 'src/distance.js', 'src/node_modules_helper.js']);
});
