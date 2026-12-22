import React from 'react';
import { CheckCircle2, Circle, Play, Loader2, FileCode2, Save } from 'lucide-react';
import { motion } from 'framer-motion';
import confettiModule from 'canvas-confetti';
import { MAX_SCORE, AGENT_LABELS, buildPerCriterionInput } from './workspaceConstants';
import { ScoreBadge, StatusBadge, SeverityBadge, FindingItem, SkippedFilesNotice, ScoreGapNote } from './ReviewParts';
import ErrorMessage from '../ErrorMessage';
import ArgumentRounds from './ArgumentRounds';
import ReviewerResponse from './ReviewerResponse';

// canvas-confetti's default export varies by bundler interop; normalize it.
const confetti = confettiModule.default || confettiModule;

/**
 * A per-category note field. Local-edit state with explicit save (on button
 * click or blur); shows a transient "Saved" confirmation. Clicks are stopped
 * from bubbling so editing a comment doesn't toggle the parent checklist row.
 */
const ChecklistComment = ({ initialValue, onSave }) => {
  const [value, setValue] = React.useState(initialValue || '');
  const [savedValue, setSavedValue] = React.useState(initialValue || '');
  const [isSaved, setIsSaved] = React.useState(false);

  const handleSave = (e) => {
    if (e) e.stopPropagation();
    if (value === savedValue && !isSaved) return;
    onSave(value);
    setSavedValue(value);
    setIsSaved(true);
    setTimeout(() => setIsSaved(false), 2000);
  };

  return (
    <div className="px-4 pb-4">
      <div className="relative">
        <textarea
          className="w-full text-sm p-2 rounded-md border border-border bg-background text-foreground placeholder-muted-foreground focus:ring-1 focus:ring-blue-500 focus:outline-none min-h-[60px] resize-y"
          placeholder="Your note on this criterion (sent with your response)..."
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setIsSaved(false);
          }}
          onBlur={() => {
            if (value !== savedValue) {
              handleSave();
            }
          }}
          onClick={(e) => e.stopPropagation()}
        />
        {(value !== savedValue || isSaved) && (
          <button
            onClick={handleSave}
            className={`absolute bottom-2 right-2 p-1.5 rounded text-xs flex items-center gap-1 transition-colors ${
              isSaved ? 'bg-emerald-500/20 text-emerald-500' : 'bg-blue-500 hover:bg-blue-600 text-white'
            }`}
          >
            {isSaved ? <CheckCircle2 className="w-3 h-3" /> : <Save className="w-3 h-3" />}
            {isSaved ? 'Saved' : 'Save'}
          </button>
        )}
      </div>
    </div>
  );
};

/**
 * The two-agent review: the 13-criterion checklist merged with the agents' result.
 * Each row shows the final score, "Agreed"/"Not agreed", the worst severity, both
 * agents' scores, the findings, and the round-by-round argument. The reviewer can
 * tick rows off, mark a criterion as a false detection, and write a note; notes and
 * the general response below feed the second review.
 *
 * Presentational: all state/actions come from props (the useProjectReview hook).
 */
export default function Checklist({ items, onToggle, analysisResults = [], argumentLog = null, studentOverrides = {}, markAsNonIssue, saveChecklistComment, isAnalyzing, runAnalysis, reviewError, onFileSelect, projectName, reviewerResponse, isRunningSecondReview, onSubmitResponse }) {
  const completedCount = items.filter(i => i.checked).length;
  const progress = (completedCount / items.length) * 100;
  const hasTwoAgentReview = analysisResults?.length > 0 && analysisResults.every(r => r.status);
  const noteCount = Object.keys(buildPerCriterionInput(studentOverrides)).length;

  // Track the previous count so confetti fires only on the transition *to* 100%,
  // not on every render while already complete.
  const prevCompletedCountRef = React.useRef(completedCount);

  React.useEffect(() => {
    if (completedCount === items.length && items.length > 0 && prevCompletedCountRef.current < items.length) {
      try {
        confetti({
          particleCount: 150,
          spread: 70,
          origin: { y: 0.6 },
          zIndex: 2147483647,
          colors: ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6']
        });
      } catch (e) {
        console.error("Confetti failed", e);
      }
    }
    prevCompletedCountRef.current = completedCount;
  }, [completedCount, items.length]);

  // Opens the file and scrolls to the line without treating it as a selection.
  const viewCode = (file, line) => onFileSelect({ path: file }, line, false);

  const handleViewIssue = (e, result) => {
    e.stopPropagation();
    if (result.offendingFile) viewCode(result.offendingFile, result.offendingLine);
  };

  const handleDownloadPDF = async () => {
    const { generateWorkspacePDF } = await import('../../utils/pdfGenerator');
    generateWorkspacePDF(items, analysisResults, studentOverrides, projectName, argumentLog);
  };

  const getPanelColor = (checked) => {
    if (checked) return 'opacity-70 bg-muted/50 border-border';
    return 'bg-card border-border';
  };

  return (
    <div className="flex flex-col h-full bg-card overflow-hidden print:!h-auto print:!overflow-visible print:!block">
      <div className="p-4 border-b border-border bg-muted/30">
        <div className="flex items-center justify-between mb-4 gap-2">
          <h3 className="font-semibold text-foreground">Two-Agent Review</h3>
          <button
            onClick={runAnalysis}
            disabled={isAnalyzing || isRunningSecondReview}
            title={isRunningSecondReview ? 'Wait for the second review to finish.' : undefined}
            className="px-3 py-1.5 bg-blue-500 text-white text-xs font-medium rounded-md hover:bg-blue-600 disabled:opacity-50 flex items-center gap-2 transition-colors"
          >
            {isAnalyzing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
            {isAnalyzing ? 'Agents reviewing...' : (analysisResults?.length > 0 ? 'Re-run Review' : 'Run Two-Agent Review')}
          </button>
        </div>
        <ErrorMessage message={reviewError} className="mb-3" />
        {isAnalyzing && (
          <p className="text-xs text-muted-foreground mb-3">Two agents review the code and then argue (up to 3 rounds). This can take a few minutes.</p>
        )}
        {!isAnalyzing && hasTwoAgentReview && <div className="mb-3"><SkippedFilesNotice meta={argumentLog} /></div>}
        <div className="flex items-center justify-between mb-2">
           <div className="flex items-center gap-3">
             <span className="text-sm font-medium">Review Progress</span>
             <button
               onClick={handleDownloadPDF}
               className="px-2 py-1 bg-purple-500/10 text-purple-500 text-[10px] uppercase font-bold rounded hover:bg-purple-500/20 transition-colors print:hidden"
             >
               Download PDF
             </button>
           </div>
           <span className="text-sm font-normal text-muted-foreground">{completedCount} of {items.length}</span>
        </div>
        <div className="h-2 w-full bg-muted rounded-full overflow-hidden">
          <motion.div
            className="h-full bg-emerald-500"
            initial={{ width: 0 }}
            animate={{ width: `${progress}%` }}
            transition={{ duration: 0.5 }}
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 print:!overflow-visible print:!h-auto print:!block">
        {items.map((item, idx) => {
          const result = analysisResults?.find(r => r.category.toLowerCase() === item.category.toLowerCase());
          const isOverridden = studentOverrides[item.category]?.isNonIssue;

          return (
            <motion.div
              key={item.id}
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: idx * 0.05 }}
              className={`flex flex-col gap-2 p-3 my-2 rounded-lg border transition-all hover:border-muted-foreground/50 ${getPanelColor(item.checked)}`}
            >
              <div className="flex items-center justify-between gap-2 cursor-pointer" onClick={() => onToggle(item.id)}>
                <div className="flex items-center gap-3 min-w-0">
                  {item.checked ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
                  ) : (
                    <Circle className="w-5 h-5 text-muted-foreground shrink-0" />
                  )}
                  <span className={`text-sm font-medium transition-colors ${item.checked ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                    {item.category}
                  </span>
                </div>
                {result && (
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                    <StatusBadge status={result.status} />
                    <SeverityBadge severity={result.severity} />
                    {isOverridden
                      ? <span className="px-2 py-0.5 rounded text-xs font-bold border text-blue-400 bg-blue-900 border-blue-500">{MAX_SCORE} / {MAX_SCORE} (Override)</span>
                      : <ScoreBadge rating={result.rating} />}
                  </div>
                )}
              </div>

              {result && (
                <div className="mt-1 pl-8 space-y-3">
                  {result.scores && (
                    <p className="text-[11px] text-muted-foreground">
                      {AGENT_LABELS.agent1}: {result.scores.agent1} / {MAX_SCORE} · {AGENT_LABELS.agent2}: {result.scores.agent2} / {MAX_SCORE}
                      {result.status === 'not_agreed' && ' — the agents did not agree; both positions are kept and the final score is the lower one.'}
                      <ScoreGapNote status={result.status} scores={result.scores} />
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground leading-relaxed whitespace-pre-line">
                    {result.reasoning}
                  </p>

                  {result.findings ? (
                    result.findings.length > 0 ? (
                      <ul className="space-y-1.5">
                        {result.findings.map(f => <FindingItem key={f.id} finding={f} onViewCode={viewCode} />)}
                      </ul>
                    ) : (
                      <p className="text-xs text-muted-foreground">No findings for this criterion.</p>
                    )
                  ) : result.offendingFile && (
                    <button
                      onClick={(e) => handleViewIssue(e, result)}
                      className="w-full text-sm flex items-center justify-center gap-2 text-blue-50 bg-blue-600 hover:bg-blue-500 transition-all px-4 py-2.5 rounded-md font-semibold shadow-md border border-blue-500/50 active:scale-[0.98]"
                    >
                      <FileCode2 className="w-4 h-4" />
                      View Issue in Code
                    </button>
                  )}

                  <ArgumentRounds rounds={result.rounds} onViewCode={viewCode} />

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      markAsNonIssue(item.category);
                    }}
                    className={`w-full text-sm flex items-center justify-center font-medium transition-all px-4 py-2 rounded-md shadow-sm active:scale-[0.98] border ${
                      isOverridden
                        ? 'text-yellow-600 bg-yellow-500/10 hover:bg-yellow-500/20 border-yellow-500/50'
                        : 'text-foreground bg-muted/50 hover:bg-muted border-border'
                    }`}
                  >
                    {isOverridden ? 'Unmark as AI false detection' : 'Mark as AI false detection'}
                  </button>
                </div>
              )}

              <ChecklistComment
                initialValue={studentOverrides?.[item.category]?.comment || ''}
                onSave={(value) => saveChecklistComment && saveChecklistComment(item.category, value)}
              />
            </motion.div>
          );
        })}

        {hasTwoAgentReview && (
          <ReviewerResponse
            key={reviewerResponse?.submittedAt || 'new'}
            initialGeneral={reviewerResponse?.general || ''}
            noteCount={noteCount}
            isRunning={isRunningSecondReview}
            isBlocked={isAnalyzing}
            onSubmit={onSubmitResponse}
          />
        )}
      </div>
    </div>
  );
}
