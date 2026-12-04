import { Code as Github, ArrowRight, Loader2, Bot } from 'lucide-react';
import { motion } from 'framer-motion';

/**
 * Start form: the GitHub repository URL to review. State/handlers come from useProjectUpload.
 */
export default function ProjectUploadView({
  githubUrl, isLoading,
  handleUrlChange, handleSubmit
}) {
  return (
    <div className="flex-1 flex items-center justify-center p-4 bg-background">
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="w-full max-w-xl bg-card border border-border rounded-xl shadow-2xl p-8 relative overflow-hidden"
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

          <button
            type="submit"
            disabled={isLoading || !githubUrl}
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
