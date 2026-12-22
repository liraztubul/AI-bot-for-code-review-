import { ArrowRight, Loader2 } from 'lucide-react';
import { MAX_SCORE, AGENT_LABELS } from './workspaceConstants';
import { ScoreBadge, StatusBadge, SeverityBadge, CodeLink, SkippedFilesNotice, ScoreGapNote } from './ReviewParts';
import ArgumentRounds from './ArgumentRounds';

// verdict is computed by the server from the rating change (or "not_agreed").
const VERDICTS = {
  improved: { label: 'Improved', className: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/40' },
  lowered: { label: 'Lowered', className: 'text-red-400 bg-red-500/10 border-red-500/40' },
  unchanged: { label: 'Unchanged', className: 'text-slate-400 bg-slate-500/10 border-slate-500/40' },
  not_agreed: { label: 'Agents still disagree', className: 'text-orange-400 bg-orange-500/10 border-orange-500/40' },
};

/**
 * The final result: the second review, in which the same two agents reviewed the
 * code again with the reviewer's response and argued again. Shows the Supervisor's
 * summary, the reviewer's response, and per criterion the score change, verdict,
 * how the response was used, the confirmed findings and the second review's rounds.
 */
export default function SecondReview({ secondReview, reviewerResponse, isRunning, onViewCode }) {
  if (isRunning) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-sm text-muted-foreground p-4 text-center">
        <Loader2 className="w-4 h-4 animate-spin shrink-0" /> The two agents are reviewing again with your response. This can take a few minutes...
      </div>
    );
  }
  if (!secondReview) {
    return (
      <div className="h-full flex items-center justify-center text-sm text-muted-foreground p-6 text-center">
        No final review yet. Run the two-agent review, then send your response from the Review tab.
      </div>
    );
  }

  const perCriterion = reviewerResponse?.perCriterion || {};

  return (
    <div className="h-full overflow-y-auto p-3 space-y-4">
      <div className="p-3 rounded-lg border border-border bg-muted/30 space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-foreground">Final review</h3>
          <span className="text-sm font-bold text-foreground">{secondReview.overallRating} / {MAX_SCORE}</span>
        </div>
        <p className="text-sm text-foreground leading-relaxed whitespace-pre-line">{secondReview.summary}</p>
        <SkippedFilesNotice meta={secondReview.meta} />
      </div>

      {reviewerResponse && (
        <div className="p-3 rounded-lg border border-blue-500/30 bg-blue-500/5 space-y-1">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Your response</h4>
          {reviewerResponse.general && <p className="text-xs text-foreground whitespace-pre-line">{reviewerResponse.general}</p>}
          {Object.entries(perCriterion).map(([category, text]) => (
            <p key={category} className="text-xs text-foreground"><span className="font-semibold">{category}:</span> {text}</p>
          ))}
        </div>
      )}

      <div className="space-y-2">
        {secondReview.criteria.map(c => {
          const changed = c.previousRating !== null && c.previousRating !== c.rating;
          // Older stored results (before the two-agent second review) have a sentence as verdict.
          const verdict = VERDICTS[c.verdict];
          return (
            <div key={c.category} className="p-3 rounded-lg border border-border bg-card space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-foreground">{c.category}</span>
                  <StatusBadge status={c.status ?? c.firstReviewStatus} />
                  {verdict && (
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${verdict.className}`}>{verdict.label}</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-xs">
                  {changed && (
                    <>
                      <span className="text-muted-foreground line-through">{c.previousRating} / {MAX_SCORE}</span>
                      <ArrowRight className="w-3 h-3 text-muted-foreground" />
                    </>
                  )}
                  <ScoreBadge rating={c.rating} />
                </div>
              </div>
              {!verdict && c.verdict && <p className="text-xs text-foreground leading-relaxed">{c.verdict}</p>}
              {c.scores && (
                <p className="text-[11px] text-muted-foreground">
                  {AGENT_LABELS.agent1}: {c.scores.agent1} / {MAX_SCORE} · {AGENT_LABELS.agent2}: {c.scores.agent2} / {MAX_SCORE}
                  {c.status === 'not_agreed' && ' — the agents did not agree; the final score is the lower one.'}
                  <ScoreGapNote status={c.status} scores={c.scores} />
                </p>
              )}
              {c.reasoning && <p className="text-xs text-muted-foreground leading-relaxed whitespace-pre-line">{c.reasoning}</p>}
              {c.reviewerInputApplied && (
                <p className="text-xs text-blue-300 italic leading-relaxed whitespace-pre-line">Your input: {c.reviewerInputApplied}</p>
              )}
              {c.confirmedFindings?.length > 0 && (
                <ul className="space-y-1">
                  {c.confirmedFindings.map(f => (
                    <li key={f.id} className="text-xs flex flex-col gap-0.5 border-l-2 border-border pl-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <SeverityBadge severity={f.severity} />
                        <CodeLink file={f.file} line={f.line} onViewCode={onViewCode} />
                      </div>
                      <span className="text-muted-foreground whitespace-pre-line">{f.description}</span>
                    </li>
                  ))}
                </ul>
              )}
              {c.rounds?.length > 0 && <ArgumentRounds rounds={c.rounds} onViewCode={onViewCode} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
