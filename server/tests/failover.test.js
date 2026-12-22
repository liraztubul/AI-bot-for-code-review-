// Gemini key failover in services/ai.js with a stubbed SDK: retries, cooldowns, error mapping.
const { S } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { GoogleGenerativeAI, GoogleGenerativeAIFetchError } = require('@google/generative-ai');

// Fake timers (record every backoff wait, resolve at once), fake clock, captured warnings.
const realSetTimeout = global.setTimeout;
const realNow = Date.now;
const realWarn = console.warn;
const realGetModel = GoogleGenerativeAI.prototype.getGenerativeModel;
let waits = [], logs = [], now = 1_000_000;
test.before(() => {
  global.setTimeout = (fn, ms, ...a) => { waits.push(ms); return realSetTimeout(fn, 0, ...a); };
  Date.now = () => now;
  console.warn = (...a) => { logs.push(a.map(String).join(' ')); };
});
test.after(() => {
  global.setTimeout = realSetTimeout;
  Date.now = realNow;
  console.warn = realWarn;
  GoogleGenerativeAI.prototype.getGenerativeModel = realGetModel;
});

// Stub the SDK: each call takes the next step planned for the key it was created with (the last step repeats).
const URL = 'https://generativelanguage.googleapis.com/v1beta/models/m:generateContent';
const TEXT = { 500: 'Internal Server Error', 503: 'Service Unavailable', 429: 'Too Many Requests', 403: 'Forbidden', 400: 'Bad Request' };
let plan = {}, calls = {};
GoogleGenerativeAI.prototype.getGenerativeModel = function () {
  const key = this.apiKey;
  return {
    generateContent: async () => {
      calls[key] = (calls[key] || 0) + 1;
      const steps = plan[key];
      const step = steps[Math.min(calls[key] - 1, steps.length - 1)];
      if (step === 'ok') return { response: { text: () => `ok from ${key}` } };
      throw new GoogleGenerativeAIFetchError(`[GoogleGenerativeAI Error]: Error fetching from ${URL}: [${step} ${TEXT[step]}] stub`, step, TEXT[step]);
    }
  };
};

/** Loads a fresh services/ai.js (new key pool) with these keys. */
function freshAi(keys) {
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}services${path.sep}`)) delete require.cache[k];
  process.env.GEMINI_API_KEYS = keys.join(',');
  delete process.env.GEMINI_API_KEY;
  plan = {}; calls = {}; waits = []; logs = [];
  return require(S('services/ai.js'));
}
const call = (ai) => ai.executeWithFallback(async (genAI) => (await genAI.getGenerativeModel({ model: 'm' }).generateContent('p')).response.text());
const reset = () => { calls = {}; waits = []; logs = []; };

// handleAiError, taken verbatim from routes/analysis.js (it is not exported).
const routeSrc = fs.readFileSync(S('routes/analysis.js'), 'utf8');
const handleSrc = routeSrc.slice(routeSrc.indexOf('function handleAiError'), routeSrc.indexOf('// API Endpoint to run the two-agent review'));
const handleAiError = new Function(`${handleSrc}; return handleAiError;`)();
const httpOf = (err) => { const r = {}; handleAiError({ status(s) { r.status = s; return this; }, json(b) { r.body = b; } }, err, 'Failed to analyze project'); return r; };

const KEY_A = 'TESTKEY-AAAA', KEY_B = 'TESTKEY-BBBB';

test('defaults: backoff 2s/5s/10s, 5xx cooldown 60s, rate-limit cooldown 1h', () => {
  const ai = freshAi([KEY_A]);
  assert.deepStrictEqual(ai.RETRY_DELAYS_MS, [2000, 5000, 10000]);
  assert.strictEqual(ai.SERVER_ERROR_COOLDOWN_MS, 60000);
  assert.strictEqual(ai.COOLDOWN_MS, 3600000);
});

test('503 twice then success (one key): retried on the same key, one log line per retry', async () => {
  const ai = freshAi([KEY_A]);
  plan[KEY_A] = [503, 503, 'ok'];
  assert.strictEqual(await call(ai), `ok from ${KEY_A}`);
  assert.strictEqual(calls[KEY_A], 3);
  assert.deepStrictEqual(waits, [2000, 5000]);
  assert.deepStrictEqual(logs.filter(l => /attempt \d+ failed/.test(l)), [
    'Gemini key 1/1: attempt 1 failed with 503, retrying in 2s',
    'Gemini key 1/1: attempt 2 failed with 503, retrying in 5s'
  ]);
  assert.strictEqual(ai.keyPool[0].exhaustedUntil, 0);
});

test('503 always (one key): clear 503 after 3 retries, the key is not locked', async () => {
  const ai = freshAi([KEY_A]);
  plan[KEY_A] = [503];
  const err = await call(ai).catch(e => e);
  assert.strictEqual(calls[KEY_A], 4);
  assert.deepStrictEqual(waits, [2000, 5000, 10000]);
  assert.strictEqual(err.status, 503);
  assert.ok(err.message.includes('503'));
  const http = httpOf(err);
  assert.strictEqual(http.status, 503);
  assert.match(http.body.error, /high demand/);
  assert.strictEqual(ai.keyPool[0].exhaustedUntil, 0);
  reset(); plan[KEY_A] = ['ok'];
  assert.strictEqual(await call(ai), `ok from ${KEY_A}`, 'the next request tries again at once');
  assert.strictEqual(calls[KEY_A], 1);
});

test('500 is retried like 503', async () => {
  const ai = freshAi([KEY_A]);
  plan[KEY_A] = [500, 'ok'];
  assert.strictEqual(await call(ai), `ok from ${KEY_A}`);
  assert.strictEqual(calls[KEY_A], 2);
});

test('two keys, key A always 503: 60s cooldown for A, key B serves', async () => {
  const ai = freshAi([KEY_A, KEY_B]);
  plan[KEY_A] = [503]; plan[KEY_B] = ['ok'];
  assert.strictEqual(await call(ai), `ok from ${KEY_B}`);
  assert.strictEqual(calls[KEY_A], 4);
  assert.strictEqual(calls[KEY_B], 1);
  assert.strictEqual(ai.keyPool[0].exhaustedUntil, now + 60000);
  reset();
  await call(ai);
  assert.ok(!calls[KEY_A], 'the next request skips key A');
  now += 60001; reset(); plan[KEY_A] = ['ok'];
  assert.strictEqual(await call(ai), `ok from ${KEY_A}`, 'after 60s key A is used again');
});

test('two keys, both always 503: 503, and 503 again while both cool down', async () => {
  const ai = freshAi([KEY_A, KEY_B]);
  plan[KEY_A] = [503]; plan[KEY_B] = [503];
  let err = await call(ai).catch(e => e);
  assert.strictEqual(calls[KEY_A], 4);
  assert.strictEqual(calls[KEY_B], 4);
  assert.strictEqual(httpOf(err).status, 503);
  reset();
  err = await call(ai).catch(e => e);
  assert.ok(!calls[KEY_A] && !calls[KEY_B]);
  assert.strictEqual(httpOf(err).status, 503);
});

test('429: no retry, one-hour cooldown, next key serves', async () => {
  let ai = freshAi([KEY_A, KEY_B]);
  plan[KEY_A] = [429]; plan[KEY_B] = ['ok'];
  assert.strictEqual(await call(ai), `ok from ${KEY_B}`);
  assert.strictEqual(calls[KEY_A], 1);
  assert.strictEqual(waits.length, 0);
  assert.strictEqual(ai.keyPool[0].exhaustedUntil, now + 3600000);
  now += 60001; reset();
  await call(ai);
  assert.ok(!calls[KEY_A], 'key A still skipped after 60s');

  ai = freshAi([KEY_A]);
  plan[KEY_A] = [429];
  const err = await call(ai).catch(e => e);
  assert.strictEqual(calls[KEY_A], 1);
  assert.strictEqual(httpOf(err).status, 500);
  assert.strictEqual(ai.keyPool[0].exhaustedUntil, now + 3600000);
});

test('403: no retry, one-hour cooldown, next key serves', async () => {
  const ai = freshAi([KEY_A, KEY_B]);
  plan[KEY_A] = [403]; plan[KEY_B] = ['ok'];
  assert.strictEqual(await call(ai), `ok from ${KEY_B}`);
  assert.strictEqual(calls[KEY_A], 1);
  assert.strictEqual(waits.length, 0);
  assert.strictEqual(ai.keyPool[0].exhaustedUntil, now + 3600000);
});

test('400: fails fast (no retry, no other key, no cooldown) with Gemini\'s message', async () => {
  const ai = freshAi([KEY_A, KEY_B]);
  plan[KEY_A] = [400]; plan[KEY_B] = ['ok'];
  const err = await call(ai).catch(e => e);
  assert.strictEqual(calls[KEY_A], 1);
  assert.ok(!calls[KEY_B]);
  assert.strictEqual(waits.length, 0);
  assert.strictEqual(ai.keyPool[0].exhaustedUntil, 0);
  const http = httpOf(err);
  assert.strictEqual(http.status, 400);
  assert.ok(http.body.error.includes('[400 Bad Request]'));
});

test('through runAgent: a lasting 503 surfaces as 503, not as a malformed-JSON retry', async () => {
  freshAi([KEY_A]);
  plan[KEY_A] = [503];
  const { runAgent, AGENTS } = require(S('services/agents.js'));
  const err = await runAgent(AGENTS.agent1, '--- FILE: a.js ---\n1 | x').catch(e => e);
  assert.strictEqual(calls[KEY_A], 4);
  assert.strictEqual(httpOf(err).status, 503);
});

test('no key appears in any log line', async () => {
  const ai = freshAi([KEY_A, KEY_B]);
  plan[KEY_A] = [503, 403]; plan[KEY_B] = [503, 'ok'];
  await call(ai);
  assert.ok(logs.length > 0);
  assert.ok(!logs.some(l => l.includes(KEY_A) || l.includes(KEY_B)));
});

// Fallback model: the stub fails per model name ("busy" always answers `status`, "backup" answers `backup`).
async function withModels(ai, { status = 503, backup = 'ok', fallbackModel = 'backup' } = {}) {
  const used = [];
  const result = await ai.executeWithFallback(async (genAI, model = 'busy') => {
    used.push(`${genAI.apiKey}:${model}`);
    const step = model === 'busy' ? status : backup;
    if (step === 'ok') return `ok from ${model}`;
    throw new GoogleGenerativeAIFetchError(`[${step} ${TEXT[step]}] stub`, step, TEXT[step]);
  }, { fallbackModel }).catch(e => e);
  return { result, used };
}

test('fallback model: used only after the main model stayed overloaded', async () => {
  const { result, used } = await withModels(freshAi([KEY_A]));
  assert.strictEqual(result, 'ok from backup');
  assert.deepStrictEqual(used, [...Array(4).fill(`${KEY_A}:busy`), `${KEY_A}:backup`]);
  assert.ok(logs.some(l => l.includes('fallback model backup')));
});

test('fallback model: works with several keys, also while they cool down after 5xx', async () => {
  const ai = freshAi([KEY_A, KEY_B]);
  assert.strictEqual((await withModels(ai)).result, 'ok from backup');
  const next = await withModels(ai);
  assert.strictEqual(next.result, 'ok from backup');
  assert.deepStrictEqual(next.used, [`${KEY_A}:backup`]);
});

test('fallback model: not used for 429 or 400, or when none is set', async () => {
  for (const status of [429, 400]) {
    const { used } = await withModels(freshAi([KEY_A]), { status });
    assert.deepStrictEqual(used, [`${KEY_A}:busy`]);
  }
  const { result, used } = await withModels(freshAi([KEY_A]), { fallbackModel: null });
  assert.strictEqual(result.status, 503);
  assert.strictEqual(used.length, 4);
});

test('fallback model: when it fails too, the 503 is reported and no key is locked by it', async () => {
  const ai = freshAi([KEY_A]);
  const { result } = await withModels(ai, { backup: 429 });
  assert.strictEqual(httpOf(result).status, 503);
  assert.strictEqual(ai.keyPool[0].exhaustedUntil, 0);
});

test('GEMINI_FALLBACK_MODEL reaches the review agents', async () => {
  const { stubbed, restore } = (() => {
    const models = [];
    const saved = GoogleGenerativeAI.prototype.getGenerativeModel;
    GoogleGenerativeAI.prototype.getGenerativeModel = ({ model }) => {
      models.push(model);
      return { generateContent: async () => { throw new GoogleGenerativeAIFetchError('[503 Service Unavailable] stub', 503, 'x'); } };
    };
    return { stubbed: models, restore: () => { GoogleGenerativeAI.prototype.getGenerativeModel = saved; } };
  })();
  process.env.GEMINI_FALLBACK_MODEL = 'backup-model';
  try {
    freshAi([KEY_A]);
    const { runAgent, AGENTS } = require(S('services/agents.js'));
    await runAgent(AGENTS.agent1, '--- FILE: a.js ---\n1 | x').catch(e => e);
    assert.ok(stubbed.includes('gemini-3.5-flash-lite') && stubbed.includes('backup-model'));
  } finally { restore(); delete process.env.GEMINI_FALLBACK_MODEL; }
});

test('npm start runs the server', () => {
  assert.strictEqual(require(S('package.json')).scripts.start, 'node index.js');
});
