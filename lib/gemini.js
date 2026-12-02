const axios = require('axios');

const MODEL = () => process.env.GEMINI_MODEL || 'gemini-2.5-flash';

// API key travels in a header, not the URL, so it can never end up in an error message or access log.
async function generate({ system, contents, grounded = false, temperature = 0.7, maxOutputTokens = 512, timeout = 20000 }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) { const e = new Error('Gemini not configured'); e.code = 'NOT_CONFIGURED'; throw e; }
  const body = {
    contents,
    generationConfig: { temperature, maxOutputTokens },
    ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
    ...(grounded ? { tools: [{ googleSearch: {} }] } : {}),
  };
  const { data } = await axios.post(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL()}:generateContent`,
    body, { timeout, headers: { 'x-goog-api-key': key } },
  );
  const parts = data.candidates?.[0]?.content?.parts || [];
  return parts.map(p => p.text || '').join('').trim();
}

module.exports = { generate };
