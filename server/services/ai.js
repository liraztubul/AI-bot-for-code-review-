const { GoogleGenerativeAI } = require('@google/generative-ai');
require('dotenv').config();

/**
 * Gemini access with multi-key failover.
 *
 * Gemini's free tier rate-limits aggressively, so the server can be configured
 * with several API keys (GEMINI_API_KEYS="k1,k2,k3").
 * - 429 / quota and 403: the key is put on a one-hour cooldown and the next key is tried.
 * - 5xx (transient overload): the same key is retried with a short backoff; if it
 *   still fails it gets a short cooldown (only when there are other keys) and the
 *   next key is tried. A single key is never locked by a 5xx.
 * - Anything else (bad request, unknown model) fails fast.
 * - Optional fallback model: when Gemini stays overloaded on every key, the call is
 *   tried once more with another model (see executeWithFallback).
 */

// Accept either a comma-separated list (preferred) or a single key.
const rawKeys = process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || 'dummy_key';
const apiKeys = rawKeys.split(',').map(k => k.trim()).filter(Boolean);

// Each key tracks when it becomes usable again (0 = available now) and why it is cooling down.
const keyPool = apiKeys.map(key => ({
  key,
  exhaustedUntil: 0,
  reason: null
}));

const COOLDOWN_MS = 60 * 60 * 1000; // 1 hour, for 429 / quota / 403
const SERVER_ERROR_COOLDOWN_MS = 60 * 1000; // 60 seconds, for 5xx
const RETRY_DELAYS_MS = [2000, 5000, 10000]; // backoff before each retry of the same key on 5xx

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// HTTP status of a Gemini error: err.status, or "[503 Service Unavailable]" in the SDK message.
function errorStatus(err) {
  if (Number.isInteger(err?.status)) return err.status;
  const match = /\[(\d{3})[ \]]/.exec(err?.message || '');
  return match ? parseInt(match[1], 10) : null;
}

function classifyError(err) {
  const status = errorStatus(err);
  const message = (err?.message || '').toLowerCase();
  if (status === 429 || message.includes('429') || message.includes('quota')) return 'rate';
  if (status === 403 || message.includes('403')) return 'forbidden';
  if (status >= 500 && status < 600) return 'server';
  return 'fatal';
}

function overloadError(lastError) {
  const err = new Error(lastError
    ? `Gemini is overloaded (503) and did not recover after ${RETRY_DELAYS_MS.length} retries. Last error: ${lastError.message}`
    : 'Gemini is overloaded (503): every API key is in a short cooldown after server errors.');
  err.status = 503;
  err.overloaded = true;
  return err;
}

/**
 * Runs `actionFn(genAI)` against the first healthy key, retrying 5xx on the same
 * key and failing over on rate limits / 403 / persistent 5xx. Throws a 503 error
 * when Gemini stayed overloaded, or an "exhausted" error when every key is on a
 * rate-limit cooldown.
 *
 * With `fallbackModel`, a lasting overload is followed by `actionFn(genAI, fallbackModel)`.
 * If that fails too, the original 503 is thrown.
 *
 * @param {(genAI: GoogleGenerativeAI, model?: string) => Promise<T>} actionFn
 * @param {{ fallbackModel?: string|null }} [options]
 * @returns {Promise<T>}
 */
async function executeWithFallback(actionFn, { fallbackModel = null } = {}) {
  try {
    return await runOnKeys(actionFn);
  } catch (overload) {
    if (!fallbackModel || !overload.overloaded) throw overload;
    console.warn(`Gemini is overloaded: trying the fallback model ${fallbackModel}`);
    return runFallbackModel(actionFn, fallbackModel, overload);
  }
}

/**
 * One attempt per key with the fallback model. Keys cooling down after 5xx are used, because
 * the overload is of the main model; failures here set no cooldown, so they never block it.
 */
async function runFallbackModel(actionFn, fallbackModel, overload) {
  for (const [i, { key, exhaustedUntil, reason }] of keyPool.entries()) {
    if (exhaustedUntil > Date.now() && reason !== 'server') continue;
    try {
      return await actionFn(new GoogleGenerativeAI(key), fallbackModel);
    } catch (err) {
      console.warn(`Fallback model ${fallbackModel} failed with key ${i + 1}/${keyPool.length}: ${err.message}`);
    }
  }
  throw overload;
}

/** The main model on the key pool: retries, cooldowns and key failover. */
async function runOnKeys(actionFn) {
  let lastError = null;
  let overloaded = false; // a key failed (or is cooling down) because of 5xx

  for (let i = 0; i < keyPool.length; i++) {
    const poolItem = keyPool[i];

    // Skip keys still in cooldown from a recent rate limit / outage.
    if (poolItem.exhaustedUntil > Date.now()) {
      if (poolItem.reason === 'server') overloaded = true;
      continue;
    }

    const genAI = new GoogleGenerativeAI(poolItem.key);
    for (let attempt = 1; ; attempt++) {
      try {
        const result = await actionFn(genAI);
        poolItem.reason = null;
        return result;
      } catch (err) {
        lastError = err;
        const kind = classifyError(err);
        const status = errorStatus(err) ?? 'no status';

        if (kind === 'server' && attempt <= RETRY_DELAYS_MS.length) {
          const wait = RETRY_DELAYS_MS[attempt - 1];
          console.warn(`Gemini key ${i + 1}/${keyPool.length}: attempt ${attempt} failed with ${status}, retrying in ${wait / 1000}s`);
          await sleep(wait);
          continue;
        }

        console.warn(`API Key ${i} failed. Reason: ${err.message}`);
        if (kind === 'forbidden') {
          console.warn(`403 Details:`, JSON.stringify(err, Object.getOwnPropertyNames(err), 2));
        }

        if (kind === 'server') {
          overloaded = true;
          // Short cooldown only when another key can take over; a single key stays usable.
          if (keyPool.length > 1) {
            poolItem.exhaustedUntil = Date.now() + SERVER_ERROR_COOLDOWN_MS;
            poolItem.reason = 'server';
          }
        } else if (kind === 'rate' || kind === 'forbidden') {
          // Recoverable by switching keys: cool this one down and try the next.
          poolItem.exhaustedUntil = Date.now() + COOLDOWN_MS;
          poolItem.reason = kind;
        } else {
          // Anything else (bad request, malformed prompt) won't be fixed by
          // another key — fail fast.
          throw err;
        }
        break;
      }
    }
  }

  if (overloaded) throw overloadError(lastError);
  throw new Error(`All available Gemini API keys are exhausted or failed. Last error: ${lastError?.message || 'None'}`);
}

module.exports = { executeWithFallback, RETRY_DELAYS_MS, SERVER_ERROR_COOLDOWN_MS, COOLDOWN_MS, keyPool };
