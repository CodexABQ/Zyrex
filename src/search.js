'use strict';
/** Free web lookups with no API keys: DuckDuckGo results, Wikipedia, a dictionary and Open-Meteo weather. */
const http = require('./http');

const ent = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'", '#x2F': '/' };
const text = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&(#?\w+);/g, (a, e) => (ent[e] !== undefined ? ent[e] : /^#\d+$/.test(e) ? String.fromCharCode(+e.slice(1)) : a)).replace(/\s+/g, ' ').trim();

// ───────────── web search (DuckDuckGo HTML page) ─────────────
function parseDdg(html) {
  const anchors = [...html.matchAll(/<a\b[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*>/gi)];
  const out = [];
  anchors.forEach((a, i) => {
    const href = /href="([^"]+)"/i.exec(a[0]);
    if (!href) return;
    const start = a.index + a[0].length;
    const close = html.indexOf('</a>', start);
    const next = i + 1 < anchors.length ? anchors[i + 1].index : html.length;
    const block = html.slice(close, next);
    const sn = /class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(block);
    let url = href[1].replace(/&amp;/g, '&');
    if (url.startsWith('//')) url = `https:${url}`;
    const u = /[?&]uddg=([^&]+)/.exec(url);
    if (u) { try { url = decodeURIComponent(u[1]); } catch { return; } }
    if (!/^https?:\/\//i.test(url) || /duckduckgo\.com\/y\.js|ad_provider|ad_domain/.test(url)) return;      // skip ads
    out.push({ title: text(html.slice(start, close)), url, snippet: sn ? text(sn[1]) : '' });
  });
  return out.filter((r) => r.title);
}
async function ddg(query, n = 5) {
  const html = await http.getText('https://html.duckduckgo.com/html/', { method: 'POST', body: new URLSearchParams({ q: query, kl: 'wt-wt' }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  if (/anomaly|unusual traffic|are you a human/i.test(html) && !/result__a/.test(html)) throw new Error('blocked');
  const r = parseDdg(html);
  if (!r.length) throw new Error('no results');
  return r.slice(0, n);
}

// ───────────── Wikipedia ─────────────
async function wiki(query) {
  const s = await http.getJson(`https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=1&namespace=0&format=json`);
  const title = s && s[1] && s[1][0];
  if (!title) return null;
  const j = await http.getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
  if (!j || !j.extract) return null;
  return { title: j.title || title, description: j.description || '', extract: j.extract, url: (j.content_urls && j.content_urls.desktop && j.content_urls.desktop.page) || `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`, ambiguous: j.type === 'disambiguation' };
}
async function searchResults(query, n = 5) {
  const s = await http.getJson(`https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=${n}&namespace=0&format=json`);
  return ((s && s[1]) || []).map((t, i) => ({ title: t, snippet: (s[2] && s[2][i]) || '', url: (s[3] && s[3][i]) || '' }));
}

// ───────────── dictionary ─────────────
async function define(word) {
  let j;
  try { j = await http.getJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`); } catch (e) { if (/404/.test(e.message)) return null; throw e; }
  const e = Array.isArray(j) && j[0];
  if (!e) return null;
  return { word: e.word, phonetic: e.phonetic || (e.phonetics && (e.phonetics.find((p) => p.text) || {}).text) || '', meanings: (e.meanings || []).slice(0, 3).map((m) => ({ pos: m.partOfSpeech, defs: (m.definitions || []).slice(0, 2).map((d) => ({ text: d.definition, example: d.example || '' })) })) };
}

// ───────────── weather ─────────────
async function forecast(city, days = 3) {
  const j = await http.getJson(`https://api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=${days}`);
  if (!j || !j.daily || !j.daily.time) throw new Error('no forecast');
  const d = j.daily, c = j.current || {};
  return {
    now: c.temperature_2m === undefined ? null : { temp: Math.round(c.temperature_2m), feels: Math.round(c.apparent_temperature), humidity: c.relative_humidity_2m, wind: Math.round(c.wind_speed_10m), code: c.weather_code },
    days: d.time.map((t, i) => ({ date: t, code: d.weather_code[i], max: Math.round(d.temperature_2m_max[i]), min: Math.round(d.temperature_2m_min[i]), rain: d.precipitation_probability_max ? d.precipitation_probability_max[i] : null })),
  };
}

module.exports = { ddg, parseDdg, wiki, searchResults, define, forecast, text };
