/**
 * Where a project's code comes from: a GitHub repository or an uploaded local folder.
 * The viewer and review routes go through here, so both sources behave the same.
 * A project without `source` (saved before folder upload) is a GitHub project.
 * A new code source plugs in here.
 */
const UploadedFolder = require('../models/UploadedFolder');
const { getRepoContext, fetchRepoTree, toRawUrl, githubFetch } = require('./github');
const { planCodeFiles, loadCodeFiles } = require('./codeFiles');

// Upload limits. The client applies the same ones (client/src/utils/folderFiles.js).
const MAX_FILE_BYTES = 200 * 1024;
const MAX_FILES = 300;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;

const MAX_NAME_CHARS = 255;
const MAX_PATH_CHARS = 1024;
const MAX_PATH_PARTS = 100; // folders deep; keeps the per-path work small
const MAX_SKIPPED = 50000; // keeps the stored document under MongoDB's 16 MB
const SKIP_REASONS = ['file_too_large', 'file_limit'];

const badData = { status: 400, error: 'The folder data is missing or not valid.' };
const badPath = { status: 400, error: 'The folder contains an invalid file path.' };
const tooLarge = { status: 413, error: 'The folder is too large to upload.' };
const invalidUrl = { status: 400, error: 'Invalid GitHub URL' };
const codeNotFound = { status: 404, error: 'The uploaded code was not found. Upload the folder again.' };

// Relative, "/"-separated, with no empty, "." or ".." parts (a leading "/" gives an empty part).
const isSafePath = (p) => p.length <= MAX_PATH_CHARS && !p.includes('\\') && !/^[a-z]:/i.test(p) &&
  p.split('/').length <= MAX_PATH_PARTS && p.split('/').every(part => part !== '' && part !== '.' && part !== '..');

const asBlobs = (files) => files.map(({ path, content }) => ({ path, content, type: 'blob' }));

/**
 * Checks an upload again on the server (the browser is not trusted) with the same
 * filter and limits. Returns { folderName, files, skippedFiles } or { status, error }.
 */
function validateFolderUpload(payload) {
  const folderName = typeof payload?.folderName === 'string' ? payload.folderName.trim() : '';
  const files = payload?.files;
  const skipped = payload?.skippedFiles === undefined ? [] : payload.skippedFiles;
  if (!folderName || folderName.length > MAX_NAME_CHARS ||
    !Array.isArray(files) || !files.every(f => typeof f?.path === 'string' && typeof f.content === 'string') ||
    !Array.isArray(skipped) || !skipped.every(s => typeof s?.path === 'string' && s.path.length <= MAX_PATH_CHARS && SKIP_REASONS.includes(s.reason))) {
    return badData;
  }
  if (skipped.length > MAX_SKIPPED) return tooLarge;

  if (!files.every(f => isSafePath(f.path)) || new Set(files.map(f => f.path)).size !== files.length) return badPath;

  const kept = [];
  const skippedFiles = skipped.map(({ path, reason }) => ({ path, reason }));
  let totalBytes = 0;
  // Filtered and in priority order; a file that does not fit leaves room for smaller later ones
  for (const { path, content } of planCodeFiles(asBlobs(files), {}, Infinity).files) {
    const bytes = Buffer.byteLength(content);
    if (bytes > MAX_FILE_BYTES || totalBytes + bytes > MAX_TOTAL_BYTES) {
      skippedFiles.push({ path, reason: 'file_too_large' });
    } else if (kept.length === MAX_FILES) {
      skippedFiles.push({ path, reason: 'file_limit' });
    } else {
      kept.push({ path, content });
      totalBytes += bytes;
    }
  }
  // A path cannot be both a file and a folder. Checked last: only MAX_FILES paths are left.
  const paths = new Set(kept.map(f => f.path));
  const isUnderAFile = (p) => p.split('/').some((_, i, parts) => i > 0 && paths.has(parts.slice(0, i).join('/')));
  if (kept.some(f => isUnderAFile(f.path))) return badPath;
  if (!kept.length) return { status: 400, error: 'No reviewable code files found in this folder.' };
  return { folderName, files: kept, skippedFiles };
}

const findFolder = (project) => UploadedFolder.findOne({ projectId: project._id }).lean();

/** Flat tree [{ path, type: 'blob' | 'tree', size }] relative to the review root, or { status, error }. */
async function loadFlatTree(project) {
  if (project.source === 'folder') {
    const folder = await findFolder(project);
    if (!folder) return codeNotFound;
    const entries = new Map(); // insertion order keeps parents before their children
    for (const { path, content } of [...folder.files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        if (!entries.has(dir)) entries.set(dir, { path: dir, type: 'tree' });
      }
      entries.set(path, { path, type: 'blob', size: Buffer.byteLength(content) });
    }
    return [...entries.values()];
  }

  const ctx = await getRepoContext(project.githubUrl);
  if (!ctx) return invalidUrl;
  const flatTree = await fetchRepoTree(ctx);
  if (!ctx.subpath) return flatTree;
  // A subfolder URL: keep only entries under it, with paths relative to that subfolder
  const prefix = ctx.subpath + '/';
  return flatTree
    .filter(item => item.path.startsWith(prefix))
    .map(item => ({ ...item, path: item.path.substring(prefix.length) }));
}

/** One file for the viewer: { content, contentType } or { status, error }. */
async function loadFile(project, filePath) {
  const fetchFailed = 'Failed to fetch file content';
  if (project.source === 'folder') {
    const folder = await findFolder(project);
    if (!folder) return codeNotFound;
    const file = folder.files.find(f => f.path === filePath);
    if (!file) return { status: 404, error: fetchFailed };
    return { content: file.content, contentType: 'text/plain' };
  }

  const ctx = await getRepoContext(project.githubUrl);
  if (!ctx) return invalidUrl;
  const fileRes = await githubFetch(toRawUrl(ctx, filePath));
  if (!fileRes.ok) return { status: fileRes.status, error: fetchFailed };

  const contentType = fileRes.headers.get('content-type') || 'text/plain';
  // Images and binary files are proxied as they are; everything else is returned as raw text
  if (contentType.startsWith('image/') || contentType === 'application/octet-stream') {
    return { content: Buffer.from(await fileRes.arrayBuffer()), contentType };
  }
  return { content: await fileRes.text(), contentType: 'text/plain' };
}

/**
 * The code files to review (same selection for the first and the second review).
 * Returns { codeFiles, skippedFiles } or { status, error }.
 */
async function loadReviewFiles(project) {
  // At most 100 files, in priority order; review.js then fits whole files into the size limit
  if (project.source === 'folder') {
    const folder = await findFolder(project);
    if (!folder) return codeNotFound;
    const { files, overLimit } = planCodeFiles(asBlobs(folder.files), {}, 100);
    return {
      codeFiles: files.map(({ path, content }) => ({ path, content })),
      skippedFiles: [
        ...overLimit.map(path => ({ path, reason: 'file_limit' })),
        ...folder.skippedFiles.map(({ path, reason }) => ({ path, reason }))
      ]
    };
  }

  const ctx = await getRepoContext(project.githubUrl);
  if (!ctx) return invalidUrl;
  const { codeFiles, skippedFiles } = await loadCodeFiles(ctx, await fetchRepoTree(ctx), 100);
  if (!codeFiles.length) return { status: 400, error: 'No reviewable code files found in this repository.' };
  return { codeFiles, skippedFiles };
}

module.exports = { validateFolderUpload, loadFlatTree, loadFile, loadReviewFiles };
