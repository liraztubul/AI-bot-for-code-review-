import { Code as Github, ArrowRight, Loader2, Bot, FolderOpen } from 'lucide-react';
import { motion } from 'framer-motion';
import ErrorMessage from '../ErrorMessage';
import { SKIP_REASONS } from '../../utils/skippedFilesPdf';
import { MAX_FILES } from '../../utils/folderFiles';

const SOURCES = [
  { value: 'github', label: 'GitHub link', Icon: Github },
  { value: 'folder', label: 'Local folder', Icon: FolderOpen }
];

// SKIP_REASONS.file_limit names the review limit; at upload time the limit is MAX_FILES.
const UPLOAD_REASONS = { ...SKIP_REASONS, file_limit: `beyond the ${MAX_FILES}-file limit` };

/** What was picked: the folder, how many files will be sent, and which were left out. */
function FolderSummary({ folder }) {
  const { folderName, files, skippedFiles } = folder;
  return (
    <div className="space-y-2 text-sm" aria-live="polite">
      <p className="font-medium text-foreground break-words">{folderName}</p>
      <p className="text-muted-foreground">
        {files.length
          ? `${files.length} ${files.length === 1 ? 'file' : 'files'} will be sent`
          : skippedFiles.length
            ? 'No files can be sent: every code file is over a limit.'
            : 'No code files found in this folder.'}
      </p>
      {skippedFiles.length > 0 && (
        <div className="text-muted-foreground">
          <p>Skipped files:</p>
          <ul tabIndex={0} className="list-disc pl-5 max-h-32 overflow-y-auto break-all rounded focus:outline-none focus:ring-2 focus:ring-purple-500">
            {skippedFiles.map(f => (
              <li key={f.path}><code>{f.path}</code> ({UPLOAD_REASONS[f.reason] || f.reason})</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * Start form: a GitHub repository URL or a local folder to review. State/handlers come from useProjectUpload.
 */
export default function ProjectUploadView({
  mode, setMode, githubUrl, folder, error, isLoading,
  handleUrlChange, handleFolderChange, handleSubmit
}) {
  const hasSource = mode === 'github' ? Boolean(githubUrl) : Boolean(folder?.files.length);
  return (
    <div className="flex-1 flex p-4 bg-background overflow-y-auto">
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="m-auto w-full max-w-xl bg-card border border-border rounded-xl shadow-2xl p-8 relative overflow-hidden"
      >
        <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-blue-500 to-purple-500"></div>
        <div className="text-center mb-8">
          <div className="w-16 h-16 bg-purple-500/10 rounded-full flex items-center justify-center mx-auto mb-4">
            <Bot className="w-8 h-8 text-purple-500" />
          </div>
          <h2 className="text-3xl font-bold text-foreground">Review a Repository</h2>
          <p className="text-muted-foreground mt-2">
            Two AI agents review the author's code against 13 criteria and argue about their findings. You then respond, and the bot writes the final review. The bot only reviews code; it never changes it.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="flex gap-1 p-1 rounded-lg border border-border bg-background">
            {SOURCES.map(({ value, label, Icon }) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                onClick={() => setMode(value)}
                disabled={isLoading}
                className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-md text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 ${mode === value ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            ))}
          </div>

          {mode === 'github' ? (
              <div className="space-y-2">
                <label className="block text-sm font-medium text-foreground">GitHub Repository URL</label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    <Github className="h-5 w-5 text-muted-foreground" />
                  </div>
                  <input
                    type="url"
                    value={githubUrl}
                    onChange={handleUrlChange}
                    placeholder="https://github.com/username/repo"
                    required
                    className="block w-full pl-10 pr-3 py-3 border border-border rounded-lg bg-background text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-transparent transition-all"
                  />
                </div>
                <p className="text-xs text-muted-foreground">A link to a folder also works: https://github.com/user/repo/tree/branch/folder</p>
              </div>
          ) : (
            <div className="space-y-2">
              <label className="flex items-center justify-center gap-2 w-full py-3 border border-dashed border-border rounded-lg bg-background text-foreground cursor-pointer hover:border-purple-500 focus-within:ring-2 focus-within:ring-purple-500 transition-all">
                <FolderOpen className="h-5 w-5 text-muted-foreground" />
                {folder ? 'Choose another folder' : 'Choose a folder'}
                <input
                  type="file"
                  webkitdirectory=""
                  onChange={handleFolderChange}
                  disabled={isLoading}
                  className="sr-only"
                />
              </label>
              <p className="text-xs text-muted-foreground">Only code files are sent; folders such as node_modules are left out.</p>
              {folder && <FolderSummary folder={folder} />}
            </div>
          )}

          <ErrorMessage message={error} />

          <button
            type="submit"
            disabled={isLoading || !hasSource}
            className="w-full flex items-center justify-center gap-2 bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white py-3 rounded-lg font-semibold transition-all shadow-lg hover:shadow-xl disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:shadow-lg disabled:hover:translate-y-0 hover:-translate-y-0.5 active:translate-y-0"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                Opening Workspace...
              </>
            ) : (
              <>
                Start Review
                <ArrowRight className="w-5 h-5" />
              </>
            )}
          </button>
        </form>
      </motion.div>
    </div>
  );
}
