'use strict';
/** Optional AI through Groq's free tier (OpenAI-compatible). Without GROQ_API_KEY everything still works locally. */
const config = require('./config');

const available = () => !!config.GROQ_API_KEY;

async function chat(messages, { maxTokens = 600, temperature = 0.3, ms = 25000 } = {}) {
  if (!available()) throw new Error('no key');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.GROQ_API_KEY}` },
      body: JSON.stringify({ model: config.GROQ_MODEL, messages, max_tokens: maxTokens, temperature }),
    });
    if (!r.ok) throw new Error(`Groq answered ${r.status}`);
    const j = await r.json();
    const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!text) throw new Error('empty answer');
    return String(text).trim();
  } finally { clearTimeout(t); }
}

module.exports = { available, chat };
