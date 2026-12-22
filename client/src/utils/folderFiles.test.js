// Run with: npm test (node's built-in test runner). Fake browser Files only: no disk, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setImmediate as nextTick } from 'node:timers/promises';
import {
  selectFolderFiles, readFolderFiles,
  CODE_EXTENSIONS, SKIP_DIRS, LOCK_FILES, MAX_FILE_BYTES, MAX_FILES, MAX_TOTAL_BYTES
} from './folderFiles.js';

// The server is the reference for which files are code and in which order they are taken.
const server = createRequire(import.meta.url)('../../../server/services/codeFiles.js');

const KB = 1024;
const SKIP_DIR_NAMES = ['node_modules', '.git', 'dist', 'build'];

// A browser File from a folder input. Reading it throws: selection must work on metadata only.
function fakeFile(webkitRelativePath, size = 10) {
  const read = () => { throw new Error(`content of ${webkitRelativePath} was read`); };
  return { webkitRelativePath, name: webkitRelativePath.split('/').pop(), size, text: read, arrayBuffer: read, slice: read, stream: read };
}
const folder = (paths, root = 'my-app') => paths.map(p => fakeFile(`${root}/${p}`));
const sized = (entries) => entries.map(([p, size]) => fakeFile(`my-app/${p}`, size));
const paths = (result) => result.files.map(f => f.path);
const sortedSkipped = (result) => [...result.skippedFiles].sort((a, b) => (a.path < b.path ? -1 : 1));
const numbered = (count, prefix = 'f') => Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(3, '0')}.js`);

test('constants: the same file rules as the server, and the limits', () => {
  assert.deepEqual([...CODE_EXTENSIONS].sort(), [...server.CODE_EXTENSIONS].sort());
  assert.deepEqual([...SKIP_DIRS].sort(), [...server.SKIP_DIRS].sort());
  assert.deepEqual([...LOCK_FILES].sort(), [...server.LOCK_FILES].sort());
  assert.ok([...SKIP_DIRS].includes('.git'));
  assert.equal(MAX_FILE_BYTES, 200 * KB);
  assert.equal(MAX_FILES, 300);
  assert.equal(MAX_TOTAL_BYTES, 5 * KB * KB);
});

test('select: returns the folder name, paths without it, and the original File objects', () => {
  const input = folder(['src/a.js']);
  const result = selectFolderFiles(input);
  assert.equal(result.folderName, 'my-app');
  assert.deepEqual(paths(result), ['src/a.js']);
  assert.equal(result.files[0].file, input[0]);
  assert.deepEqual(result.skippedFiles, []);
});

test('select: accepts an iterable FileList that is not an array', () => {
  const items = folder(['a.js', 'b.js']);
  const fileList = { 0: items[0], 1: items[1], length: 2, item: (i) => items[i], [Symbol.iterator]: () => items[Symbol.iterator]() };
  assert.deepEqual(paths(selectFolderFiles(fileList)), ['a.js', 'b.js']);
});

test('select: every code extension is kept', () => {
  const all = server.CODE_EXTENSIONS.filter(ext => ext !== '.json').map(ext => `file${ext}`);
  assert.deepEqual(paths(selectFolderFiles(folder(all))).sort(), [...all].sort());
});

test('select: other file types are dropped and not reported', () => {
  const result = selectFolderFiles(folder(['logo.png', 'README.md', '.env', 'Makefile', 'notes.txt', 'UPPER.JS', 'ok.js']));
  assert.deepEqual(paths(result), ['ok.js']);
  assert.deepEqual(result.skippedFiles, []);
});

test('select: skip folders are dropped at any depth and not reported', () => {
  const dropped = SKIP_DIR_NAMES.flatMap(dir => [`${dir}/x.js`, `src/deep/${dir}/sub/y.js`]);
  const result = selectFolderFiles(folder([...dropped, 'src/a.js']));
  assert.deepEqual(paths(result), ['src/a.js']);
  assert.deepEqual(result.skippedFiles, []);
});

test('select: a skip folder name only counts as a whole folder name', () => {
  const kept = ['distance.js', 'build.js', 'dist.js', 'src/distance/a.js', 'rebuild/b.js', 'builder/c.js', 'my_node_modules/d.js', '.github/e.js'];
  assert.deepEqual(paths(selectFolderFiles(folder(kept))).sort(), [...kept].sort());
});

test('select: a chosen folder that is itself named like a skip folder still works', () => {
  for (const root of SKIP_DIR_NAMES) {
    const result = selectFolderFiles(folder(['index.js', 'src/a.js', 'dist/out.js'], root));
    assert.equal(result.folderName, root);
    assert.deepEqual(paths(result), ['index.js', 'src/a.js'], root);
  }
});

test('select: lock files, minified files, maps and other .json files are dropped; package.json is kept', () => {
  const result = selectFolderFiles(folder([
    'package-lock.json', 'web/yarn.lock', 'pnpm-lock.yaml', 'Package-Lock.json',
    'app.min.js', 'lib/APP.MIN.js', 'app.js.map', 'tsconfig.json', 'data/users.json',
    'package.json', 'web/package.json', 'admin.js'
  ]));
  assert.deepEqual(paths(result), ['admin.js', 'package.json', 'web/package.json']);
  assert.deepEqual(result.skippedFiles, []);
});

test('select: a file of exactly 200 KB is taken, one byte more is reported as too large', () => {
  const result = selectFolderFiles(sized([['exact.js', MAX_FILE_BYTES], ['over.js', MAX_FILE_BYTES + 1], ['empty.js', 0]]));
  assert.deepEqual(paths(result), ['empty.js', 'exact.js']);
  assert.deepEqual(result.skippedFiles, [{ path: 'over.js', reason: 'file_too_large' }]);
});

test('select: a large file that is not code is not reported', () => {
  const result = selectFolderFiles(sized([['video.mp4', 10 * KB * KB], ['node_modules/big.js', 10 * KB * KB], ['a.js', 1]]));
  assert.deepEqual(paths(result), ['a.js']);
  assert.deepEqual(result.skippedFiles, []);
});

// 25 files of 200 KB leave exactly 120 KB of the 5 MB.
const filling = () => numbered(25).map(p => [p, MAX_FILE_BYTES]);
const LEFT = 5 * KB * KB - 25 * 200 * KB;

test('select: a total of exactly 5 MB is taken', () => {
  const result = selectFolderFiles(sized([...filling(), ['last.js', LEFT]]));
  assert.equal(result.files.length, 26);
  assert.deepEqual(result.skippedFiles, []);
});

test('select: a file that goes one byte over the 5 MB total is reported as too large', () => {
  const result = selectFolderFiles(sized([...filling(), ['z-last.js', LEFT + 1]]));
  assert.equal(result.files.length, 25);
  assert.deepEqual(result.skippedFiles, [{ path: 'z-last.js', reason: 'file_too_large' }]);
});

test('select: smaller files after a file that did not fit are still taken', () => {
  const result = selectFolderFiles(sized([...filling(), ['g-big.js', LEFT + 1], ['h-small.js', 100], ['i-rest.js', LEFT - 100], ['j-none.js', 1]]));
  assert.deepEqual(paths(result).slice(25), ['h-small.js', 'i-rest.js']);
  assert.deepEqual(sortedSkipped(result), [{ path: 'g-big.js', reason: 'file_too_large' }, { path: 'j-none.js', reason: 'file_too_large' }]);
});

test('select: exactly 300 files are all taken', () => {
  const result = selectFolderFiles(folder(numbered(300)));
  assert.equal(result.files.length, 300);
  assert.deepEqual(result.skippedFiles, []);
});

test('select: files beyond 300 are reported with file_limit, by priority and not by input order', () => {
  const result = selectFolderFiles(folder(['style.css', 'package.json', ...numbered(300).reverse()]));
  assert.deepEqual(paths(result), numbered(300));
  assert.deepEqual(sortedSkipped(result), [{ path: 'package.json', reason: 'file_limit' }, { path: 'style.css', reason: 'file_limit' }]);
});

test('select: too large and dropped files do not use up the 300 places', () => {
  const result = selectFolderFiles([
    ...sized([['a-huge.js', MAX_FILE_BYTES + 1]]),
    ...folder(['a-lib.min.js', 'node_modules/x.js', 'logo.png', ...numbered(300)])
  ]);
  assert.equal(result.files.length, 300);
  assert.deepEqual(result.skippedFiles, [{ path: 'a-huge.js', reason: 'file_too_large' }]);
});

test('select: files are in the same priority order as the server (byPriority)', () => {
  const mixed = [
    'package.json', 'index.html', 'styles/main.css', 'z.js', 'a.test.js', 'tests/helper.js', 'spec/x.py',
    '__tests__/y.ts', 'src/deep/er/a.js', 'src/b.ts', 'B.js', 'a.js', 'main.py', 'App.java', 'web/package.json',
    'src/app.spec.jsx', 'm.c', 'm.cpp', 'g.go', 'r.rb', 'p.php', 'c.tsx'
  ];
  const expected = mixed.map(path => ({ path })).sort(server.byPriority).map(f => f.path);
  assert.deepEqual(paths(selectFolderFiles(folder(mixed))), expected);
});

test('select: empty input gives an empty folder name and empty lists', () => {
  assert.deepEqual(selectFolderFiles([]), { folderName: '', files: [], skippedFiles: [] });
});

test('select: a folder with no code keeps its name and has empty lists', () => {
  assert.deepEqual(selectFolderFiles(folder(['logo.png', 'node_modules/a.js'])), { folderName: 'my-app', files: [], skippedFiles: [] });
});

test('read: returns path and content in the given order, even when reads finish out of order', async () => {
  const pending = [];
  const entry = (path) => ({ path, file: { text: () => new Promise(resolve => pending.push(() => resolve(`content of ${path}`))) } });
  const immediate = { path: 'c.js', file: { text: async () => '' } };
  const reading = readFolderFiles([entry('a.js'), entry('b.js'), immediate]);
  // Finish the reads last-first; works for both parallel and one-by-one reading.
  for (let i = 0; i < 20; i++) {
    await nextTick();
    pending.pop()?.();
  }
  assert.deepEqual(await reading, [
    { path: 'a.js', content: 'content of a.js' },
    { path: 'b.js', content: 'content of b.js' },
    { path: 'c.js', content: '' }
  ]);
});

test('read: no files gives an empty list', async () => {
  assert.deepEqual(await readFolderFiles([]), []);
});
