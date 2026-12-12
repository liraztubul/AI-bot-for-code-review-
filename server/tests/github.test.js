// Run with: npm test (from server/). Uses Node's built-in test runner, no extra packages.
const test = require('node:test');
const assert = require('node:assert');
const { parseGithubUrl, getRepoContext, fetchRepoTree } = require('../services/github');

// A fake GitHub answer: the status and the rate-limit headers GitHub sends.
function fakeGithub(status, headers = {}) {
  return async () => ({ ok: status < 400, status, headers: new Headers(headers), json: async () => ({}) });
}
const RESET = Math.floor(new Date(2026, 11, 11, 17, 9).getTime() / 1000); // 11.12.2026 17:09 local time

test('rate limit: repo info error says the limit is reached and when to try again (bug 1)', async (t) => {
  t.mock.method(global, 'fetch', fakeGithub(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) }));
  await assert.rejects(getRepoContext('https://github.com/owner/repo'), (err) => {
    assert.strictEqual(err.status, 429);
    assert.match(err.message, /GitHub rate limit reached/);
    assert.match(err.message, /17:09/);
    assert.match(err.message, /GITHUB_TOKEN/);
    return true;
  });
});

test('rate limit: file tree error says the same (bug 1)', async (t) => {
  t.mock.method(global, 'fetch', fakeGithub(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) }));
  await assert.rejects(fetchRepoTree({ owner: 'o', repo: 'r', branch: 'main' }), /GitHub rate limit reached.*17:09/);
});

test('rate limit without a reset time still gives a clear message', async (t) => {
  t.mock.method(global, 'fetch', fakeGithub(429, { 'x-ratelimit-remaining': '0' }));
  await assert.rejects(fetchRepoTree({ owner: 'o', repo: 'r', branch: 'main' }), /GitHub rate limit reached\. Try again in about an hour/);
});

test('a 403 that is not the rate limit keeps the old message', async (t) => {
  t.mock.method(global, 'fetch', fakeGithub(403, { 'x-ratelimit-remaining': '42' }));
  await assert.rejects(fetchRepoTree({ owner: 'o', repo: 'r', branch: 'main' }), (err) => {
    assert.strictEqual(err.status, 403);
    assert.strictEqual(err.message, 'Failed to fetch repo tree');
    return true;
  });
});

test('other GitHub errors keep their status and message', async (t) => {
  t.mock.method(global, 'fetch', fakeGithub(404, { 'x-ratelimit-remaining': '55' }));
  await assert.rejects(getRepoContext('https://github.com/owner/missing'), (err) => {
    assert.strictEqual(err.status, 404);
    assert.strictEqual(err.message, 'Failed to fetch repo info');
    return true;
  });
});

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
