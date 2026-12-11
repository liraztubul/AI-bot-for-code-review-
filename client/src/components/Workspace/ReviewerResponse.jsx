import { useState } from 'react';
import { Send, Loader2 } from 'lucide-react';

/**
 * The human reviewer's response to the first review: a general text box, plus
 * the per-criterion notes and "false detection" marks from the rows above.
 * Submitting runs the second review.
 */
export default function ReviewerResponse({ initialGeneral = '', noteCount, isRunning, isBlocked = false, onSubmit }) {
  const [general, setGeneral] = useState(initialGeneral);
  // isBlocked: the first review is running, so the second review must wait
  const canSubmit = !isRunning && !isBlocked && (general.trim() || noteCount > 0);

  return (
    <div className="m-2 p-3 rounded-lg border border-blue-500/40 bg-blue-500/5 space-y-2">
      <h4 className="text-sm font-semibold text-foreground">Your response to the review</h4>
      <p className="text-xs text-muted-foreground">
        Correct the agents, explain context they could not know, or settle points they did not agree on.
        Your notes on individual criteria ({noteCount}) are sent too.
      </p>
      <textarea
        value={general}
        onChange={(e) => setGeneral(e.target.value)}
        placeholder="e.g. Tests were out of scope for this assignment; the hard-coded URL is a deliberate demo setting..."
        className="w-full text-sm p-2 rounded-md border border-border bg-background text-foreground placeholder-muted-foreground focus:ring-1 focus:ring-blue-500 focus:outline-none min-h-[90px] resize-y"
      />
      <button
        onClick={() => onSubmit(general)}
        disabled={!canSubmit}
        className="w-full px-3 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-500 disabled:opacity-50 flex items-center justify-center gap-2 transition-colors"
      >
        {isRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        {isRunning ? 'Running second review...' : isBlocked ? 'Wait for the review to finish' : 'Send and run second review'}
      </button>
    </div>
  );
}
