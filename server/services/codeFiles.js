/**
 * Picks and downloads the code files to review. Shared by the analysis routes
 * and scripts/try-review.js so both review exactly the same files.
 */
const { toRawUrl, githubFetch } = require('./github');

// File types worth sending to the model, and directories never worth sending.
const CODE_EXTENSIONS = ['.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.cpp', '.c', '.go', '.rb', '.php', '.html', '.css', '.json'];
const SKIP_DIRS = ['node_modules', 'dist', 'build'];

/**
 * Selects the code files to feed the model: right extension, not in a build dir,
 * within the review subpath (with the prefix stripped to repo-root-relative
 * paths), capped at `limit` to bound the prompt size.
 */
function selectCodeFiles(flatTree, ctx, limit) {
  let files = flatTree.filter(item =>
    item.type === 'blob' &&
    CODE_EXTENSIONS.some(ext => item.path.endsWith(ext)) &&
    !SKIP_DIRS.some(dir => item.path.includes(dir))
  );

  if (ctx.subpath) {
    const prefix = ctx.subpath + '/';
    files = files
      .filter(item => item.path.startsWith(prefix))
      .map(item => ({ ...item, path: item.path.substring(prefix.length) }));
  }

  return files.slice(0, limit);
}

/** Fetches the selected files concurrently; files that fail to download are skipped. */
async function fetchCodeFiles(ctx, files) {
  const fetched = await Promise.all(files.map(async (file) => {
    const fileRes = await githubFetch(toRawUrl(ctx, file.path));
    if (!fileRes.ok) return null;
    return { path: file.path, content: await fileRes.text() };
  }));
  return fetched.filter(Boolean);
}

module.exports = { CODE_EXTENSIONS, SKIP_DIRS, selectCodeFiles, fetchCodeFiles };
