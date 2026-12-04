import { useState } from 'react';
import { ChevronDown, ChevronRight, Check, X } from 'lucide-react';
import { AGENT_LABELS } from './workspaceConstants';
import { ScoreBadge, SeverityBadge, CodeLink } from './ReviewParts';

/** One agent's position in one round: score, agreement, reasoning, findings and responses. */
function AgentPosition({ agentId, position, isArgumentRound, findingText, onViewCode }) {
  if (!position) return null;
  return (
    <div className="border border-border rounded-md p-2 space-y-2 bg-background/40">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs font-semibold text-foreground">{AGENT_LABELS[agentId]}</span>
        <div className="flex items-center gap-2">
          {isArgumentRound && (
            <span className={`text-[10px] font-semibold ${position.agree ? 'text-emerald-400' : 'text-orange-400'}`}>
              {position.agree ? 'Agrees' : 'Disagrees'}
            </span>
          )}
          <ScoreBadge rating={position.rating} />
        </div>
      </div>
      {position.reasoning && <p className="text-xs text-muted-foreground leading-relaxed">{position.reasoning}</p>}

      {position.responses?.length > 0 && (
        <ul className="space-y-1">
          {position.responses.map(r => (
            <li key={r.findingId} className="text-[11px] leading-relaxed flex gap-1">
              {r.decision === 'accept'
                ? <Check className="w-3 h-3 mt-0.5 shrink-0 text-emerald-400" />
                : <X className="w-3 h-3 mt-0.5 shrink-0 text-orange-400" />}
              <span>
                <span className={r.decision === 'accept' ? 'text-emerald-400' : 'text-orange-400'}>
                  {r.decision === 'accept' ? 'Accepts' : 'Rejects'}
                </span>{' '}
                <span className="text-foreground">"{findingText(r.findingId)}"</span>
                {r.reason && <span className="text-muted-foreground"> — {r.reason}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {position.findings?.length > 0 && (
        <ul className="space-y-1">
          {position.findings.map(f => (
            <li key={f.id} className="text-[11px] leading-relaxed">
              <div className="flex items-center gap-1.5 flex-wrap">
                <SeverityBadge severity={f.severity} />
                <CodeLink file={f.file} line={f.line} onViewCode={onViewCode} />
              </div>
              <p className="text-foreground mt-0.5">{f.description}</p>
            </li>
          ))}
        </ul>
      )}
      {position.findings?.length === 0 && <p className="text-[11px] text-muted-foreground">No findings.</p>}
    </div>
  );
}

/**
 * Collapsible round-by-round view of the two agents' argument on one criterion.
 * Round 1 is the independent review; later rounds are the argument.
 */
export default function ArgumentRounds({ rounds = [], onViewCode }) {
  const [open, setOpen] = useState(false);
  if (!rounds.length) return null;

  // Responses refer to findings by id; show the finding's text instead.
  const descriptions = {};
  rounds.forEach(r => ['agent1', 'agent2'].forEach(a => (r[a]?.findings || []).forEach(f => { descriptions[f.id] = f.description; })));
  const findingText = (id) => {
    const text = descriptions[id] || id;
    return text.length > 90 ? `${text.slice(0, 90)}…` : text;
  };

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <button
        onClick={() => setOpen(o => !o)}
        className="text-xs font-medium text-blue-400 hover:text-blue-300 flex items-center gap-1"
      >
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        {open ? 'Hide' : 'Show'} the agents' argument ({rounds.length} {rounds.length === 1 ? 'round' : 'rounds'})
      </button>
      {open && (
        <div className="mt-2 space-y-3">
          {rounds.map(r => (
            <div key={r.round} className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Round {r.round} — {r.round === 1 ? 'independent review' : 'argument'}
              </p>
              <AgentPosition agentId="agent1" position={r.agent1} isArgumentRound={r.round > 1} findingText={findingText} onViewCode={onViewCode} />
              <AgentPosition agentId="agent2" position={r.agent2} isArgumentRound={r.round > 1} findingText={findingText} onViewCode={onViewCode} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
