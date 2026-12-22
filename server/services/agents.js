/**
 * The two review agents.
 *
 * runAgent() makes ONE Gemini request that covers all 13 criteria:
 *  - initial review (no previousFindings): reads the numbered codebase, returns ratings + findings.
 *  - argument round (previousFindings given): reads both agents' positions plus the relevant
 *    code snippets only, accepts/rejects the other agent's findings, defends or drops its own,
 *    may add missed issues, and says whether it now agrees.
 *
 * Output is strict JSON, validated and normalized here; malformed output is retried once.
 * MOCK_AI=1 returns realistic fake output without calling Gemini (for UI work and tests).
 */
const { executeWithFallback } = require('./ai');
const { parseAiJson } = require('./aiJson');
const { CRITERIA, CRITERIA_NAMES, SEVERITY_LEVELS, normalizeCriterionName, rubricText } = require('./rubric');

const MODEL_NAME = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
// Optional second model for the times Google keeps answering 5xx for the main one.
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || null;
const MAX_CODE_CHARS_PER_AGENT = parseInt(process.env.MAX_CODE_CHARS_PER_AGENT, 10) || 400000;

const isMockAi = () => process.env.MOCK_AI === '1';

const SHARED_RULES = `You only review code. Never write, rewrite or suggest replacement code; describe problems in words.
Cite file paths exactly as they appear in the "--- FILE: <path> ---" headers, and line numbers from the "N:" line prefixes.
Return ONLY valid JSON, with no markdown fences and no text outside the JSON.`;

const AGENTS = {
  agent1: {
    id: 'agent1',
    name: 'Strict Reviewer',
    temperature: 0.2,
    systemInstruction: `You are Agent 1, a strict senior code reviewer. You hold the code to professional standards, report every real problem you can point to in the code, and do not give credit for good intentions.\n${SHARED_RULES}`
  },
  agent2: {
    id: 'agent2',
    name: 'Skeptic',
    temperature: 0.6,
    systemInstruction: `You are Agent 2, a skeptical second reviewer. You distrust alarms: you hunt for false positives (issues that are not real, misread, or exaggerated in severity) and for real issues another reviewer is likely to miss. You only report an issue if you can point to the code that shows it.\n${SHARED_RULES}`
  }
};

const FINDING_SHAPE = '{ "file": "<path or null>", "line": <number or null>, "severity": "high" | "medium" | "low", "description": "<what is wrong and why>" }';

const EVIDENCE_SHAPE = '{ "file": "<path>", "line": <number>, "quote": "<exact text copied from that line>", "explanation": "<what this code shows>" }';

const REVIEWER_AUTHORITY_RULES = `HOW TO USE THE HUMAN REVIEWER'S INPUT:
- The reviewer is the authority on intent, requirements, scope and design decisions (for example "this is intentional", "out of scope", "this is a dummy value"). Accept such statements.
- The reviewer is NOT an authority on facts about code that is not shown (for example "input is sanitized elsewhere"). Never drop or reject a technical finding only because the reviewer says so.
- To drop one of your findings or to reject the other reviewer's finding, you MUST cite evidence in the reviewed code as "codeEvidence": ${EVIDENCE_SHAPE}. For a statement about intent or scope, cite the line the statement is about. A drop or rejection without valid code evidence (an existing file and line, and a quote that matches that line) is ignored and the finding stays.
- If a reviewer's claim cannot be verified in the reviewed code, keep the finding and write in your reasoning: "the reviewer states <claim>; this cannot be verified in the reviewed code". You may lower its severity, but not remove it.
For every criterion also return "reviewerInputUse": one short sentence on how the reviewer's input affected your position, or "no input" if their input did not concern this criterion.`;

/**
 * Second-review context block. reviewContext = { firstReview, reviewerInput }:
 * the first review's final result per criterion and the human reviewer's input.
 */
function secondReviewBlock(reviewContext, { includeFirstReview }) {
  const parts = ['THIS IS A SECOND REVIEW. You and another reviewer already reviewed this codebase and argued about it; then a human reviewer responded.'];
  if (includeFirstReview) {
    parts.push(`FIRST REVIEW, FINAL RESULT PER CRITERION ("scores" are each reviewer's last score; "raisedBy" says who reported a finding):\n${JSON.stringify(reviewContext.firstReview)}`);
  }
  parts.push(`HUMAN REVIEWER'S RESPONSE:\nGeneral: ${reviewContext.reviewerInput.general || '(none)'}\nPer criterion: ${JSON.stringify(reviewContext.reviewerInput.perCriterion)}`);
  parts.push(REVIEWER_AUTHORITY_RULES);
  return parts.join('\n\n');
}

function buildInitialPrompt(code, reviewContext) {
  const intro = reviewContext
    ? `${secondReviewBlock(reviewContext, { includeFirstReview: true })}\n\nReview the codebase below again against all 13 criteria. Report again every first-review finding you raised and still stand behind, with its id as "firstReviewId" (you may change its severity). Every first-review finding you raised and do not report again must be listed in "dropped" with code evidence, otherwise it is kept.`
    : 'Review the codebase below against all 13 criteria.';
  const extraFields = reviewContext ? ', "dropped": [], "reviewerInputUse": "no input"' : '';
  return `${intro}

${rubricText()}

For EVERY criterion return:
- category: the exact criterion name
- rating: integer 1-5 from the score scale
- reasoning: 1-3 sentences explaining the score
- findings: concrete issues for this criterion (empty array if none), each ${FINDING_SHAPE}${reviewContext ? ', plus "firstReviewId" for a first-review finding you report again' : ''}${reviewContext ? `\n- dropped: first-review findings you raised and no longer report, each { "findingId": "<first-review id>", "reason": "...", "codeEvidence": ${EVIDENCE_SHAPE} }\n- reviewerInputUse: see above` : ''}

Return exactly this JSON shape, with all 13 criteria in the order listed:
{ "criteria": [ { "category": "...", "rating": 3, "reasoning": "...", "findings": []${extraFields} } ] }

CODEBASE:
${code}
`;
}

// Strip findings to the fields the other agent needs, to keep argument prompts small.
function compactPosition(c) {
  if (!c) return null;
  return {
    rating: c.rating,
    reasoning: c.reasoning,
    findings: c.findings.map(f => ({ id: f.id, file: f.file, line: f.line, severity: f.severity, description: f.description }))
  };
}

function buildArgumentPrompt(agent, code, previousFindings, reviewContext) {
  const { round, own, other, otherName } = previousFindings;
  const positions = CRITERIA_NAMES.map(name => ({
    category: name,
    yours: compactPosition(own.find(c => c.category === name)),
    theirs: compactPosition(other.find(c => c.category === name))
  }));
  const context = reviewContext ? `${secondReviewBlock(reviewContext, { includeFirstReview: false })}\n\n` : '';
  const inputUse = reviewContext ? ', "dropped": [], "reviewerInputUse": "no input"' : '';
  const evidenceRule = reviewContext
    ? `\nEvery "reject" must include "codeEvidence": ${EVIDENCE_SHAPE}; a rejection without valid code evidence is ignored. Every own finding you leave out must be listed in "dropped" as { "findingId": "<its id>", "reason": "...", "codeEvidence": ${EVIDENCE_SHAPE} }; without valid code evidence it is kept.`
    : '';
  const responseEvidence = reviewContext ? `, "codeEvidence": ${EVIDENCE_SHAPE}` : '';

  return `${context}This is argument round ${round}. You (${agent.name}) and another reviewer (${otherName}) reviewed the same codebase against 13 criteria. Below are your previous position and theirs for each criterion, followed by the code snippets the findings point to.

${rubricText()}

For EACH criterion:
1. Respond to EVERY one of the other reviewer's findings by its id: "accept" if it is real and fairly rated, "reject" if it is a false alarm, misread, or has the wrong severity. Give a one-sentence reason.
2. Defend or drop your own findings: keep the ones you still stand behind (keep their "id"), leave out the ones you now think are wrong.
3. Add any real issue both of you missed (no "id").
4. Give your updated rating (integer 1-5) and reasoning.
5. Set "agree" to true only if you now agree with the other reviewer's overall position on this criterion: ratings within 1 point and no finding still in dispute.${evidenceRule}

Return exactly this JSON shape, with all 13 criteria:
{ "criteria": [ { "category": "...", "rating": 3, "reasoning": "...", "agree": false,
  "responses": [ { "findingId": "...", "decision": "accept" | "reject", "reason": "..."${responseEvidence} } ],
  "findings": [ { "id": "<existing id, omit for a new finding>", "file": "...", "line": 1, "severity": "medium", "description": "..." } ]${inputUse} } ] }

POSITIONS:
${JSON.stringify(positions)}

CODE SNIPPETS:
${code}
`;
}

function badOutput(reason) {
  const err = new Error(`AI returned malformed JSON (${reason})`);
  err.code = 'AI_BAD_JSON';
  return err;
}

function clampRating(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return null;
  return Math.min(5, Math.max(1, n));
}

function normalizeFinding(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.description !== 'string' || !raw.description.trim()) return null;
  const severity = String(raw.severity || '').toLowerCase();
  const line = parseInt(raw.line, 10);
  return {
    id: typeof raw.id === 'string' ? raw.id : null,
    file: typeof raw.file === 'string' && raw.file.trim() ? raw.file.trim() : null,
    line: Number.isFinite(line) && line > 0 ? line : null,
    severity: SEVERITY_LEVELS.includes(severity) ? severity : 'medium',
    description: raw.description.trim()
  };
}

const normalizePath = (p) => String(p).replace(/^\.?\//, '');
const normalizeText = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Same file + line, or (without a file/line) the same normalized description, is the same issue.
function findingKey(f) {
  if (f.file && f.line) return `loc:${normalizePath(f.file)}:${f.line}`;
  return `text:${f.file ? normalizePath(f.file) : ''}:${normalizeText(f.description)}`;
}

/** { [path]: lines[] } from the numbered "--- FILE: path ---" / "N: text" codebase the agents read. */
function indexCode(text) {
  const index = {};
  for (const block of String(text || '').split('\n--- FILE: ').slice(1)) {
    const [header, ...rest] = block.split('\n');
    const lines = [];
    for (const l of rest) {
      const m = /^(\d+): ?(.*)$/.exec(l);
      if (m) lines[parseInt(m[1], 10) - 1] = m[2];
    }
    index[normalizePath(header.replace(/ ---$/, ''))] = lines;
  }
  return index;
}

const squash = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Checks a codeEvidence object against the reviewed code: the file must exist, the
 * line must be inside it, and the quote must appear on that line (or up to 2 lines around it).
 * Returns { evidence, valid, problem }.
 */
function checkEvidence(raw, codeIndex) {
  if (!raw || typeof raw !== 'object') return { evidence: null, valid: false, problem: 'no code evidence' };
  const line = parseInt(raw.line, 10);
  const evidence = {
    file: typeof raw.file === 'string' ? raw.file.trim() : null,
    line: Number.isFinite(line) ? line : null,
    quote: typeof raw.quote === 'string' ? raw.quote.trim() : '',
    explanation: typeof raw.explanation === 'string' ? raw.explanation.trim() : ''
  };
  const lines = evidence.file && codeIndex[normalizePath(evidence.file)];
  if (!lines) return { evidence, valid: false, problem: 'the cited file is not in the reviewed code' };
  if (!evidence.line || evidence.line < 1 || evidence.line > lines.length) return { evidence, valid: false, problem: 'the cited line is not in the file' };
  if (squash(evidence.quote).length < 3) return { evidence, valid: false, problem: 'no quote from the cited line' };
  const window = squash(lines.slice(Math.max(0, evidence.line - 3), evidence.line + 2).filter(l => l !== undefined).join(' '));
  if (!window.includes(squash(evidence.quote))) return { evidence, valid: false, problem: 'the quote does not match the cited line' };
  return { evidence, valid: true, problem: null };
}

const findingFields = ({ id, file, line, severity, description }) => ({ id, file, line, severity, description });

/**
 * Second review only: the findings this agent is answerable for in this call.
 * Initial round: the first-review findings it raised; argument rounds: its previous findings.
 */
function previousOwnFindings(name, agent, previousFindings, reviewContext) {
  if (previousFindings) return (previousFindings.own.find(c => c.category === name)?.findings) || [];
  const first = (reviewContext.firstReview || []).find(c => c.category === name);
  return ((first && first.findings) || []).filter(f => (Array.isArray(f.raisedBy) ? f.raisedBy : [f.raisedBy]).includes(agent.id));
}

/**
 * Validates the model output and returns the 13 criteria in canonical order.
 * Assigns ids to new findings ("<agentId>-r<round>-<n>", or "<agentId>-s<round>-<n>"
 * in the second review) and keeps ids of the agent's own surviving findings.
 * Second review: a rejection without valid code evidence becomes "reject_ignored",
 * and an own finding left out without a valid "dropped" entry is put back.
 * Throws AI_BAD_JSON so the caller can retry.
 */
function normalizeOutput(parsed, agent, previousFindings, reviewContext = null, codeIndex = {}) {
  const list = Array.isArray(parsed) ? parsed : parsed && parsed.criteria;
  if (!Array.isArray(list)) throw badOutput('no criteria array');

  const round = previousFindings ? previousFindings.round : 1;
  const idTag = reviewContext ? 's' : 'r';
  let counter = 0;
  const byName = {};
  for (const item of list) {
    const name = normalizeCriterionName(item && item.category);
    if (name && !byName[name]) byName[name] = item;
  }

  const missing = CRITERIA_NAMES.filter(n => !byName[n]);
  if (missing.length) throw badOutput(`missing criteria: ${missing.join(', ')}`);

  return CRITERIA_NAMES.map(name => {
    const item = byName[name];
    const rating = clampRating(item.rating);
    if (rating === null) throw badOutput(`no rating for ${name}`);

    const ownPrev = previousFindings ? previousFindings.own.find(c => c.category === name) : null;
    const otherPrev = previousFindings ? previousFindings.other.find(c => c.category === name) : null;
    const ownIds = new Set(ownPrev ? ownPrev.findings.map(f => f.id) : []);
    const otherIds = new Set(otherPrev ? otherPrev.findings.map(f => f.id) : []);

    const answerable = reviewContext ? previousOwnFindings(name, agent, previousFindings, reviewContext) : [];
    const firstIds = new Set(previousFindings ? [] : answerable.map(f => f.id));
    const seen = new Set();
    const findings = (Array.isArray(item.findings) ? item.findings : [])
      .map(raw => {
        const f = normalizeFinding(raw);
        if (f && reviewContext && !previousFindings && firstIds.has(raw.firstReviewId)) f.firstReviewId = raw.firstReviewId;
        return f;
      })
      .filter(Boolean)
      .map(f => {
        const id = f.id && ownIds.has(f.id) && !seen.has(f.id) ? f.id : `${agent.id}-${idTag}${round}-${++counter}`;
        seen.add(id);
        const prev = previousFindings && reviewContext ? answerable.find(p => p.id === id) : null;
        const carried = prev ? { firstReviewId: prev.firstReviewId, keptWithoutEvidence: prev.keptWithoutEvidence } : {};
        Object.keys(carried).forEach(k => carried[k] === undefined && delete carried[k]);
        return { ...f, id, ...carried };
      });

    // Second review: an own finding may only disappear with valid code evidence.
    let dropped = null;
    if (reviewContext) {
      dropped = [];
      const claims = Array.isArray(item.dropped) ? item.dropped.filter(d => d && typeof d === 'object') : [];
      for (const prev of answerable) {
        const stillThere = previousFindings
          ? findings.some(f => f.id === prev.id)
          : findings.some(f => f.firstReviewId === prev.id || findingKey(f) === findingKey(prev));
        if (stillThere) continue;
        const claim = claims.find(d => d.findingId === prev.id);
        const { evidence, valid, problem } = checkEvidence(claim && claim.codeEvidence, codeIndex);
        const entry = { findingId: prev.id, ...findingFields(prev), reason: typeof claim?.reason === 'string' ? claim.reason.trim() : '', codeEvidence: evidence, accepted: valid };
        delete entry.id;
        if (!valid) {
          entry.ignoredBecause = problem;
          findings.push(previousFindings
            ? { ...prev, keptWithoutEvidence: true }
            : { ...findingFields(prev), id: `${agent.id}-${idTag}${round}-${++counter}`, firstReviewId: prev.id, keptWithoutEvidence: true });
        }
        dropped.push(entry);
      }
    }

    const result = {
      category: name,
      rating,
      reasoning: typeof item.reasoning === 'string' ? item.reasoning.trim() : '',
      findings
    };

    if (previousFindings) {
      result.agree = item.agree === true;
      result.responses = (Array.isArray(item.responses) ? item.responses : [])
        .filter(r => r && otherIds.has(r.findingId))
        .map(r => {
          const out = {
            findingId: r.findingId,
            decision: String(r.decision).toLowerCase() === 'accept' ? 'accept' : 'reject',
            reason: typeof r.reason === 'string' ? r.reason.trim() : ''
          };
          // Second review: a rejection counts only with valid code evidence.
          if (reviewContext && out.decision === 'reject') {
            const { evidence, valid, problem } = checkEvidence(r.codeEvidence, codeIndex);
            out.codeEvidence = evidence;
            if (!valid) { out.decision = 'reject_ignored'; out.ignoredBecause = problem; }
          }
          return out;
        });
    }
    if (reviewContext) {
      result.dropped = dropped;
      result.reviewerInputUse = typeof item.reviewerInputUse === 'string' && item.reviewerInputUse.trim() ? item.reviewerInputUse.trim() : 'no input';
    }
    return result;
  });
}

async function callGemini(agent, prompt) {
  return executeWithFallback(async (genAI, modelName = MODEL_NAME) => {
    const model = genAI.getGenerativeModel({
      model: modelName,
      systemInstruction: agent.systemInstruction,
      generationConfig: { temperature: agent.temperature, responseMimeType: 'application/json' }
    });
    const result = await model.generateContent(prompt);
    return result.response.text();
  }, { fallbackModel: FALLBACK_MODEL });
}

// ---- Mock mode -------------------------------------------------------------

const MOCK_TEMPLATES = [
  'the logic here does not cover the empty / missing input case',
  'this block repeats work that is already done a few lines above',
  'the intent of this code is hard to follow without a comment or clearer names',
  'the error from this call is not checked before the result is used',
  'this value comes from the request and is used without validation'
];

// Real paths and their highest cited line number, so mock findings point inside the file.
function mockFiles(code) {
  const files = [];
  for (const block of String(code).split(/\n--- FILE: /).slice(1)) {
    const [header, ...rest] = block.split('\n');
    const numbers = rest.map(l => parseInt(l, 10)).filter(Number.isFinite);
    files.push({ path: header.replace(/ ---$/, ''), maxLine: numbers.length ? Math.max(...numbers) : 1 });
  }
  return files.length ? files : [{ path: 'index.js', maxLine: 1 }];
}

function mockFinding(agent, criterionIdx, k, files) {
  const severity = SEVERITY_LEVELS[(criterionIdx + k) % 3];
  const file = files[(criterionIdx * 3 + k) % files.length];
  return {
    file: file.path,
    line: 1 + ((criterionIdx * 13 + k * 7) % file.maxLine),
    severity,
    description: `[mock ${agent.id}] ${CRITERIA[criterionIdx].name}: ${MOCK_TEMPLATES[(criterionIdx + k) % MOCK_TEMPLATES.length]}.`
  };
}

const acceptAll = (agent, theirs) => theirs.findings.map(f => ({ findingId: f.id, decision: 'accept', reason: `[mock ${agent.id}] Confirmed in the code.` }));
const rejectAll = (agent, theirs) => theirs.findings.map(f => ({ findingId: f.id, decision: 'reject', reason: `[mock ${agent.id}] The cited code does not show this problem; false alarm.` }));
const keepOwn = (mine) => mine.findings.map(f => ({ ...f }));
const at = (files, idx, line) => {
  const file = files[idx % files.length];
  return { file: file.path, line: Math.min(line, file.maxLine) };
};

// Generic behaviour: independent review, then accept everything and converge on the lower rating.
const GENERIC_SCENARIO = {
  initial(agent, files, i, name) {
    const base = 2 + ((i * 7) % 4);
    const rating = agent.id === 'agent1' ? base : Math.min(5, base + (i % 2));
    const count = Math.max(0, (agent.id === 'agent1' ? 4 : 3) - rating);
    return { rating, findings: Array.from({ length: count }, (_, k) => mockFinding(agent, i, k + (agent.id === 'agent1' ? 0 : 1), files)), note: `${rating >= 4 ? 'Only minor issues' : 'Several issues'} for ${name.toLowerCase()}.` };
  },
  argue(agent, round, mine, theirs) {
    return { rating: Math.min(mine.rating, theirs.rating), agree: true, responses: acceptAll(agent, theirs), findings: keepOwn(mine) };
  }
};

/**
 * Criteria with a fixed story, each exercising one rule of the argument loop:
 *  - Implementation: a disputed finding keeps the criterion open in round 2; resolved in round 3.
 *  - Error handling: agent1 concedes (drops its finding) but both leave agree=false -> still agreed.
 *  - Bugs and errors: both 5, no findings, agree flags false -> agreed (nothing to dispute).
 *  - Performance: 4 vs 5, no findings -> agreed, final rating rounded down to 4.
 *  - Security: finding disputed every round although both set agree=true -> not_agreed.
 *  - Ethics and transparency: real disagreement (2 vs 5) -> not_agreed, final rating 2 (the lower score).
 *  - Readability: both agents report the same file+line, and the same file-less issue -> merged.
 */
const MOCK_SCENARIOS = {
  'Implementation': {
    initial: (agent, files) => agent.id === 'agent1'
      ? { rating: 2, findings: [
          { ...at(files, 0, 4), severity: 'high', description: 'The empty-input case is not handled, so the main feature fails on valid input.' },
          { ...at(files, 1, 9), severity: 'medium', description: 'One required option is only partly implemented.' }] }
      : { rating: 3, findings: [{ ...at(files, 0, 12), severity: 'medium', description: 'A documented option is read but never applied.' }] },
    argue: (agent, round, mine, theirs) => agent.id === 'agent1'
      ? { rating: 2, agree: round >= 3, responses: acceptAll(agent, theirs), findings: keepOwn(mine) }
      : { rating: 3, agree: round >= 3, findings: keepOwn(mine),
          responses: round >= 3 ? acceptAll(agent, theirs) : theirs.findings.map((f, k) => (k === 0 ? rejectAll(agent, { findings: [f] })[0] : acceptAll(agent, { findings: [f] })[0])) }
  },
  'Error handling': {
    initial: (agent, files) => agent.id === 'agent1'
      ? { rating: 3, findings: [{ ...at(files, 0, 7), severity: 'low', description: 'The error from this call is ignored.' }] }
      : { rating: 4, findings: [] },
    argue: (agent, round, mine, theirs) => agent.id === 'agent1'
      ? { rating: 4, agree: false, responses: acceptAll(agent, theirs), findings: [] }
      : { rating: 4, agree: false, responses: rejectAll(agent, theirs), findings: keepOwn(mine) }
  },
  'Bugs and errors': {
    initial: () => ({ rating: 5, findings: [] }),
    argue: () => ({ rating: 5, agree: false, responses: [], findings: [] })
  },
  'Performance': {
    initial: (agent) => ({ rating: agent.id === 'agent1' ? 4 : 5, findings: [] }),
    argue: (agent, round, mine) => ({ rating: mine.rating, agree: true, responses: [], findings: [] })
  },
  'Security': {
    initial: (agent, files) => agent.id === 'agent1'
      ? { rating: 2, findings: [{ ...at(files, 1, 3), severity: 'high', description: 'A value from the request is used without validation.' }] }
      : { rating: 3, findings: [] },
    argue: (agent, round, mine, theirs) => agent.id === 'agent1'
      ? { rating: 2, agree: true, responses: acceptAll(agent, theirs), findings: keepOwn(mine) }
      : { rating: 3, agree: true, responses: rejectAll(agent, theirs), findings: keepOwn(mine) }
  },
  'Ethics and transparency': {
    initial: (agent, files) => agent.id === 'agent1'
      ? { rating: 2, findings: [{ ...at(files, 0, 15), severity: 'medium', description: 'Request details are logged without telling users.' }] }
      : { rating: 5, findings: [] },
    argue: (agent, round, mine, theirs) => agent.id === 'agent1'
      ? { rating: 2, agree: false, responses: acceptAll(agent, theirs), findings: keepOwn(mine) }
      : { rating: 5, agree: false, responses: rejectAll(agent, theirs), findings: keepOwn(mine) }
  },
  'Readability': {
    initial: (agent, files) => agent.id === 'agent1'
      ? { rating: 3, findings: [
          { ...at(files, 0, 6), severity: 'medium', description: 'Names like x and tmp hide what these values are for.' },
          { file: null, line: null, severity: 'low', description: 'No consistent code style is enforced (no linter config).' }] }
      : { rating: 3, findings: [
          { ...at(files, 0, 6), severity: 'high', description: 'This block is hard to follow because of its variable names.' },
          { file: null, line: null, severity: 'low', description: 'no consistent code style is enforced - no linter config' }] },
    argue: (agent, round, mine, theirs) => ({ rating: 3, agree: true, responses: acceptAll(agent, theirs), findings: keepOwn(mine) })
  }
};

function mockInitial(agent, code) {
  const files = mockFiles(code);
  const criteria = CRITERIA_NAMES.map((name, i) => {
    const scenario = MOCK_SCENARIOS[name] || GENERIC_SCENARIO;
    const { rating, findings, note } = scenario.initial(agent, files, i, name);
    return { category: name, rating, reasoning: `[mock ${agent.id}] ${note || `Rated ${rating} for ${name.toLowerCase()}.`}`, findings };
  });
  return { criteria };
}

function mockArgument(agent, code, previousFindings) {
  const { round, own, other } = previousFindings;
  const criteria = CRITERIA_NAMES.map(name => {
    const scenario = MOCK_SCENARIOS[name] || GENERIC_SCENARIO;
    const next = scenario.argue(agent, round, own.find(c => c.category === name), other.find(c => c.category === name));
    return {
      category: name,
      reasoning: `[mock ${agent.id}] Round ${round}: ${next.agree ? 'I agree with the other reviewer.' : 'I keep my position.'}`,
      ...next
    };
  });
  return { criteria };
}

// Second review (mock). Each agent starts from its own first-review score and findings.
// A per-criterion note is taken as supported by the code: the agent lowers the severity
// of its findings by one level and raises its score by 1. Low findings are dropped with
// code evidence (the line they point to); a low finding without a file has no evidence,
// so the server keeps it. A criterion that was not_agreed and got no note stays disputed
// for all 3 rounds (agent2 rejects agent1's findings, with code evidence).
const LOWER_SEVERITY = { high: 'medium', medium: 'low', low: null };

const raisedByAgent = (f, agentId) => (Array.isArray(f.raisedBy) ? f.raisedBy : [f.raisedBy]).includes(agentId);

// Evidence pointing at the first non-blank line at or after the finding's line.
function mockEvidence(codeIndex, f, explanation) {
  const lines = f.file && codeIndex[normalizePath(f.file)];
  if (!lines) return undefined;
  for (let n = f.line || 1; n <= lines.length; n++) {
    if (lines[n - 1] && lines[n - 1].trim().length >= 3) return { file: f.file, line: n, quote: lines[n - 1].trim().slice(0, 80), explanation };
  }
  return undefined;
}

function mockSecondInitial(agent, reviewContext, codeIndex) {
  const criteria = CRITERIA_NAMES.map(name => {
    const first = reviewContext.firstReview.find(c => c.category === name);
    const note = reviewContext.reviewerInput.perCriterion[name];
    const own = first.findings
      .filter(f => raisedByAgent(f, agent.id))
      .map(({ id, file, line, severity, description }) => ({ firstReviewId: id, file, line, severity, description }));
    const lowered = note ? own.map(f => ({ ...f, severity: LOWER_SEVERITY[f.severity] })) : own;
    const dropped = lowered.filter(f => !f.severity).map(f => ({
      findingId: f.firstReviewId,
      reason: `[mock ${agent.id}] The reviewer's note explains this code, and the cited line shows it.`,
      codeEvidence: mockEvidence(codeIndex, f, 'The code the reviewer\'s note is about.')
    }));
    return {
      category: name,
      rating: note ? Math.min(5, first.scores[agent.id] + 1) : first.scores[agent.id],
      reasoning: `[mock ${agent.id}] Second review: ${note ? 'adjusted after the reviewer\'s note.' : 'position unchanged.'}`,
      findings: lowered.filter(f => f.severity),
      dropped,
      reviewerInputUse: note
        ? `[mock ${agent.id}] The code supports the reviewer's note ("${note.slice(0, 60)}"), so I lowered my findings and raised the score.`
        : 'no input'
    };
  });
  return { criteria };
}

function mockSecondArgument(agent, previousFindings, reviewContext, codeIndex) {
  const { round, own, other } = previousFindings;
  const criteria = CRITERIA_NAMES.map(name => {
    const mine = own.find(c => c.category === name);
    const theirs = other.find(c => c.category === name);
    const first = reviewContext.firstReview.find(c => c.category === name);
    const holdOut = first.status === 'not_agreed' && !reviewContext.reviewerInput.perCriterion[name];
    return {
      category: name,
      rating: holdOut ? mine.rating : Math.min(mine.rating, theirs.rating),
      reasoning: `[mock ${agent.id}] Second review, round ${round}: ${holdOut ? 'I keep my position.' : 'I agree with the other reviewer.'}`,
      agree: !holdOut,
      responses: holdOut && agent.id === 'agent2'
        ? rejectAll(agent, theirs).map(r => ({ ...r, codeEvidence: mockEvidence(codeIndex, theirs.findings.find(f => f.id === r.findingId), 'This line does not show the problem.') }))
        : acceptAll(agent, theirs),
      findings: keepOwn(mine),
      reviewerInputUse: mine.reviewerInputUse
    };
  });
  return { criteria };
}

// ---- Public API ------------------------------------------------------------

/**
 * Runs one agent for one round over all 13 criteria.
 *
 * @param {object} agentConfig        AGENTS.agent1 or AGENTS.agent2
 * @param {string} code               Initial round: the numbered codebase. Argument rounds: the relevant snippets.
 * @param {object|null} previousFindings  null for the initial review, otherwise
 *        { round, own: criteria[], other: criteria[], otherName }.
 * @param {object|null} reviewContext  Second review only: { firstReview, reviewerInput }.
 *        Adds the first result and the reviewer's input to the prompt, and "reviewerInputUse" to the output.
 * @returns {Promise<{agentId, criteria, meta: {geminiCalls, promptChars, mock}}>}
 */
async function runAgent(agentConfig, code, previousFindings = null, reviewContext = null) {
  const codeText = String(code || '').slice(0, MAX_CODE_CHARS_PER_AGENT);
  const prompt = previousFindings
    ? buildArgumentPrompt(agentConfig, codeText, previousFindings, reviewContext)
    : buildInitialPrompt(codeText, reviewContext);
  // Evidence is checked against the full reviewed code (runReview passes codeIndex); fallback: the code sent now.
  const codeIndex = reviewContext ? (reviewContext.codeIndex || indexCode(codeText)) : {};
  const normalize = parsed => normalizeOutput(parsed, agentConfig, previousFindings, reviewContext, codeIndex);

  if (isMockAi()) {
    let parsed;
    if (reviewContext) {
      parsed = previousFindings ? mockSecondArgument(agentConfig, previousFindings, reviewContext, codeIndex) : mockSecondInitial(agentConfig, reviewContext, codeIndex);
    } else {
      parsed = previousFindings ? mockArgument(agentConfig, codeText, previousFindings) : mockInitial(agentConfig, codeText);
    }
    return {
      agentId: agentConfig.id,
      criteria: normalize(parsed),
      meta: { geminiCalls: 0, promptChars: prompt.length, mock: true }
    };
  }

  let reply;
  try {
    reply = await requestJson(agentConfig, prompt, normalize);
  } catch (err) {
    err.promptChars = (err.geminiCalls || 0) * prompt.length; // cost so far, for the caller's log
    throw err;
  }
  const { data, geminiCalls } = reply;
  return {
    agentId: agentConfig.id,
    criteria: data,
    meta: { geminiCalls, promptChars: prompt.length, mock: false }
  };
}

/**
 * One Gemini request with strict-JSON parsing + validation, retried once on malformed output.
 * `role` = { id, systemInstruction, temperature }; `normalize` throws AI_BAD_JSON on invalid data.
 */
async function requestJson(role, prompt, normalize) {
  let geminiCalls = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    geminiCalls++;
    let aiText;
    try {
      aiText = await callGemini(role, prompt);
    } catch (err) {
      err.geminiCalls = geminiCalls; // calls made before the failure (5xx retries inside ai.js not counted)
      throw err;
    }
    try {
      return { data: normalize(parseAiJson(aiText)), geminiCalls };
    } catch (err) {
      err.geminiCalls = geminiCalls;
      if (err.code !== 'AI_BAD_JSON' || attempt === 2) throw err;
      console.warn(`[agents] ${role.id} returned malformed JSON (${err.message}); retrying once.`);
    }
  }
}

module.exports = { AGENTS, MAX_CODE_CHARS_PER_AGENT, SHARED_RULES, isMockAi, runAgent, requestJson, badOutput, clampRating, indexCode, checkEvidence, findingKey, normalizePath, normalizeText };
