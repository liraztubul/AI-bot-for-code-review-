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
