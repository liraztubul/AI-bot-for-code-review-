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

const MODEL_NAME = 'gemini-2.5-flash';
const MAX_CODE_CHARS_PER_AGENT = parseInt(process.env.MAX_CODE_CHARS_PER_AGENT, 10) || 200000;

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

function buildInitialPrompt(code) {
  return `Review the codebase below against all 13 criteria.

${rubricText()}

For EVERY criterion return:
- category: the exact criterion name
- rating: integer 1-5 from the score scale
- reasoning: 1-3 sentences explaining the score
- findings: concrete issues for this criterion (empty array if none), each ${FINDING_SHAPE}

Return exactly this JSON shape, with all 13 criteria in the order listed:
{ "criteria": [ { "category": "...", "rating": 3, "reasoning": "...", "findings": [] } ] }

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

function buildArgumentPrompt(agent, code, previousFindings) {
  const { round, own, other, otherName } = previousFindings;
  const positions = CRITERIA_NAMES.map(name => ({
    category: name,
    yours: compactPosition(own.find(c => c.category === name)),
    theirs: compactPosition(other.find(c => c.category === name))
  }));

  return `This is argument round ${round}. You (${agent.name}) and another reviewer (${otherName}) reviewed the same codebase against 13 criteria. Below are your previous position and theirs for each criterion, followed by the code snippets the findings point to.

${rubricText()}

For EACH criterion:
1. Respond to EVERY one of the other reviewer's findings by its id: "accept" if it is real and fairly rated, "reject" if it is a false alarm, misread, or has the wrong severity. Give a one-sentence reason.
2. Defend or drop your own findings: keep the ones you still stand behind (keep their "id"), leave out the ones you now think are wrong.
3. Add any real issue both of you missed (no "id").
4. Give your updated rating (integer 1-5) and reasoning.
5. Set "agree" to true only if you now agree with the other reviewer's overall position on this criterion: ratings within 1 point and no finding still in dispute.

Return exactly this JSON shape, with all 13 criteria:
{ "criteria": [ { "category": "...", "rating": 3, "reasoning": "...", "agree": false,
  "responses": [ { "findingId": "...", "decision": "accept" | "reject", "reason": "..." } ],
  "findings": [ { "id": "<existing id, omit for a new finding>", "file": "...", "line": 1, "severity": "medium", "description": "..." } ] } ] }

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

/**
 * Validates the model output and returns the 13 criteria in canonical order.
 * Assigns ids to new findings ("<agentId>-r<round>-<n>") and keeps ids of the
 * agent's own surviving findings. Throws AI_BAD_JSON so the caller can retry.
 */
function normalizeOutput(parsed, agent, previousFindings) {
  const list = Array.isArray(parsed) ? parsed : parsed && parsed.criteria;
  if (!Array.isArray(list)) throw badOutput('no criteria array');

  const round = previousFindings ? previousFindings.round : 1;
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

    const seen = new Set();
    const findings = (Array.isArray(item.findings) ? item.findings : [])
      .map(normalizeFinding)
      .filter(Boolean)
      .map(f => {
        const id = f.id && ownIds.has(f.id) && !seen.has(f.id) ? f.id : `${agent.id}-r${round}-${++counter}`;
        seen.add(id);
        return { ...f, id };
      });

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
        .map(r => ({
          findingId: r.findingId,
          decision: String(r.decision).toLowerCase() === 'accept' ? 'accept' : 'reject',
          reason: typeof r.reason === 'string' ? r.reason.trim() : ''
        }));
    }
    return result;
  });
}

async function callGemini(agent, prompt) {
  return executeWithFallback(async (genAI) => {
    const model = genAI.getGenerativeModel({
      model: MODEL_NAME,
      systemInstruction: agent.systemInstruction,
      generationConfig: { temperature: agent.temperature, responseMimeType: 'application/json' }
    });
    const result = await model.generateContent(prompt);
    return result.response.text();
  });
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

function mockInitial(agent, code) {
  const files = mockFiles(code);
  const criteria = CRITERIA_NAMES.map((name, i) => {
    const base = 2 + ((i * 7) % 4);
    const rating = agent.id === 'agent1' ? base : Math.min(5, base + (i % 2));
    const count = Math.max(0, (agent.id === 'agent1' ? 4 : 3) - rating);
    return {
      category: name,
      rating,
      reasoning: `[mock ${agent.id}] ${rating >= 4 ? 'Only minor issues found' : 'Several issues found'} for ${name.toLowerCase()}.`,
      findings: Array.from({ length: count }, (_, k) => mockFinding(agent, i, k + (agent.id === 'agent1' ? 0 : 1), files))
    };
  });
  return { criteria };
}

// Deterministic convergence so the UI shows every state: most criteria agree in
// round 2 or 3, and criteria 5 and 10 ("Bugs and errors", "Ethics and transparency") never agree.
function mockArgument(agent, code, previousFindings) {
  const { round, own, other } = previousFindings;
  const files = mockFiles(code);
  const criteria = CRITERIA_NAMES.map((name, i) => {
    const mine = own.find(c => c.category === name);
    const theirs = other.find(c => c.category === name);
    const stubborn = i % 5 === 4;
    const agree = !stubborn && round >= (i % 2 === 0 ? 2 : 3);
    const rating = agree ? Math.round((mine.rating + theirs.rating) / 2) : mine.rating;

    const responses = theirs.findings.map((f, k) => {
      const reject = !agree && (agent.id === 'agent2' ? k === 0 : stubborn);
      return {
        findingId: f.id,
        decision: reject ? 'reject' : 'accept',
        reason: reject
          ? `[mock ${agent.id}] The cited line does not show this problem; it looks like a false alarm.`
          : `[mock ${agent.id}] Confirmed in the code.`
      };
    });

    const findings = mine.findings.map(f => ({ ...f }));
    if (agent.id === 'agent2' && round === 2 && i % 3 === 0) {
      findings.push({ ...mockFinding(agent, i, 4, files), description: `[mock agent2] ${name}: an issue the other reviewer missed in this file.` });
    }

    return {
      category: name,
      rating,
      reasoning: `[mock ${agent.id}] Round ${round}: ${agree ? 'I now agree with the other reviewer.' : 'I still stand by my position.'}`,
      agree,
      responses,
      findings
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
 * @returns {Promise<{agentId, criteria, meta: {geminiCalls, promptChars, mock}}>}
 */
async function runAgent(agentConfig, code, previousFindings = null) {
  const codeText = String(code || '').slice(0, MAX_CODE_CHARS_PER_AGENT);
  const prompt = previousFindings
    ? buildArgumentPrompt(agentConfig, codeText, previousFindings)
    : buildInitialPrompt(codeText);

  if (isMockAi()) {
    const parsed = previousFindings ? mockArgument(agentConfig, codeText, previousFindings) : mockInitial(agentConfig, codeText);
    return {
      agentId: agentConfig.id,
      criteria: normalizeOutput(parsed, agentConfig, previousFindings),
      meta: { geminiCalls: 0, promptChars: prompt.length, mock: true }
    };
  }

  const { data, geminiCalls } = await requestJson(agentConfig, prompt, parsed => normalizeOutput(parsed, agentConfig, previousFindings));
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
    const aiText = await callGemini(role, prompt);
    try {
      return { data: normalize(parseAiJson(aiText)), geminiCalls };
    } catch (err) {
      if (err.code !== 'AI_BAD_JSON' || attempt === 2) throw err;
      console.warn(`[agents] ${role.id} returned malformed JSON (${err.message}); retrying once.`);
    }
  }
}

module.exports = { AGENTS, MAX_CODE_CHARS_PER_AGENT, SHARED_RULES, isMockAi, runAgent, requestJson, badOutput, clampRating };
