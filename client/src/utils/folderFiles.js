// Picks the files of a locally chosen folder that will be uploaded for review.
// The file rules must match server/services/codeFiles.js; the server applies them again.
export const CODE_EXTENSIONS = ['.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.cpp', '.c', '.go', '.rb', '.php', '.html', '.css', '.json'];
export const SKIP_DIRS = ['node_modules', '.git', 'dist', 'build'];
export const LOCK_FILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'];

export const MAX_FILE_BYTES = 200 * 1024;
export const MAX_FILES = 300;
export const MAX_TOTAL_BYTES = 5 * 1024 * 1024;

function isCodeFile(path) {
  const parts = path.split('/');
  const name = parts.pop().toLowerCase();
  return CODE_EXTENSIONS.some(ext => path.endsWith(ext))
    && !parts.some(dir => SKIP_DIRS.includes(dir))
    && !LOCK_FILES.includes(name)
    && !name.endsWith('.min.js')
    && !(name.endsWith('.json') && name !== 'package.json');
}

// Same review priority as the server: source, then markup/styles, then package.json;
// tests after the code they test; shallower paths first; then alphabetical.
const PRIORITY_GROUPS = [
  ['.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.go', '.rb', '.php', '.c', '.cpp'],
  ['.html', '.css'],
  ['.json']
];
const groupOf = (p) => PRIORITY_GROUPS.findIndex(exts => exts.some(ext => p.endsWith(ext)));
const isTestFile = (p) => /(^|\/)(__tests__|tests?|spec)\//i.test(p) || /\.(test|spec)\.[a-z]+$/i.test(p);
const depthOf = (p) => p.split('/').length;

function byPriority(a, b) {
  return groupOf(a.path) - groupOf(b.path)
    || Number(isTestFile(a.path)) - Number(isTestFile(b.path))
    || depthOf(a.path) - depthOf(b.path)
    || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/**
 * Chooses what to upload from a folder input's files, using names and sizes only.
 * Returns { folderName, files: [{ path, file }], skippedFiles: [{ path, reason }] },
 * with paths relative to the chosen folder.
 */
export function selectFolderFiles(fileList) {
  const all = Array.from(fileList);
  const folderName = all[0]?.webkitRelativePath.split('/')[0] ?? '';
  const candidates = all
    .map(file => ({ path: file.webkitRelativePath.slice(file.webkitRelativePath.indexOf('/') + 1), file }))
    .filter(f => isCodeFile(f.path))
    .sort(byPriority);

  const files = [];
  const skippedFiles = [];
  let totalBytes = 0;
  for (const candidate of candidates) {
    const { path, file: { size } } = candidate;
    if (size > MAX_FILE_BYTES) {
      skippedFiles.push({ path, reason: 'file_too_large' });
    } else if (files.length >= MAX_FILES) {
      skippedFiles.push({ path, reason: 'file_limit' });
    } else if (totalBytes + size > MAX_TOTAL_BYTES) {
      skippedFiles.push({ path, reason: 'file_too_large' });
    } else {
      files.push(candidate);
      totalBytes += size;
    }
  }
  return { folderName, files, skippedFiles };
}

/** Reads the chosen files as text, keeping their order. */
export function readFolderFiles(files) {
  return Promise.all(files.map(async ({ path, file }) => ({ path, content: await file.text() })));
}
