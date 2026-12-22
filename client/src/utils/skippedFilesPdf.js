/** Why a code file was not reviewed (reason codes from the server's review meta). */
export const SKIP_REASONS = {
  size_limit: 'did not fit the size limit',
  file_limit: 'beyond the 100-file limit',
  download_failed: 'could not be downloaded',
  file_too_large: 'too large to upload',
};

/**
 * pdfmake content for the "files not reviewed" warning, or [] when no file was
 * skipped or the saved result is old and has no skippedFiles. Accepts the review
 * meta itself or an object holding it under `meta`.
 */
export function skippedFilesPdfContent(source) {
  const meta = source?.skippedFiles ? source : source?.meta;
  const skipped = meta?.skippedFiles;
  if (!Array.isArray(skipped) || skipped.length === 0) return [];
  const total = meta.filesTotal ?? (meta.filesIncluded ?? 0) + skipped.length;
  return [
    {
      text: `Warning: ${skipped.length} of ${total} code files were NOT reviewed`,
      bold: true,
      color: '#b45309',
      margin: [0, 10, 0, 4],
    },
    {
      ul: skipped.map(f => `${f.path} (${SKIP_REASONS[f.reason] || f.reason})`),
      fontSize: 10,
      margin: [0, 0, 0, 10],
    },
  ];
}
