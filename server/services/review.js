/**
 * The two-agent review with an argument loop.
 *
 * Round 1: each agent reviews the full (numbered) codebase independently.
 * Rounds 2..MAX_ROUNDS: each agent sees both positions plus only the code
 * snippets around the cited findings, accepts/rejects the other's findings and
 * says whether it agrees.
 *
 * Agreement is decided from the positions, not from the agents' agree flags (an
 * agent can leave agree=false after the other one conceded). After each round a
 * criterion is "agreed" (and frozen) when the two latest ratings differ by at
 * most 1 and nothing is still disputed: in round 1 neither agent has findings
 * (nothing to argue about); in later rounds no finding is kept by its author
 * while the other agent rejects it. The loop stops early when every criterion is
 * agreed; whatever is still open after MAX_ROUNDS is "not_agreed", with both
 * positions and scores kept; its final rating is the lower of the two scores.
 *
 * Agents run sequentially (not in parallel) to stay gentle on the Gemini quota:
 * 2 calls in round 1, 2 per argument round, so 2-6 calls per review (+1 per JSON retry).
 */
const { AGENTS, runAgent, MAX_CODE_CHARS_PER_AGENT, isMockAi, indexCode, findingKey, normalizePath, normalizeText } = require('./agents');
const { CRITERIA_NAMES, SEVERITY_LEVELS } = require('./rubric');

const MAX_ROUNDS = 3;
const SNIPPET_CONTEXT_LINES = 5;
const SNIPPET_LINES_WITHOUT_LINE = 20;
const MAX_SNIPPET_CHARS = 40000;

const numberLines = (text) => text.split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n');

// Same "--- FILE: path ---" + "N: line" format the route used, so agents can cite lines.
const fileBlock = (f) => `\n--- FILE: ${f.path} ---\n${numberLines(f.content)}\n`;
function buildCodebaseText(files) {
  return files.map(fileBlock).join('');
}

/**
 * Fits whole files into maxChars, in the given (priority) order. A file is never cut:
 * one that does not fit is skipped and the next ones are still tried.
 * Returns { included, skipped: [{ path, reason: 'size_limit', chars }], codebase }.
 */
function packFiles(files, maxChars) {
  const included = [];
  const skipped = [];
  const blocks = [];
  let total = 0;
  for (const f of files) {
    const block = fileBlock(f);
    if (total + block.length <= maxChars) {
      included.push(f);
      blocks.push(block);
      total += block.length;
    } else {
      skipped.push({ path: f.path, reason: 'size_limit', chars: block.length });
    }
  }
  return { included, skipped, codebase: blocks.join('') };
}

/**
 * Collects the lines around every finding of the still-open criteria, merges
 * overlapping ranges per file, and renders them in the numbered format.
 */
function buildSnippets(files, positions, openNames) {
  const linesByPath = new Map(files.map(f => [normalizePath(f.path), f.content.split('\n')]));
  const ranges = new Map();

  for (const criteria of positions) {
    for (const c of criteria) {
      if (!openNames.has(c.category)) continue;
      for (const f of c.findings) {
        const path = f.file && normalizePath(f.file);
        const lines = path && linesByPath.get(path);
        if (!lines) continue;
        const start = f.line ? Math.max(1, f.line - SNIPPET_CONTEXT_LINES) : 1;
        const end = Math.min(lines.length, f.line ? f.line + SNIPPET_CONTEXT_LINES : SNIPPET_LINES_WITHOUT_LINE);
        if (!ranges.has(path)) ranges.set(path, []);
        ranges.get(path).push([start, end]);
      }
    }
  }

  let out = '';
  for (const [path, list] of ranges) {
    list.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of list) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
      else merged.push([...r]);
    }
    const lines = linesByPath.get(path);
    const body = merged
      .map(([s, e]) => lines.slice(s - 1, e).map((line, i) => `${s + i}: ${line}`).join('\n'))
      .join('\n...\n');
    out += `\n--- FILE: ${path} ---\n${body}\n`;
    if (out.length >= MAX_SNIPPET_CHARS) break;
  }
  return out.slice(0, MAX_SNIPPET_CHARS) || '(No code snippets: none of the open findings cite a known file.)';
}

const pick = (criteria, name) => criteria.find(c => c.category === name);

const decisionFor = (responses, findingId) => {
  const r = (responses || []).find(x => x.findingId === findingId);
  return r ? r.decision : null;
};

const severityRank = (s) => SEVERITY_LEVELS.indexOf(s); // 0 = high

/** Findings one agent still keeps while the other agent's latest response rejects them. */
function disputedFindings(a, b) {
  const rejectedBy = (pos) => new Set((pos.responses || []).filter(r => r.decision === 'reject').map(r => r.findingId));
  const rejectedByB = rejectedBy(b);
  const rejectedByA = rejectedBy(a);
  return [...a.findings.filter(f => rejectedByB.has(f.id)), ...b.findings.filter(f => rejectedByA.has(f.id))];
}

/** Agreement rule (see header): ratings within 1 and nothing left in dispute. */
function isAgreed(a, b, round) {
  if (Math.abs(a.rating - b.rating) > 1) return false;
  if (round === 1) return a.findings.length === 0 && b.findings.length === 0;
  return disputedFindings(a, b).length === 0;
}

/**
 * Merges duplicate findings from the two agents into one. raisedBy lists every
 * agent that reported it; the merged finding takes the highest severity, keeps
 * each distinct description, and counts as accepted when both agents reported it.
 */
function mergeFindings(list) {
  const groups = new Map();
  for (const f of list) {
    const key = findingKey(f);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  return [...groups.values()].map(group => {
    const ranked = group.slice().sort((x, y) => severityRank(x.severity) - severityRank(y.severity));
    const top = ranked[0];
    const raisedBy = [...new Set(group.map(f => f.raisedBy))].sort();
    if (group.length === 1) return { ...top, raisedBy };

    // Distinct descriptions, most severe first; for equal text the most severe wording wins.
    const descriptions = [];
    const seenText = new Set();
    for (const f of ranked) {
      const key = normalizeText(f.description);
      if (!seenText.has(key)) { seenText.add(key); descriptions.push(f.description); }
    }
    const decisions = group.map(f => f.otherDecision);
    return {
      id: top.id,
      mergedIds: group.map(f => f.id),
      file: top.file,
      line: top.line,
      severity: top.severity,
      description: descriptions.join('\n'),
      raisedBy,
      otherDecision: raisedBy.length > 1 ? 'accept' : (decisions.includes('reject') ? 'reject' : decisions.find(Boolean) || null)
    };
  });
}

/**
 * Builds the client-facing item: keeps the legacy fields (category, rating,
 * reasoning, offendingFile, offendingLine) and adds severity, status, rounds,
 * plus scores (both agents) and the final merged findings.
 */
function buildResult(entry) {
  const last = entry.rounds[entry.rounds.length - 1];
  const a = last.agent1;
  const b = last.agent2;

  // otherDecision: how the other agent judged this finding in the last round (null = not judged yet).
  const all = mergeFindings([
    ...a.findings.map(f => ({ ...f, raisedBy: 'agent1', otherDecision: decisionFor(b.responses, f.id) })),
    ...b.findings.map(f => ({ ...f, raisedBy: 'agent2', otherDecision: decisionFor(a.responses, f.id) }))
  ]);
  const undisputed = all.filter(f => f.otherDecision !== 'reject');
  const findings = entry.status === 'agreed' ? undisputed : all;

  const ranked = (undisputed.length ? undisputed : all).slice().sort((x, y) => severityRank(x.severity) - severityRank(y.severity));
  const worst = ranked[0] || null;
  const worstWithFile = ranked.find(f => f.file) || null;

  return {
    category: entry.name,
    // agreed: average rounded down (4 and 5 -> 4); not_agreed: the lower score (conservative)
    rating: entry.status === 'not_agreed' ? Math.min(a.rating, b.rating) : Math.floor((a.rating + b.rating) / 2),
    reasoning: `${AGENTS.agent1.name}: ${a.reasoning}\n${AGENTS.agent2.name}: ${b.reasoning}`,
    offendingFile: worstWithFile ? worstWithFile.file : null,
    offendingLine: worstWithFile ? worstWithFile.line : null,
    severity: worst ? worst.severity : null,
    status: entry.status,
    scores: { agent1: a.rating, agent2: b.rating },
    findings,
    rounds: entry.rounds
  };
}

/**
 * Runs the full two-agent review.
 *
 * @param {Array<{path: string, content: string}>} files  Code files, paths relative to the review root.
 * @param {{label?: string, reviewContext?: object, skippedFiles?: object[]}} [opts]  label: used in the log line (e.g. the project id).
 *        reviewContext: second review only ({ firstReview, reviewerInput }), passed to every agent call.
 *        skippedFiles: files already left out before the review ([{ path, reason }], see codeFiles.loadCodeFiles).
 * @returns {Promise<{results: object[], meta: object}>}  results = 13 items in rubric order.
 */
async function runReview(files, { label = 'review', reviewContext = null, skippedFiles = [] } = {}) {
  // Whole files only, in the given priority order, up to the per-agent size limit.
  const packed = packFiles(files, MAX_CODE_CHARS_PER_AGENT);
  if (!packed.included.length) {
    const err = new Error(`No code file fits the review size limit of ${MAX_CODE_CHARS_PER_AGENT} characters (MAX_CODE_CHARS_PER_AGENT), so nothing could be reviewed.`);
    err.status = 400;
    throw err;
  }
  const codebase = packed.codebase;
  files = packed.included;
  const allSkipped = [...packed.skipped, ...skippedFiles];
  // Second review: the agents' code evidence is checked against the code they were given.
  const ctx = reviewContext ? { ...reviewContext, codeIndex: indexCode(codebase) } : null;
  const stats = { geminiCalls: 0, promptChars: 0 };
  // promptChars per Gemini call = the prompt length (a JSON retry sends it again)
  const call = async (...args) => {
    try {
      const res = await runAgent(...args);
      stats.geminiCalls += res.meta.geminiCalls;
      stats.promptChars += res.meta.mock ? res.meta.promptChars : res.meta.promptChars * res.meta.geminiCalls;
      return res.criteria;
    } catch (err) {
      // Cost of a failed review, for the route's log line
      stats.geminiCalls += err.geminiCalls || 0;
      stats.promptChars += err.promptChars || 0;
      err.costStats = { ...stats };
      throw err;
    }
  };

  let p1 = await call(AGENTS.agent1, codebase, null, ctx);
  let p2 = await call(AGENTS.agent2, codebase, null, ctx);

  const entries = CRITERIA_NAMES.map(name => {
    const a = pick(p1, name);
    const b = pick(p2, name);
    return { name, status: isAgreed(a, b, 1) ? 'agreed' : null, rounds: [{ round: 1, agent1: a, agent2: b }] };
  });

  let round = 1;
  while (round < MAX_ROUNDS && entries.some(e => !e.status)) {
    round++;
    const open = new Set(entries.filter(e => !e.status).map(e => e.name));
    const snippets = buildSnippets(files, [p1, p2], open);

    const n1 = await call(AGENTS.agent1, snippets, { round, own: p1, other: p2, otherName: AGENTS.agent2.name }, ctx);
    const n2 = await call(AGENTS.agent2, snippets, { round, own: p2, other: p1, otherName: AGENTS.agent1.name }, ctx);

    for (const e of entries) {
      if (e.status) continue; // agreed earlier: frozen
      const a = pick(n1, e.name);
      const b = pick(n2, e.name);
      e.rounds.push({ round, agent1: a, agent2: b });
      if (isAgreed(a, b, round)) e.status = 'agreed';
    }
    p1 = n1;
    p2 = n2;
  }
  entries.forEach(e => { if (!e.status) e.status = 'not_agreed'; });

  const results = entries.map(buildResult);
  const meta = {
    rounds: round,
    geminiCalls: stats.geminiCalls,
    codeChars: codebase.length,
    promptChars: stats.promptChars,
    files: files.length,
    filesIncluded: files.length,
    filesTotal: files.length + allSkipped.length,
    skippedFiles: allSkipped,
    truncated: allSkipped.length > 0,
    mock: isMockAi(),
    agreed: results.filter(r => r.status === 'agreed').length,
    notAgreed: results.filter(r => r.status === 'not_agreed').length
  };

  console.log(`[review] ${label}: ${meta.filesIncluded}/${meta.filesTotal} files${meta.truncated ? ` (${allSkipped.length} NOT reviewed)` : ''}, ${meta.codeChars} code chars per agent, ${meta.promptChars} prompt chars total, ${meta.rounds} rounds, ${meta.geminiCalls} Gemini calls${meta.mock ? ' (MOCK_AI)' : ''}, agreed ${meta.agreed}/${results.length}`);

  return { results, meta };
}

module.exports = { MAX_ROUNDS, runReview, buildCodebaseText, packFiles, buildSnippets, isAgreed, mergeFindings };
