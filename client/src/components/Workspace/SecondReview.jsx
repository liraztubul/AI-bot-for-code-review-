import { ArrowRight, Loader2 } from 'lucide-react';
import { MAX_SCORE } from './workspaceConstants';
import { ScoreBadge, StatusBadge, SeverityBadge, CodeLink } from './ReviewParts';

/**
 * The final result: the second review, which took the reviewer's response into
 * account. Shows the summary, the reviewer's response, and per criterion the
 * score change, verdict, how the response was applied, and confirmed findings.
 */
export default function SecondReview({ secondReview, reviewerResponse, isRunning, onViewCode }) {
  if (isRunning) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-sm text-muted-foreground p-4">
        <Loader2 className="w-4 h-4 animate-spin" /> Running the second review...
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
          return (
            <div key={c.category} className="p-3 rounded-lg border border-border bg-card space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{c.category}</span>
                  <StatusBadge status={c.firstReviewStatus} />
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
              {c.verdict && <p className="text-xs text-foreground leading-relaxed">{c.verdict}</p>}
              {c.reviewerInputApplied && (
                <p className="text-xs text-blue-300 italic leading-relaxed">Your input: {c.reviewerInputApplied}</p>
              )}
              {c.confirmedFindings?.length > 0 && (
                <ul className="space-y-1">
                  {c.confirmedFindings.map(f => (
                    <li key={f.id} className="text-xs flex flex-col gap-0.5 border-l-2 border-border pl-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <SeverityBadge severity={f.severity} />
                        <CodeLink file={f.file} line={f.line} onViewCode={onViewCode} />
                      </div>
                      <span className="text-muted-foreground">{f.description}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
