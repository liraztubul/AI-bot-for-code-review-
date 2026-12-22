// Run with: npm test (node's built-in test runner). Renders the start form to HTML with Vite's SSR
// loader (no browser, no network), like ../Workspace/reviewUi.test.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

// One spelling of the drive letter, so React is loaded once (a "c:" / "C:" mix loads it twice on Windows).
const clientRoot = fileURLToPath(new URL('../../../', import.meta.url)).replace(/^[a-z]:/, d => d.toUpperCase());
const require = createRequire(clientRoot + 'package.json');
const React = require('react');
const { renderToString } = require('react-dom/server');

const strip = (s) => s.replace(/<!-- -->/g, '').replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const noop = () => {};

let vite;
before(async () => {
  vite = await createServer({ root: clientRoot, logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
});
after(async () => { await vite?.close(); });

async function render(props) {
  const { default: View } = await vite.ssrLoadModule('/src/components/ProjectUpload/ProjectUploadView.jsx');
  return strip(renderToString(React.createElement(View, {
    mode: 'github', setMode: noop, githubUrl: '', folder: null, error: null, isLoading: false,
    handleUrlChange: noop, handleFolderChange: noop, handleSubmit: noop, ...props
  })));
}

const chosen = (fileCount, skippedFiles = []) => ({
  folderName: 'my-app',
  files: Array.from({ length: fileCount }, (_, i) => ({ path: `src/f${i}.js`, file: {} })),
  skippedFiles
});

const text = (html) => html.replace(/<[^>]*>/g, '');
const buttons = (html) => html.match(/<button[\s\S]*?<\/button>/g) || [];
const openingTag = (element) => element.slice(0, element.indexOf('>') + 1);
const switchTag = (html, label) => {
  const found = buttons(html).find(b => text(b).trim() === label);
  assert.ok(found, `a button "${label}" is rendered`);
  return openingTag(found);
};
const submitTag = (html) => {
  const found = buttons(html).map(openingTag).find(tag => tag.includes('type="submit"'));
  assert.ok(found, 'a submit button is rendered');
  return found;
};
const isDisabled = (tag) => tag.includes(' disabled=""');
const inputs = (html) => html.match(/<input[^>]*>/g) || [];
const urlInput = (html) => inputs(html).find(tag => tag.includes('type="url"'));
const fileInput = (html) => inputs(html).find(tag => tag.includes('type="file"'));

for (const [mode, on, off] of [['github', 'GitHub link', 'Local folder'], ['folder', 'Local folder', 'GitHub link']]) {
  test(`switch: in ${mode} mode "${on}" is pressed and "${off}" is not`, async () => {
    const html = await render({ mode });
    assert.ok(switchTag(html, on).includes('aria-pressed="true"'));
    assert.ok(switchTag(html, off).includes('aria-pressed="false"'));
    // Switching the source must not submit the form.
    assert.ok(switchTag(html, on).includes('type="button"'));
    assert.ok(switchTag(html, off).includes('type="button"'));
  });
}

test('github mode: shows the URL input and no folder input', async () => {
  const html = await render({ mode: 'github' });
  assert.ok(urlInput(html));
  assert.equal(fileInput(html), undefined);
});

test('folder mode: shows a folder picker and no URL input', async () => {
  const html = await render({ mode: 'folder' });
  const picker = fileInput(html);
  assert.ok(picker, 'a file input is rendered');
  assert.match(picker, /webkitdirectory/i);
  assert.equal(urlInput(html), undefined);
});

test('submit: disabled without a link, enabled with one', async () => {
  assert.ok(isDisabled(submitTag(await render({ mode: 'github' }))));
  assert.ok(!isDisabled(submitTag(await render({ mode: 'github', githubUrl: 'https://github.com/u/r' }))));
});

test('submit: disabled without a folder, even if a link was typed before', async () => {
  const html = await render({ mode: 'folder', githubUrl: 'https://github.com/u/r' });
  assert.ok(isDisabled(submitTag(html)));
});

test('submit: enabled with a chosen folder that has files, without a link', async () => {
  assert.ok(!isDisabled(submitTag(await render({ mode: 'folder', folder: chosen(2) }))));
});

test('submit: disabled while loading, in both modes', async () => {
  assert.ok(isDisabled(submitTag(await render({ mode: 'github', githubUrl: 'https://github.com/u/r', isLoading: true }))));
  assert.ok(isDisabled(submitTag(await render({ mode: 'folder', folder: chosen(2), isLoading: true }))));
});

test('chosen folder: shows its name and how many files will be sent', async () => {
  const html = await render({ mode: 'folder', folder: chosen(2) });
  assert.ok(text(html).includes('my-app'));
  assert.ok(text(html).includes('2 files will be sent'));
});

test('chosen folder: one file is written in the singular', async () => {
  const html = await render({ mode: 'folder', folder: chosen(1) });
  assert.ok(text(html).includes('1 file will be sent'));
  assert.ok(!text(html).includes('1 files'));
});

test('chosen folder: lists every skipped file with its reason', async () => {
  const skipped = [{ path: 'src/huge.js', reason: 'file_too_large' }, { path: 'src/extra.js', reason: 'file_limit' }];
  const html = await render({ mode: 'folder', folder: chosen(2, skipped) });
  for (const f of skipped) assert.ok(text(html).includes(f.path), f.path);
  assert.ok(text(html).includes('too large to upload'));
  assert.ok(!text(html).includes('file_too_large') && !text(html).includes('file_limit'), 'raw reason codes are not shown');
});

test('chosen folder: with no code files it says so and cannot be submitted', async () => {
  const html = await render({ mode: 'folder', folder: chosen(0) });
  assert.ok(text(html).includes('No code files found in this folder.'));
  assert.ok(isDisabled(submitTag(html)));
});

test('error: shown in an alert, in both modes', async () => {
  for (const mode of ['github', 'folder']) {
    const html = await render({ mode, error: 'The folder is too large to upload.' });
    assert.match(html, /<(\w+)[^>]*role="alert"[^>]*>(?:(?!<\/\1>)[\s\S])*The folder is too large to upload\./, mode);
  }
});

test('error: no alert when there is no error', async () => {
  assert.ok(!(await render({ mode: 'github' })).includes('role="alert"'));
  assert.ok(!(await render({ mode: 'folder' })).includes('role="alert"'));
});

test('chosen folder: when every code file is over a limit it does not say there is no code', async () => {
  const html = await render({ mode: 'folder', folder: chosen(0, [{ path: 'src/huge.js', reason: 'file_too_large' }]) });
  assert.ok(text(html).includes('No files can be sent: every code file is over a limit.'));
  assert.ok(!text(html).includes('No code files found'));
  assert.ok(isDisabled(submitTag(html)));
});
