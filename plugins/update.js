'use strict';
/**
 * .update      -> is a newer version in the repo?  (shows what changed)
 * .update now  -> pull it and restart (the panel loader re-installs from the repo on start)
 * .version     -> which version is running
 * Checks the repo every 6 hours and tells you once per new version.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const config = require('../src/config');
const S = require('../src/style');
const mp = require('../lib/marketplace');
const core = require('../src/core');

const VERSION_FILE = path.join(config.ROOT, '.zyrex-version.json');
const short = (h) => String(h || '').slice(0, 7) || 'unknown';

function local() { try { return JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8')); } catch { return {}; } }
function repoUrl() {
  if (config.REPO_URL) return config.REPO_URL;
  if (!config.REPO) return '';
  const auth = config.GITHUB_TOKEN ? `${config.GITHUB_TOKEN}@` : '';
  return `https://${auth}github.com/${config.REPO}.git`;
}
function remoteHead() {
  const url = repoUrl();
  if (!url) throw new Error('No repository is set (ZYREX_REPO). The bot was not started from a repository.');
  const r = spawnSync('git', ['ls-remote', url, `refs/heads/${config.BRANCH}`], { encoding: 'utf8', timeout: 30000 });
  if (r.error) throw new Error(`git is not available: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`Could not reach the repository (${String(r.stderr || '').split('\n')[0].replace(/\/\/[^@]*@/, '//') || 'git error'})`);
  const head = String(r.stdout).split(/\s+/)[0];
  if (!head) throw new Error(`Branch "${config.BRANCH}" was not found in the repository.`);
  return head;
}
/** Commit messages between the running version and the repo (GitHub API, best effort). */
async function changes(fromSha, toSha) {
  if (!config.REPO || !fromSha) return [];
  try {
    const headers = { 'user-agent': 'zyrex', accept: 'application/vnd.github+json', ...(config.GITHUB_TOKEN ? { authorization: `Bearer ${config.GITHUB_TOKEN}` } : {}) };
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(`https://api.github.com/repos/${config.REPO}/compare/${fromSha}...${toSha}`, { headers, signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return [];
    const j = await r.json();
    return (j.commits || []).slice(-10).map((c) => String(c.commit?.message || '').split('\n')[0].slice(0, 80)).reverse();
  } catch { return []; }
}

let notified = null;
async function periodicCheck(sock) {
  try {
    const head = remoteHead();
    const mine = local().commit;
    if (!mine || head === mine || head === notified) return;
    notified = head;
    await mp.sendReport(sock, [S.head('UPDATE AVAILABLE'), `${S.bullet} running  ${short(mine)}`, `${S.bullet} latest   ${short(head)}`, '', `Send *${config.PREFIX}update now* to install it.`].join('\n'));
  } catch { /* offline or not a repo install: stay quiet */ }
}

module.exports = [
  {
    commands: ['update', 'upgrade'], description: 'Check for / install a new version from the repository', category: 'owner', permission: 'owner',
    run: async (sock, m, args) => {
      const now = /^(now|yes|y|install|confirm)$/i.test(args[0] || '');
      let head;
      try { head = remoteHead(); } catch (e) { return m.reply(e.message); }
      const mine = local().commit;
      if (head === mine && !now) return m.reply([S.head('UP TO DATE'), `${S.bullet} version  ${short(mine)}`, `${S.bullet} repo     ${config.REPO || 'custom'} (${config.BRANCH})`].join('\n'));
      if (!now) {
        const list = await changes(mine, head);
        return m.reply([S.head('UPDATE AVAILABLE'), `${S.bullet} running  ${short(mine)}`, `${S.bullet} latest   ${short(head)}`, ...(list.length ? ['', 'What changed', ...list.map((c) => ` ${S.bullet} ${c}`)] : []), '', `Install it:  *${config.PREFIX}update now*`].join('\n'));
      }
      await m.reply([S.head('UPDATING'), `${S.bullet} ${short(mine)}  to  ${short(head)}`, 'Restarting now. I will message you when I am back.'].join('\n'));
      config.save({ updatedFrom: mine || null, notifyBack: m.chat });
      if (!config.UNDER_LOADER) await m.reply('Note: I was not started through the panel loader, so start me again if I do not come back by myself.');
      setTimeout(() => process.exit(0), 1200);
    },
  },
  {
    commands: ['version', 'ver'], description: 'Running version', category: 'general', permission: 'all',
    run: async (sock, m) => {
      const v = local();
      await m.reply([S.head(config.BOT_NAME), `${S.bullet} version  ${short(v.commit)}${v.at ? `  (${new Date(v.at).toISOString().slice(0, 10)})` : ''}`, `${S.bullet} repo     ${config.REPO || 'not set'} (${config.BRANCH})`, `${S.bullet} uptime   ${Math.floor(process.uptime() / 3600)}h ${Math.floor((process.uptime() % 3600) / 60)}m`].join('\n'));
    },
  },
  {
    onOpen: async (sock) => {
      // after an update: say so once
      const st = (() => { try { return JSON.parse(fs.readFileSync(path.join(config.DB_DIR, 'settings.json'), 'utf8')); } catch { return {}; } })();
      if (st.updatedFrom !== undefined || st.notifyBack) {
        const to = st.notifyBack || null;
        config.save({ updatedFrom: undefined, notifyBack: undefined });
        const v = local();
        if (to) { try { await sock.sendMessage(to, { text: [S.head('BACK ONLINE'), `${S.bullet} now running  ${short(v.commit)}`, `${S.bullet} was           ${short(st.updatedFrom)}`].join('\n') }, { ui: true }); } catch { /* ignore */ } }
      }
      if (!core.bot._updateTimer) {
        core.bot._updateTimer = setInterval(() => periodicCheck(core.bot.sock), 6 * 3600 * 1000);
        core.bot._updateTimer.unref();
        setTimeout(() => periodicCheck(sock), 60 * 1000).unref();
      }
    },
  },
];
