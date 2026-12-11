// Run with: npm test (from server/). Uses Node's built-in test runner, no extra packages.
const test = require('node:test');
const assert = require('node:assert');
const { parseGithubUrl } = require('../services/github');

test('rejects a link that is not GitHub (bug 2: YouTube link opened an empty workspace)', () => {
  assert.strictEqual(parseGithubUrl('https://www.youtube.com/watch?v=DGI4vucR71w&list=PL1'), null);
  assert.strictEqual(parseGithubUrl('https://gitlab.com/owner/repo'), null);
  assert.strictEqual(parseGithubUrl('https://github.com.evil.example/owner/repo'), null);
});

test('rejects text that is not a link, or a GitHub link without a repo', () => {
  assert.strictEqual(parseGithubUrl('not a url'), null);
  assert.strictEqual(parseGithubUrl('https://github.com/owner'), null);
});

test('accepts a GitHub repo link', () => {
  assert.deepStrictEqual(parseGithubUrl('https://github.com/liraztubul/AI-bot-for-code-review-'),
    { owner: 'liraztubul', repo: 'AI-bot-for-code-review-', branch: null, subpath: null });
  assert.deepStrictEqual(parseGithubUrl('https://www.github.com/owner/repo.git'),
    { owner: 'owner', repo: 'repo', branch: null, subpath: null });
});

test('accepts a GitHub link to a branch and folder', () => {
  assert.deepStrictEqual(parseGithubUrl('https://github.com/liraztubul/AI-bot-for-code-review-/tree/samples-test/test-samples'),
    { owner: 'liraztubul', repo: 'AI-bot-for-code-review-', branch: 'samples-test', subpath: 'test-samples' });
});
