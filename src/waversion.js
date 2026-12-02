'use strict';
/**
 * WhatsApp refuses clients that report an old version ("Connection Failure 405" / "Couldn't link device").
 * Baileys' built-in number goes stale, and some hosts cannot reach GitHub, so the current version is
 * looked up from several places, remembered on disk, and finally falls back to a recent known value.
 * Force one with WA_VERSION=2,3000,1043857760 in config.env.
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');

const FILE = path.join(config.DB_DIR, 'wa-version.json');
const KNOWN_GOOD = [2, 3000, 1043857760];     // value current when this bot was written

const SOURCES = [
  ['web.whatsapp.com', 'https://web.whatsapp.com/sw.js', (t) => { const m = t.match(/\\?"client_revision\\?":\s*(\d+)/); return m && [2, 3000, +m[1]]; }],
  ['github raw', 'https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/index.ts', fromTs],
  ['jsdelivr', 'https://cdn.jsdelivr.net/gh/WhiskeySockets/Baileys@master/src/Defaults/index.ts', fromTs],
  ['jsdelivr (fastly)', 'https://fastly.jsdelivr.net/gh/WhiskeySockets/Baileys@master/src/Defaults/index.ts', fromTs],
  ['statically', 'https://cdn.statically.io/gh/WhiskeySockets/Baileys/master/src/Defaults/index.ts', fromTs],
];
function fromTs(t) { const m = t.match(/const version\s*=\s*\[\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\]/); return m && [+m[1], +m[2], +m[3]]; }

const ok = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isInteger(n) && n > 0) && v[0] === 2;

async function fetchText(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'sec-fetch-site': 'none' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally { clearTimeout(timer); }
}

async function resolve() {
  const forced = String(process.env.WA_VERSION || '').split(/[.,\s]+/).filter(Boolean).map(Number);
  if (ok(forced)) return { version: forced, from: 'WA_VERSION setting' };
  const tried = [];
  for (const [name, url, parse] of SOURCES) {
    try {
      const v = parse(await fetchText(url));
      if (ok(v)) {
        try { fs.mkdirSync(config.DB_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify({ version: v, at: Date.now() })); } catch { /* ignore */ }
        return { version: v, from: name };
      }
      tried.push(`${name}: unreadable`);
    } catch (e) { tried.push(`${name}: ${e.message}`); }
  }
  try { const c = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (ok(c.version)) return { version: c.version, from: 'saved copy', tried }; } catch { /* none */ }
  return { version: KNOWN_GOOD, from: 'built-in fallback', tried };
}

module.exports = { resolve, KNOWN_GOOD };
