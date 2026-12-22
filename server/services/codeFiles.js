/**
 * Picks and downloads the code files to review. Shared by the analysis routes
 * and scripts/try-review.js so both review exactly the same files.
 */
const { toRawUrl, githubFetch } = require('./github');

// File types worth sending to the model, and directories never worth sending.
const CODE_EXTENSIONS = ['.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.cpp', '.c', '.go', '.rb', '.php', '.html', '.css', '.json'];
const SKIP_DIRS = ['node_modules', '.git', 'dist', 'build'];

// Generated or data files that are not worth reviewing (only package.json is kept among .json files).
const LOCK_FILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'];
const baseName = (p) => p.split('/').pop();
function isExcludedFile(path) {
  const name = baseName(path).toLowerCase();
  if (LOCK_FILES.includes(name)) return true;
  if (name.endsWith('.min.js') || name.endsWith('.map')) return true;
  return name.endsWith('.json') && name !== 'package.json';
}

// Review priority: source code first, then markup/styles, then package.json; tests after
// the code they test; shallower paths first; then alphabetical (stable and predictable).
const PRIORITY_GROUPS = [
  ['.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.go', '.rb', '.php', '.c', '.cpp'],
  ['.html', '.css'],
  ['.json']
];
const groupOf = (p) => {
  const i = PRIORITY_GROUPS.findIndex(exts => exts.some(ext => p.endsWith(ext)));
  return i === -1 ? PRIORITY_GROUPS.length : i;
};
const isTestFile = (p) => /(^|\/)(__tests__|tests?|spec)\//i.test(p) || /\.(test|spec)\.[a-z]+$/i.test(p);
const depthOf = (p) => p.split('/').length;

function byPriority(a, b) {
  return groupOf(a.path) - groupOf(b.path)
    || Number(isTestFile(a.path)) - Number(isTestFile(b.path))
    || depthOf(a.path) - depthOf(b.path)
    || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/**
 * Selects the code files to feed the model: right extension, not excluded, not in a
 * build dir, within the review subpath (prefix stripped to review-root-relative paths),
 * in priority order. Returns { files, overLimit }: the first `limit` files, and the
 * paths of the files that did not make the cut.
 */
function planCodeFiles(flatTree, ctx, limit) {
  let files = flatTree.filter(item =>
    item.type === 'blob' &&
    CODE_EXTENSIONS.some(ext => item.path.endsWith(ext)) &&
    !item.path.split('/').slice(0, -1).some(dir => SKIP_DIRS.includes(dir)) &&
    !isExcludedFile(item.path)
  );

  if (ctx.subpath) {
    const prefix = ctx.subpath + '/';
    files = files
      .filter(item => item.path.startsWith(prefix))
      .map(item => ({ ...item, path: item.path.substring(prefix.length) }));
  }

  files.sort(byPriority);
  return { files: files.slice(0, limit), overLimit: files.slice(limit).map(f => f.path) };
}

/** Same selection as planCodeFiles, without the overflow list (requirements check). */
function selectCodeFiles(flatTree, ctx, limit) {
  return planCodeFiles(flatTree, ctx, limit).files;
}

/** Fetches the selected files concurrently; files that fail to download are skipped. */
async function fetchCodeFiles(ctx, files) {
  return (await fetchCodeFilesReport(ctx, files)).codeFiles;
}

// Like fetchCodeFiles, but also returns the paths that failed to download. Keeps the order.
async function fetchCodeFilesReport(ctx, files) {
  const fetched = await Promise.all(files.map(async (file) => {
    const fileRes = await githubFetch(toRawUrl(ctx, file.path));
    if (!fileRes.ok) return { path: file.path, failed: true };
    return { path: file.path, content: await fileRes.text() };
  }));
  return {
    codeFiles: fetched.filter(f => !f.failed),
    failed: fetched.filter(f => f.failed).map(f => f.path)
  };
}

/**
 * Selection + download for a review. Returns { codeFiles, skippedFiles }:
 * codeFiles in priority order, skippedFiles = [{ path, reason }] for the files that
 * were selected as code but not downloaded ("download_failed") or beyond the file
 * limit ("file_limit"). The size limit is applied later, by review.js.
 */
async function loadCodeFiles(ctx, flatTree, limit) {
  const { files, overLimit } = planCodeFiles(flatTree, ctx, limit);
  const { codeFiles, failed } = await fetchCodeFilesReport(ctx, files);
  const skippedFiles = [
    ...failed.map(path => ({ path, reason: 'download_failed' })),
    ...overLimit.map(path => ({ path, reason: 'file_limit' }))
  ];
  return { codeFiles, skippedFiles };
}

module.exports = { CODE_EXTENSIONS, SKIP_DIRS, LOCK_FILES, isExcludedFile, byPriority, planCodeFiles, selectCodeFiles, fetchCodeFiles, loadCodeFiles };
