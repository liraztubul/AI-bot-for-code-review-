// Run with: npm test (node's built-in test runner).
import { test } from 'node:test';
import assert from 'node:assert/strict';
// Namespace import: a missing export fails each test on its own instead of failing the whole file.
import * as github from './github.js';

test('getProjectName: a folder project uses its folder name', () => {
  assert.equal(github.getProjectName({ source: 'folder', folderName: 'my-app' }), 'my-app');
});

test('getProjectName: a folder name is shown as it is', () => {
  assert.equal(github.getProjectName({ source: 'folder', folderName: 'site.github.io' }), 'site.github.io');
});

test('getProjectName: a GitHub project uses the repository name', () => {
  assert.equal(github.getProjectName({ source: 'github', githubUrl: 'https://github.com/user/repo.git' }), 'repo');
});

test('getProjectName: an old project without a source field uses the repository name', () => {
  assert.equal(github.getProjectName({ githubUrl: 'https://github.com/user/repo/tree/main/server' }), 'server');
});

test("getProjectName: a missing project is 'Project'", () => {
  assert.equal(github.getProjectName(null), 'Project');
  assert.equal(github.getProjectName(undefined), 'Project');
  assert.equal(github.getProjectName({}), 'Project');
});
