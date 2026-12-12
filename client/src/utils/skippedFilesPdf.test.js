// Run with: npm test (node's built-in test runner)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skippedFilesPdfContent } from './skippedFilesPdf.js';

const textOf = (content) => JSON.stringify(content);

test('lists every skipped file with its reason when files were skipped', () => {
  const meta = {
    truncated: true,
    filesIncluded: 45,
    filesTotal: 61,
    skippedFiles: [
      { path: 'server/tests/github.test.js', reason: 'size_limit' },
      { path: 'client/package.json', reason: 'file_limit' },
      { path: 'odd/file.js', reason: 'something_new' },
    ],
  };
  const out = textOf(skippedFilesPdfContent(meta));
  assert.match(out, /3 of 61 code files were NOT reviewed/);
  assert.match(out, /server\/tests\/github\.test\.js \(did not fit the size limit\)/);
  assert.match(out, /client\/package\.json \(beyond the 100-file limit\)/);
  assert.match(out, /odd\/file\.js \(something_new\)/);
});

test('returns nothing when no file was skipped', () => {
  assert.deepEqual(skippedFilesPdfContent({ truncated: false, filesIncluded: 61, filesTotal: 61, skippedFiles: [] }), []);
});

test('returns nothing for an old saved result without the fields', () => {
  assert.deepEqual(skippedFilesPdfContent(null), []);
  assert.deepEqual(skippedFilesPdfContent(undefined), []);
  assert.deepEqual(skippedFilesPdfContent({ rounds: 3 }), []);
});

test('also reads the fields from a nested meta object', () => {
  const out = textOf(skippedFilesPdfContent({ meta: { truncated: true, filesTotal: 10, skippedFiles: [{ path: 'a.js', reason: 'download_failed' }] } }));
  assert.match(out, /1 of 10 code files were NOT reviewed/);
  assert.match(out, /a\.js \(could not be downloaded\)/);
});
