// Shared setup for the server tests: offline, no keys, no real Gemini, MongoDB or GitHub.
// Require this FIRST in every test file, before any service.
const path = require('path');

// services/ai.js loads ".env" from the current folder; run from here so a real server/.env is never read.
process.chdir(__dirname);
process.env.DOTENV_CONFIG_QUIET = 'true';
delete process.env.MOCK_AI;
delete process.env.MAX_REVIEWS_PER_PROJECT_PER_DAY;
delete process.env.MAX_CODE_CHARS_PER_AGENT;
delete process.env.GEMINI_MODEL;
delete process.env.GEMINI_FALLBACK_MODEL;
process.env.GEMINI_API_KEYS = '';
process.env.GEMINI_API_KEY = 'offline-test-key';

const SERVER = path.join(__dirname, '..', '..');
const S = (p) => path.join(SERVER, p);

const { CRITERIA_NAMES } = require(S('services/rubric.js'));

/**
 * Replaces Gemini with a stub. reply({ systemInstruction, prompt }) returns the object the
 * agent should answer (sent as JSON) or a raw string. Returns the list of calls made.
 */
function stubGemini(reply) {
  const ai = require(S('services/ai.js'));
  const calls = [];
  ai.executeWithFallback = async (fn) => fn({ getGenerativeModel: ({ systemInstruction } = {}) => ({
    generateContent: async (prompt) => {
      calls.push({ systemInstruction, prompt });
      const out = await reply({ systemInstruction, prompt, n: calls.length });
      return { response: { text: () => (typeof out === 'string' ? out : JSON.stringify(out)) } };
    }
  }) });
  return calls;
}

/** An answer for all 13 criteria; overrides per criterion name. */
const allCriteria = (overrides = {}, base = {}) => ({
  criteria: CRITERIA_NAMES.map(n => ({ category: n, rating: 4, reasoning: 'ok', findings: [], agree: true, responses: [], reviewerInputUse: 'no input', ...base, ...(overrides[n] || {}) }))
});

/** Replaces the Project model with an in-memory findById. */
function stubProjectModel(projects) {
  require(S('models/Project.js'));
  require.cache[S('models/Project.js')].exports = { findById: async (id) => projects[id] || null };
}

/** Starts an Express app with the analysis routes on a free local port (loopback only). */
async function startAnalysisApp(io = null) {
  const express = require(require.resolve('express', { paths: [SERVER] }));
  const app = express();
  app.set('io', io);
  app.use(express.json());
  app.use('/api/projects', require(S('routes/analysis.js')));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/projects`;
  const post = async (p, body) => {
    const r = await fetch(`${base}${p}`, { method: 'POST', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json(), retryAfter: r.headers.get('retry-after') };
  };
  return { post, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); }) };
}

/** Silences the [review] / [cost] / [agents] progress lines; returns the [cost] lines. */
function quietLogs() {
  const cost = [];
  const log = console.log, warn = console.warn, error = console.error;
  console.log = (...a) => { const s = a.join(' '); if (s.startsWith('[cost]')) cost.push(s); };
  console.warn = () => {};
  console.error = () => {};
  cost.restore = () => { console.log = log; console.warn = warn; console.error = error; };
  return cost;
}

module.exports = { SERVER, S, CRITERIA_NAMES, stubGemini, allCriteria, stubProjectModel, startAnalysisApp, quietLogs };
