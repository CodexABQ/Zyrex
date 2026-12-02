'use strict';
/** Command usage, uptime, activity and system diagnostics. Numbers come from src/stats.js. */
const fs = require('fs');
const os = require('os');
const config = require('../src/config');
const S = require('../src/style');
const stats = require('../src/stats');
const sched = require('../src/scheduler');
const T = require('../src/timeparse');
const { registry } = require('../src/loader');

const cmd = (def) => ({ category: 'statistics', group: true, private: true, ...def });
const up = (s) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return `${d ? `${d}d ` : ''}${h}h ${m}m`; };
const mb = (b) => `${(b / 1048576).toFixed(0)} MB`;
const kb = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const n = (x) => Number(x).toLocaleString('en-US');

module.exports = [
  cmd({
    commands: ['uptime'], description: 'How long the bot has been running', permission: 'all',
    usage: '{p}uptime', examples: ['{p}uptime'],
    run: async (sock, m) => { await m.reply(`Up for ${up(process.uptime())}`); },
  }),

  cmd({
    commands: ['stats', 'usage'], description: 'Usage numbers: messages, commands, errors, busiest days', permission: 'sudo',
    usage: '{p}stats', examples: ['{p}stats'],
    run: async (sock, m) => {
      const s = stats.summary(5);
      const zone = sched.tz();
      const lines = [S.head('STATISTICS'), `up ${up(process.uptime())}  ${S.bullet}  counting since ${T.fmt(s.since, zone).split(',')[0]}`, '',
        ` ${S.bullet} messages   today ${n(s.today.messages)}  ${S.bullet}  total ${n(s.messages)}`,
        ` ${S.bullet} commands   today ${n(s.today.commands)}  ${S.bullet}  total ${n(s.commands)}`,
        ` ${S.bullet} chats today ${n(s.today.chats)}  (${n(s.today.groups)} groups)`,
        ` ${S.bullet} errors     ${n(s.errors)}${s.lastError ? `  (last: ${config.PREFIX}${s.lastError.command}, ${T.fmtRel(Date.now() - s.lastError.at)} ago)` : ''}`];
      if (s.top.length) { lines.push('', S.head('TOP COMMANDS')); s.top.forEach((c, i) => lines.push(` ${i + 1}. ${config.PREFIX}${c.name}  ${n(c.n)}${c.err ? `  (${c.err} failed)` : ''}  ~${c.avgMs} ms`)); }
      if (s.days.length) {
        const max = Math.max(1, ...s.days.map((d) => d.messages));
        lines.push('', S.head('LAST DAYS'));
        for (const d of s.days) lines.push(` ${d.day.slice(5)}  ${'█'.repeat(Math.round((d.messages / max) * 10)) || '▏'} ${n(d.messages)} msgs, ${n(d.commands)} cmds`);
      }
      await m.reply(lines.join('\n'));
    },
  }),

  cmd({
    commands: ['sys', 'system', 'diag'], description: 'System diagnostics: memory, CPU, connection, storage, jobs', permission: 'sudo',
    usage: '{p}sys', examples: ['{p}sys'],
    run: async (sock, m) => {
      const t0 = process.hrtime.bigint();
      await new Promise((r) => setImmediate(r));
      const lagMs = Number(process.hrtime.bigint() - t0) / 1e6;
      const mem = process.memoryUsage();
      const load = os.loadavg();
      let files = [];
      try { files = fs.readdirSync(config.DB_DIR).filter((f) => !f.endsWith('.tmp')).map((f) => ({ f, size: fs.statSync(`${config.DB_DIR}/${f}`).size })); } catch { /* no database folder yet */ }
      const total = files.reduce((a, x) => a + x.size, 0);
      const jobs = sched.list();
      const lines = [S.head('DIAGNOSTICS'),
        ` ${S.bullet} connection  ${sock && sock.user ? 'open' : 'not connected'}`,
        ` ${S.bullet} uptime      ${up(process.uptime())}`,
        ` ${S.bullet} node        ${process.version} on ${process.platform}/${process.arch}`,
        ` ${S.bullet} memory      ${mb(mem.rss)} used by the bot (heap ${mb(mem.heapUsed)} of ${mb(mem.heapTotal)})`,
        ` ${S.bullet} host memory ${mb(os.freemem())} free of ${mb(os.totalmem())}`,
        ` ${S.bullet} cpu         ${os.cpus().length} core${os.cpus().length === 1 ? '' : 's'}, load ${load.map((x) => x.toFixed(2)).join(' / ')}`,
        ` ${S.bullet} responsiveness ${lagMs < 50 ? 'good' : lagMs < 200 ? 'a little busy' : 'slow'} (${lagMs.toFixed(1)} ms loop delay)`,
        ` ${S.bullet} commands    ${registry.list.length} loaded, ${registry.hooks.length} hooks`,
        ` ${S.bullet} scheduler   ${jobs.length} job${jobs.length === 1 ? '' : 's'}${jobs[0] ? `, next ${T.fmt(jobs[0].next, sched.tz())}` : ''}`,
        ` ${S.bullet} time zone   ${sched.tz()}`,
        ` ${S.bullet} storage     ${kb(total)} in ${files.length} file${files.length === 1 ? '' : 's'}`];
      await m.reply(lines.join('\n'));
    },
  }),
];
