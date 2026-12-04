/**
 * Gemini is asked to return raw JSON, but sometimes wraps it in a ```json fence.
 * Strip the fence, then parse — throwing a clean error the caller maps to a 502.
 */
function parseAiJson(aiText) {
  const cleaned = aiText.replace(/```json/g, '').replace(/```/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    const err = new Error('AI returned malformed JSON');
    err.code = 'AI_BAD_JSON';
    throw err;
  }
}

module.exports = { parseAiJson };
