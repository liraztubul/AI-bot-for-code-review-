import { FileCode2, Check, X } from 'lucide-react';
import { AGENT_LABELS, MAX_SCORE } from './workspaceConstants';

/** Small shared pieces of the two-agent review UI. */

const SEVERITY_CLASSES = {
  high: 'text-red-400 bg-red-500/10 border-red-500/40',
  medium: 'text-amber-400 bg-amber-500/10 border-amber-500/40',
  low: 'text-slate-400 bg-slate-500/10 border-slate-500/40',
};

export function SeverityBadge({ severity }) {
  if (!severity) return null;
  return (
    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase ${SEVERITY_CLASSES[severity] || SEVERITY_CLASSES.low}`}>
      {severity}
    </span>
  );
}

export function StatusBadge({ status }) {
  if (status === 'agreed') {
    return <span className="px-1.5 py-0.5 rounded border text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 border-emerald-500/40">Agreed</span>;
  }
  if (status === 'not_agreed') {
    return <span className="px-1.5 py-0.5 rounded border text-[10px] font-semibold text-orange-400 bg-orange-500/10 border-orange-500/40">Not agreed</span>;
  }
  return null;
}

export function ScoreBadge({ rating, className = '' }) {
  if (rating === null || rating === undefined) return null;
  const color = rating >= 4
    ? 'text-emerald-400 bg-emerald-900 border-emerald-500'
    : rating >= 3 ? 'text-yellow-400 bg-yellow-900 border-yellow-500' : 'text-red-400 bg-red-900 border-red-500';
  return <span className={`px-2 py-0.5 rounded text-xs font-bold border ${color} ${className}`}>{rating} / {MAX_SCORE}</span>;
}

/** "file:line" link that opens the code viewer at that line. */
export function CodeLink({ file, line, onViewCode }) {
  if (!file) return <span className="text-muted-foreground">(no file)</span>;
  return (
    <button
      onClick={(e) => { e.stopPropagation(); onViewCode(file, line); }}
      className="inline-flex items-center gap-1 font-mono text-blue-400 hover:text-blue-300 hover:underline break-all text-left"
    >
      <FileCode2 className="w-3 h-3 shrink-0" />
      {file}{line ? `:${line}` : ''}
    </button>
  );
}

/**
 * One finding. `raisedBy` / `otherDecision` (from the server's final merge) are
 * shown when present: who reported it and whether the other agent accepted it.
 * raisedBy is an array (both agents when they reported the same issue); older
 * results stored a single agent id string.
 */
export function FindingItem({ finding, onViewCode }) {
  const raisedBy = Array.isArray(finding.raisedBy) ? finding.raisedBy : (finding.raisedBy ? [finding.raisedBy] : []);
  const byBoth = raisedBy.length > 1;
  const other = raisedBy[0] === 'agent1' ? 'agent2' : 'agent1';
  return (
    <li className="text-xs border border-border rounded-md p-2 bg-background/50 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={finding.severity} />
        <CodeLink file={finding.file} line={finding.line} onViewCode={onViewCode} />
      </div>
      <p className="text-foreground leading-relaxed whitespace-pre-line">{finding.description}</p>
      {byBoth && (
        <p className="text-[11px] text-emerald-400">Raised by both agents</p>
      )}
      {raisedBy.length === 1 && (
        <p className="text-[11px] text-muted-foreground flex items-center gap-1 flex-wrap">
          Raised by {AGENT_LABELS[raisedBy[0]]}
          {finding.otherDecision === 'accept' && <span className="inline-flex items-center gap-0.5 text-emerald-400"><Check className="w-3 h-3" />{AGENT_LABELS[other]} accepts</span>}
          {finding.otherDecision === 'reject' && <span className="inline-flex items-center gap-0.5 text-orange-400"><X className="w-3 h-3" />{AGENT_LABELS[other]} rejects</span>}
          {!finding.otherDecision && <span>· not judged by {AGENT_LABELS[other]}</span>}
        </p>
      )}
    </li>
  );
}
