// ZYREX - panel loader.  Upload this ONE file as index.js on the panel and never touch it again.
// On every start it pulls the bot from your GitHub repository, installs what changed, and runs it.
// ".update now" on WhatsApp makes the bot exit; this loader then pulls the newest repo version and starts it again.
// Never touched: database/, media/, session/, config.env, .env, node_modules/.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

// ---- your settings (config.env can override ZYREX_REPO / ZYREX_BRANCH / GITHUB_TOKEN) ----
const REPO = 'CodexABQ/Zyrex';        // owner/name of the bot repository
const BRANCH = 'main';
const DEFAULTS = { OWNER_NUMBER: '2348065300209', PAIR_NUMBER: '2348065300209', BOT_NAME: 'ZYREX', PREFIX: '.', MODE: 'public', TIMEZONE: 'Africa/Lagos' };
// -----------------------------------------------------------------------------------------

const ROOT = process.cwd();
const STAGE = path.join(ROOT, '.zyrex-stage');
const KEEP = new Set(['database', 'media', 'session', 'node_modules', 'config.env', '.env', '.git', '.zyrex-stage', '.zyrex-version.json', '.zyrex-pkg', 'index.js', 'package-lock.json']);
const log = (...a) => console.log('[loader]', ...a);

function readEnvFile() {
  const out = {};
  for (const name of ['config.env', '.env']) {
    try {
      for (const line of fs.readFileSync(path.join(ROOT, name), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
      }
    } catch { /* missing */ }
  }
  return out;
}
const hide = (s, token) => (token ? String(s).split(token).join('***') : String(s));

function ensureConfig() {
  if (fs.existsSync(path.join(ROOT, 'config.env')) || fs.existsSync(path.join(ROOT, '.env'))) return;
  fs.writeFileSync(path.join(ROOT, 'config.env'), Object.entries(DEFAULTS).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  log('created config.env - edit it on the panel if the numbers are wrong');
}

function sync() {
  const env = { ...readEnvFile(), ...process.env };
  const repo = env.ZYREX_REPO || REPO, branch = env.ZYREX_BRANCH || BRANCH, token = env.GITHUB_TOKEN || '';
  const url = env.ZYREX_REPO_URL || `https://${token ? token + '@' : ''}github.com/${repo}.git`;
  fs.rmSync(STAGE, { recursive: true, force: true });
  const c = spawnSync('git', ['clone', '--depth', '1', '--branch', branch, url, STAGE], { encoding: 'utf8', timeout: 180000 });
  if (c.error || c.status !== 0) {
    const why = c.error ? c.error.message : hide(String(c.stderr || '').trim().split('\n').slice(-2).join(' '), token);
    fs.rmSync(STAGE, { recursive: true, force: true });
    if (fs.existsSync(path.join(ROOT, 'bot.js'))) { log(`could not reach the repository (${why}) - starting the version already installed`); return { ok: false, repo, branch, url }; }
    throw new Error(`could not download ${repo} (${why}). Check the repository name/branch, and that it is public or GITHUB_TOKEN is set in config.env`);
  }
  const commit = spawnSync('git', ['-C', STAGE, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  for (const name of fs.readdirSync(STAGE)) {
    if (KEEP.has(name)) continue;
    const target = path.join(ROOT, name);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(path.join(STAGE, name), target);
  }
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.writeFileSync(path.join(ROOT, '.zyrex-version.json'), JSON.stringify({ commit, at: Date.now(), repo, branch }));
  log(`repository ${repo}@${branch} -> ${commit.slice(0, 7)}`);
  return { ok: true, repo, branch, url, commit };
}

function install() {
  let sig = '';
  try { sig = crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, 'package.json'))).digest('hex'); } catch { return; }
  const marker = path.join(ROOT, '.zyrex-pkg');
  let old = ''; try { old = fs.readFileSync(marker, 'utf8'); } catch { /* first run */ }
  if (old === sig && fs.existsSync(path.join(ROOT, 'node_modules'))) return;
  log('installing dependencies (a minute on first start)...');
  const r = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: ROOT, stdio: 'inherit' });
  if (r.status === 0) fs.writeFileSync(marker, sig); else log('npm install reported a problem; trying to start anyway');
}

let child = null;
let crashes = [];
function run(info) {
  return new Promise((resolve) => {
    const env = { ...process.env, ZYREX_LOADER: '1', ZYREX_REPO: info.repo, ZYREX_BRANCH: info.branch, ...(process.env.ZYREX_REPO_URL ? {} : {}) };
    child = spawn(process.execPath, ['bot.js'], { cwd: ROOT, stdio: 'inherit', env });
    child.on('exit', (code, sig) => { child = null; resolve(code === null ? (sig ? 1 : 0) : code); });
  });
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { if (child) child.kill(s); setTimeout(() => process.exit(0), 500); });

(async () => {
  ensureConfig();
  for (;;) {
    let info;
    try { info = sync(); install(); }
    catch (e) { log(e.message); process.exit(1); }
    log('starting ZYREX');
    const code = await run(info);
    if (code === 0) { log('restart requested (update or restart command)'); await new Promise((r) => setTimeout(r, 800)); continue; }
    if (code === 1) { log('the bot stopped and needs you (for example the WhatsApp session was logged out). Start again to link.'); process.exit(1); }
    const now = Date.now();
    crashes = crashes.filter((t) => now - t < 120000); crashes.push(now);
    if (crashes.length > 5) { log('crashing repeatedly, giving up. Check the messages above.'); process.exit(1); }
    log(`the bot crashed (code ${code}); restarting in 5s`);
    await new Promise((r) => setTimeout(r, 5000));
  }
})();
