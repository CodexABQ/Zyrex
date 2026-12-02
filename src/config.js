'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// config.env / .env: KEY=VALUE per line (# comments allowed). Real environment variables win.
function readEnvFile() {
  const out = {};
  for (const name of ['config.env', '.env']) {
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return out;
}
const env = { ...readEnvFile(), ...process.env };

const digits = (v) => String(v || '').replace(/\D/g, '');
const list = (v) => String(v || '').split(/[\s,;]+/).map(digits).filter(Boolean);
const bool = (v, d = false) => (v === undefined || v === '' ? d : /^(1|true|on|yes)$/i.test(String(v)));

// persistent, owner-changeable settings (prefix, mode) live in database/settings.json
const DB_DIR = env.DB_DIR ? path.resolve(env.DB_DIR) : path.join(ROOT, 'database');
const SETTINGS_FILE = path.join(DB_DIR, 'settings.json');
let saved = {};
try { saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) || {}; } catch { saved = {}; }

const config = {
  ROOT,
  DB_DIR,
  BOT_NAME: env.BOT_NAME || 'ZYREX',
  TAGLINE: env.TAGLINE || 'personal assistant',
  REPO: env.ZYREX_REPO || '',
  BRANCH: env.ZYREX_BRANCH || 'main',
  GITHUB_TOKEN: env.GITHUB_TOKEN || '',
  REPO_URL: env.ZYREX_REPO_URL || '',
  OWNER: list(env.OWNER_NUMBER),                  // who controls the bot (one or many numbers)
  GROQ_API_KEY: env.GROQ_API_KEY || '',           // optional, free at console.groq.com: better summaries and .ask
  GROQ_MODEL: env.GROQ_MODEL || 'llama-3.1-8b-instant',
  SUDO: list(env.SUDO_NUMBERS),                   // extra trusted numbers from config.env (more can be added with .addsudo)
  PAIR_NUMBER: digits(env.PAIR_NUMBER || env.PHONE_NUMBER || list(env.OWNER_NUMBER)[0]),  // number being linked
  SESSION_DIR: path.join(ROOT, env.SESSION_DIR || 'session'),
  TIMEZONE: env.TIMEZONE || 'Africa/Lagos',
  STICKER_AUTHOR: env.STICKER_AUTHOR || 'Codex',
  UNDER_LOADER: process.env.ZYREX_LOADER === '1',
  get PREFIX() { return saved.prefix || env.PREFIX || '.'; },
  get MODE() { return saved.mode || (env.MODE === 'private' ? 'private' : 'public'); },
  READ_RECEIPTS: bool(env.READ_RECEIPTS, false),   // off: behaves like normal WhatsApp
  ALWAYS_ONLINE: bool(env.ALWAYS_ONLINE, false),
  MONGODB_URI: env.MONGODB_URI || '',
  save(patch) {
    saved = { ...saved, ...patch };
    fs.mkdirSync(DB_DIR, { recursive: true });
    const tmp = `${SETTINGS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(saved, null, 2));
    fs.renameSync(tmp, SETTINGS_FILE);
  },
};
module.exports = config;
