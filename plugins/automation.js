'use strict';
/**
 * Personal automation (owner only):  reminders · scheduled messages · scheduled commands
 * daily motivation · daily briefing · birthday reminders.   Engine: src/scheduler.js, src/automation.js
 */
const config = require('../src/config');
const S = require('../src/style');
const T = require('../src/timeparse');
const sched = require('../src/scheduler');
const auto = require('../src/automation');
const { find } = require('../src/loader');

const P = () => config.PREFIX;
const rawArgs = (m, args) => { const t = String(m.text || ''); return t.trim() ? t.replace(/^\s*\S+[ \t]*/, '').trim() : (args || []).join(' ').trim(); };
const opts = () => ({ now: Date.now(), tz: sched.tz() });
const MAX_USER_JOBS = 100;
const userJobs = () => sched.list(['remind', 'message', 'task']);
const one = (s, n = 60) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const when = (job) => `${T.fmt(job.next, job.tz || sched.tz())}  (in ${T.fmtRel(job.next - Date.now())})`;
const quotedText = (m) => (m.quoted && (m.quoted.text || m.quoted.caption)) || '';

function receipt(title, job, extra = []) {
  const lines = [`${S.head(title)}  ${job.id}`, ...extra, when(job)];
  if (job.rule) lines.push(`repeats ${T.describe(job.rule)}`);
  return lines;
}
const full = (r) => (r.defaulted ? ['(no time given, so I used 09:00)'] : []);
const tooMany = () => userJobs().length >= MAX_USER_JOBS;
const WHEN_HELP = 'Time examples: in 10m · tomorrow 8am · friday 3pm · 25 dec 9am · every day 7am · every monday 9am · weekdays 8am';

const cmd = (def) => ({ category: 'automation', permission: 'owner', group: true, private: true, ...def });

module.exports = [
  { onOpen: async (sock, bot) => { sched.start(bot); } },

  cmd({
    commands: ['remind', 'remindme'], description: 'Set a reminder, one-time or repeating',
    usage: '{p}remind <when> <what>   (or reply to a message: {p}remind <when>)',
    examples: ['{p}remind in 10m call mum', '{p}remind tomorrow 8am submit assignment', '{p}remind every day 7am drink water', '{p}remind every monday 9am team meeting', '{p}remind 25 dec 9am buy gifts'],
    run: async (sock, m, args) => {
      const raw = rawArgs(m, args);
      if (!raw && !m.quoted) return m.reply(`Usage: ${P()}remind <when> <what>\n${WHEN_HELP}`);
      const r = T.parse(raw, opts());
      if (!r.ok) return m.reply(`${r.error}\n${WHEN_HELP}`);
      const text = (r.rest || quotedText(m)).slice(0, 1000);
      if (!text) return m.reply(`What should I remind you about?\nExample: ${P()}remind in 10m call mum`);
      if (tooMany()) return m.reply(`You already have ${MAX_USER_JOBS} scheduled items. Clear some with ${P()}cancel <id>.`);
      const job = sched.add({ kind: 'remind', chat: m.chat, byJid: m.sender, text, first: r.first, rule: r.rule });
      await m.reply([...receipt('REMINDER SET', job, [`"${one(text, 120)}"`]), ...full(r), '', `Cancel: ${P()}cancel ${job.id}`].join('\n'));
    },
  }),

  cmd({
    commands: ['reminders', 'rlist'], description: 'List your reminders',
    usage: '{p}reminders', examples: ['{p}reminders'],
    run: async (sock, m) => {
      const items = sched.list(['remind']);
      if (!items.length) return m.reply(`No reminders. Set one: ${P()}remind in 10m call mum`);
      const lines = [S.head('REMINDERS')];
      for (const j of items) {
        lines.push(` ${S.bullet} ${j.id}  ${T.fmt(j.next, j.tz)}${j.paused ? '  [paused]' : ''}`, `    ${one(j.text)}${j.chat !== m.chat ? '  (another chat)' : ''}`);
        if (j.rule) lines.push(`    repeats ${T.describe(j.rule)}`);
      }
      lines.push('', `Cancel: ${P()}cancel <id>`);
      await m.reply(lines.join('\n'));
    },
  }),

  cmd({
    commands: ['schedule', 'sched'], description: 'Send a message later, to this chat, a number or a group',
    usage: '{p}schedule <when> | <where> | <message>   ({where} is optional: here, me, 234..., g:group name)',
    examples: ['{p}schedule tomorrow 8am | 2348012345678 | Good morning!', '{p}schedule every monday 9am | g:Class 300 | Weekly reminder: submit your reports', '{p}schedule in 2h | Meeting starts now'],
    run: async (sock, m, args) => {
      const raw = rawArgs(m, args);
      const parts = raw.split('|');
      if (parts.length < 2) return m.reply(`Usage: ${P()}schedule <when> | <where> | <message>\nExample: ${P()}schedule tomorrow 8am | 2348012345678 | Good morning!\n${WHEN_HELP}`);
      const r = T.parseExact(parts[0], opts());
      if (!r.ok) return m.reply(`${r.error}\n${WHEN_HELP}`);
      const whereText = parts.length >= 3 ? parts[1] : 'here';
      const text = (parts.length >= 3 ? parts.slice(2).join('|') : parts[1]).trim() || quotedText(m);
      if (!text) return m.reply('What should I send? Put the message after the last |.');
      if (text.length > 4000) return m.reply('That message is too long (4000 characters at most).');
      const target = await auto.resolveTarget(sock, m.chat, whereText);
      if (target.error) return m.reply(target.error);
      if (tooMany()) return m.reply(`You already have ${MAX_USER_JOBS} scheduled items. Clear some with ${P()}cancel <id>.`);
      const job = sched.add({ kind: 'message', chat: target.jid, byJid: m.sender, text, first: r.first, rule: r.rule });
      await m.reply([...receipt('MESSAGE SCHEDULED', job, [`to ${target.label}`, `"${one(text, 120)}"`]), ...full(r), '', `Cancel: ${P()}cancel ${job.id}`].join('\n'));
    },
  }),

  cmd({
    commands: ['task', 'runat'], description: 'Run a bot command on a schedule',
    usage: '{p}task <when> | <command> [options]',
    examples: ['{p}task every day 6pm | stats', '{p}task friday 5pm | mpreport', '{p}task tomorrow 9am | menu automation'],
    run: async (sock, m, args) => {
      const parts = rawArgs(m, args).split('|');
      if (parts.length < 2 || !parts[1].trim()) return m.reply(`Usage: ${P()}task <when> | <command>\nExample: ${P()}task every day 6pm | stats\n${WHEN_HELP}`);
      const r = T.parseExact(parts[0], opts());
      if (!r.ok) return m.reply(`${r.error}\n${WHEN_HELP}`);
      const text = parts.slice(1).join('|').trim().replace(new RegExp(`^${P().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), '');
      const def = find(text.split(/\s+/)[0]);
      if (!def) return m.reply(`There is no command "${text.split(/\s+/)[0]}". See ${P()}menu.`);
      if (['owner', 'security', 'automation'].includes(def.category)) return m.reply(`${P()}${def.name} cannot be scheduled (owner, security and automation commands stay manual).`);
      if (tooMany()) return m.reply(`You already have ${MAX_USER_JOBS} scheduled items. Clear some with ${P()}cancel <id>.`);
      const job = sched.add({ kind: 'task', chat: m.chat, byJid: m.sender, text, first: r.first, rule: r.rule });
      await m.reply([...receipt('TASK SCHEDULED', job, [`${P()}${text}`, 'runs in this chat, as you']), ...full(r), '', `Cancel: ${P()}cancel ${job.id}`].join('\n'));
    },
  }),

  cmd({
    commands: ['jobs', 'scheduled', 'tasks'], description: 'Everything scheduled, plus the daily features',
    usage: '{p}jobs', examples: ['{p}jobs'],
    run: async (sock, m) => {
      const zone = sched.tz();
      const lines = [S.head('SCHEDULED'), `time zone ${zone}  ${S.bullet}  now ${T.fmt(Date.now(), zone)}`, ''];
      const items = userJobs();
      if (!items.length) lines.push('Nothing scheduled.');
      for (const j of items) {
        const label = j.kind === 'task' ? `${P()}${j.text}` : j.kind === 'message' ? `message: ${one(j.text, 40)}` : one(j.text, 50);
        lines.push(` ${S.bullet} ${j.id}  ${T.fmt(j.next, j.tz)}${j.paused ? '  [paused]' : ''}`, `    ${j.kind}: ${label}${j.rule ? `  (${T.describe(j.rule)})` : ''}`);
      }
      lines.push('', S.head('DAILY'));
      for (const [kind, id] of Object.entries(auto.IDS)) {
        const j = sched.get(id);
        const names = { motivate: 'motivation', briefing: 'briefing', birthday: 'birthdays' };
        lines.push(` ${S.bullet} ${names[kind]}  ${j && !j.paused ? `on, next ${T.fmt(j.next, j.tz)}` : 'off'}`);
      }
      await m.reply(lines.join('\n'));
    },
  }),

  cmd({
    commands: ['cancel', 'delremind', 'unschedule', 'deljob'], description: 'Cancel a reminder, message or task by its id',
    usage: '{p}cancel <id> | {p}cancel all', examples: ['{p}cancel A7K2', '{p}cancel all'],
    run: async (sock, m, args) => {
      const id = (args[0] || '').toUpperCase();
      if (!id) return m.reply(`Usage: ${P()}cancel <id>\nSee ids with ${P()}jobs`);
      if (id === 'ALL') {
        const items = userJobs();
        if (!items.length) return m.reply('Nothing to cancel.');
        if ((args[1] || '').toLowerCase() !== 'yes') return m.reply(`This removes all ${items.length} reminders, messages and tasks.\nSend ${P()}cancel all yes to confirm.`);
        for (const j of items) sched.remove(j.id);
        return m.reply(`Cancelled ${items.length}.`);
      }
      const j = sched.get(id);
      if (!j) return m.reply(`No item with id ${id}. See ${P()}jobs`);
      if (j.system) return m.reply(`That one is a daily feature. Turn it off with ${P()}${{ motivate: 'motivate', briefing: 'briefing' }[j.kind] || 'birthday'} off.`);
      sched.remove(id);
      await m.reply(`Cancelled ${j.id}: ${one(j.kind === 'task' ? `${P()}${j.text}` : j.text, 60)}`);
    },
  }),

  cmd({
    commands: ['pause'], description: 'Pause a reminder, message or task without deleting it',
    usage: '{p}pause <id>', examples: ['{p}pause A7K2'],
    run: async (sock, m, args) => {
      const j = sched.get(args[0]);
      if (!j || j.system) return m.reply(`No item with that id. See ${P()}jobs`);
      j.paused = true; sched.save();
      await m.reply(`Paused ${j.id}. Resume with ${P()}resume ${j.id}`);
    },
  }),
  cmd({
    commands: ['resume'], description: 'Resume a paused item',
    usage: '{p}resume <id>', examples: ['{p}resume A7K2'],
    run: async (sock, m, args) => {
      const j = sched.get(args[0]);
      if (!j || j.system) return m.reply(`No item with that id. See ${P()}jobs`);
      j.paused = false;
      if (j.rule) j.next = T.advance(j.rule, j.next, Date.now(), j.tz || sched.tz());
      sched.save();
      await m.reply(`Resumed ${j.id}.\n${when(j)}`);
    },
  }),

  ...dailyCommands(),
];

// ───────────────────────────── daily features ─────────────────────────────
function dailyCommands() {
  const WHERE_HELP = 'where: here · me (your DM) · a number · g:<group name>';

  /** Shared on / off / time / to / now handling for the motivation and the briefing. */
  async function common(kind, label, sock, m, args, extras) {
    const sub = (args[0] || '').toLowerCase();
    const c = auto.cfg()[kind];
    const job = auto.dailyJob(kind);
    const pre = kind === 'motivate' ? 'motivate' : 'briefing';
    const status = () => {
      const lines = [S.head(label), ` ${S.bullet} status   ${job && !job.paused ? `on, every day at ${String(job.rule.h).padStart(2, '0')}:${String(job.rule.mi).padStart(2, '0')}` : 'off'}`, ` ${S.bullet} sends to ${c.label || 'your DM'}`, ` ${S.bullet} time zone ${sched.tz()}`];
      return lines.concat(extras.status ? extras.status(c) : []);
    };
    if (!sub) return m.reply([...status(), '', extras.help].join('\n'));

    if (sub === 'on') {
      const rest = args.slice(1);
      let clock = null, wherePart = [];
      for (const a of rest) { const k = !clock && T.parseClock(a); if (k) clock = k; else wherePart.push(a); }
      const target = await auto.resolveTarget(sock, m.chat, wherePart.join(' ') || (c.target === 'me' || !c.target ? 'me' : c.target));
      if (target.error) return m.reply(target.error);
      c.target = target.stored; c.label = target.label;
      const [dh, dm] = auto.DEFAULT_TIME[kind];
      const was = job && job.rule ? { h: job.rule.h, mi: job.rule.mi } : null;
      const t = clock || was || { h: dh, mi: dm };
      const j = auto.setDaily(kind, t.h, t.mi);
      return m.reply(`${label} is on.\nEvery day at ${String(t.h).padStart(2, '0')}:${String(t.mi).padStart(2, '0')} to ${target.label}.\nNext: ${T.fmt(j.next, sched.tz())}`);
    }
    if (sub === 'off') {
      if (!job) return m.reply(`${label} is already off.`);
      sched.remove(job.id);
      return m.reply(`${label} is off.`);
    }
    if (sub === 'time') {
      const k = T.parseClock(args[1]);
      if (!k) return m.reply(`Usage: ${P()}${pre} time 7am   (or 06:30)`);
      if (!job) return m.reply(`${label} is off. Turn it on first: ${P()}${pre} on ${args[1]}`);
      const j = auto.setDaily(kind, k.h, k.mi);
      return m.reply(`Time set. Next: ${T.fmt(j.next, sched.tz())}`);
    }
    if (sub === 'to') {
      const target = await auto.resolveTarget(sock, m.chat, args.slice(1).join(' ') || 'here');
      if (target.error) return m.reply(`${target.error}\n${WHERE_HELP}`);
      c.target = target.stored; c.label = target.label; sched.save();
      return m.reply(`${label} will go to ${target.label}.`);
    }
    if (sub === 'now') { await extras.now(sock, m); return; }
    return extras.other ? extras.other(sock, m, args, c) : m.reply(extras.help);
  }

  return [
    cmd({
      commands: ['motivate', 'motivation'], description: 'Daily motivational message',
      usage: '{p}motivate [on [time] [where] | off | now | time <t> | to <where> | add <quote> | list | del <n>]',
      examples: ['{p}motivate on 6:30am', '{p}motivate on 7am g:Class 300', '{p}motivate now', '{p}motivate add Keep going, you are close.', '{p}motivate off'],
      run: async (sock, m, args) => common('motivate', 'DAILY MOTIVATION', sock, m, args, {
        help: `${P()}motivate on [time] [where]\n${P()}motivate off | now | time 7am | to <where>\n${P()}motivate add <your own line> | list | del <n>\n${WHERE_HELP}`,
        status: (c) => [` ${S.bullet} your lines ${(c.custom || []).length}`],
        now: async (s, mm) => { await auto.sendMotivation(s); if (auto.destination(s, auto.cfg().motivate.target) !== mm.chat) await mm.reply('Sent.'); },
        other: async (s, mm, a, c) => {
          const sub = a[0].toLowerCase();
          if (sub === 'add') {
            const text = rawArgs(mm, a).replace(/^\S+\s*/, '').trim();
            if (!text) return mm.reply(`Usage: ${P()}motivate add <your line>`);
            if (text.length > 300) return mm.reply('Keep it under 300 characters.');
            (c.custom ||= []).push(text); sched.save();
            return mm.reply(`Added. You have ${c.custom.length} of your own lines.`);
          }
          if (sub === 'list') return mm.reply(c.custom && c.custom.length ? [S.head('YOUR LINES'), ...c.custom.map((q, i) => `${i + 1}. ${one(q, 100)}`)].join('\n') : `No lines of your own yet. Add one: ${P()}motivate add <line>`);
          if (sub === 'del') {
            const i = parseInt(a[1], 10) - 1;
            if (!(i >= 0 && i < (c.custom || []).length)) return mm.reply(`Usage: ${P()}motivate del <number>  (see ${P()}motivate list)`);
            const [gone] = c.custom.splice(i, 1); c.used = []; sched.save();
            return mm.reply(`Removed: ${one(gone, 80)}`);
          }
          return mm.reply(`Unknown option.\n${P()}motivate`);
        },
      }),
    }),

    cmd({
      commands: ['briefing', 'brief'], description: 'Daily briefing: weather, today\'s items, birthdays and a quote',
      usage: '{p}briefing [on [time] [where] | off | now | time <t> | to <where> | city <name> | show|hide <section>]',
      examples: ['{p}briefing on 7:30am', '{p}briefing city Minna, Nigeria', '{p}briefing now', '{p}briefing hide weather', '{p}briefing off'],
      run: async (sock, m, args) => common('briefing', 'DAILY BRIEFING', sock, m, args, {
        help: `${P()}briefing on [time] [where]\n${P()}briefing off | now | time 7:30am | to <where>\n${P()}briefing city <name>   (for the weather)\n${P()}briefing show|hide weather|today|birthdays|quote\n${WHERE_HELP}`,
        status: (c) => [` ${S.bullet} weather  ${c.city ? auto.cityLabel(c.city) : `not set (${P()}briefing city <name>)`}`, ` ${S.bullet} sections ${auto.SECTIONS.map((s) => `${s}:${(c.sections || {})[s] === false ? 'off' : 'on'}`).join('  ')}`],
        now: async (s, mm) => { const text = await auto.buildBriefing({}); await mm.reply(text); },
        other: async (s, mm, a, c) => {
          const sub = a[0].toLowerCase();
          if (sub === 'city') {
            const q = rawArgs(mm, a).replace(/^\S+\s*/, '').trim();
            if (!q) return mm.reply(`Usage: ${P()}briefing city <name>\nExample: ${P()}briefing city Minna, Nigeria`);
            let city;
            try { city = await auto.geocode(q); } catch { return mm.reply('I could not reach the weather service right now. Try again in a minute.'); }
            if (!city) return mm.reply(`I could not find "${q}". Try the city name and country, like Minna, Nigeria.`);
            c.city = city; sched.save();
            return mm.reply(`Weather set to ${auto.cityLabel(city)}.\nWrong place? Send the city again with its country.`);
          }
          if (sub === 'show' || sub === 'hide') {
            const sec = (a[1] || '').toLowerCase();
            if (!auto.SECTIONS.includes(sec)) return mm.reply(`Sections: ${auto.SECTIONS.join(', ')}`);
            (c.sections ||= {})[sec] = sub === 'show'; sched.save();
            return mm.reply(`${sec} is now ${sub === 'show' ? 'shown' : 'hidden'} in the briefing.`);
          }
          return mm.reply(`Unknown option.\n${P()}briefing`);
        },
      }),
    }),

    cmd({
      commands: ['birthday', 'bday'], description: 'Birthday reminders (and optional automatic wishes)',
      usage: '{p}birthday add <name> <date> [number] [| wish] | list | next | del <name> | time <t> | ahead <days>',
      examples: ['{p}birthday add Ada 14/03', '{p}birthday add Tunde 2 may 2003 2348012345678 | Happy birthday Tunde!', '{p}birthday list', '{p}birthday del Ada', '{p}birthday ahead 2'],
      run: async (sock, m, args) => {
        const b = auto.cfg().birthdays;
        const sub = (args[0] || '').toLowerCase();
        const zone = sched.tz();
        const job = auto.dailyJob('birthday');
        const sorted = () => b.items.map((it) => ({ it, nb: auto.nextBirthday(it, Date.now(), zone) })).filter((x) => x.nb).sort((a, c) => a.nb.days - c.nb.days);
        const help = `${P()}birthday add <name> <date> [number] [| wish]\n${P()}birthday list | next | del <name> | time 8am | ahead <days>\nDates are day first: 14/03, 14 Mar, 14 Mar 2003 (a year shows the age).\nGive a number and a wish and I send it to them on the day. Without those I only remind you.`;
        if (!sub) return m.reply([S.head('BIRTHDAYS'), ` ${S.bullet} saved   ${b.items.length}`, ` ${S.bullet} reminder ${job ? `daily at ${String(job.rule.h).padStart(2, '0')}:${String(job.rule.mi).padStart(2, '0')}` : 'starts with your first birthday'}`, ` ${S.bullet} heads-up ${b.ahead ? `${b.ahead} day${b.ahead > 1 ? 's' : ''} before` : 'off'}`, '', help].join('\n'));

        if (sub === 'add') {
          const raw = rawArgs(m, args).replace(/^\S+\s*/, '');
          const [main, ...wishParts] = raw.split('|');
          const wish = wishParts.join('|').trim();
          const words = main.trim().split(/\s+/);
          let dt = null, at = -1;
          for (let i = 1; i < words.length && !dt; i++) { const d = T.takeDate(words.slice(i).join(' ')); if (d) { dt = d; at = i; } }
          if (!dt) return m.reply(`I could not find the date. Example: ${P()}birthday add Ada 14/03`);
          const name = words.slice(0, at).join(' ').trim();
          const tail = words.slice(at).join(' ').slice(dt.len).trim();
          const num = (/\+?\d[\d\s-]{6,17}\d/.exec(tail) || [''])[0].replace(/\D/g, '');
          if (!name) return m.reply(`Who is it? Example: ${P()}birthday add Ada 14/03`);
          if (wish && !num) return m.reply('A wish needs a number to send it to. Add the number before the |, or drop the wish and I will only remind you.');
          if (b.items.length >= 300) return m.reply('That is a lot of birthdays (300 is the limit).');
          const existing = b.items.find((x) => x.name.toLowerCase() === name.toLowerCase());
          const item = { id: existing ? existing.id : `B${Date.now().toString(36).slice(-4).toUpperCase()}`, name, d: dt.d, mo: dt.mo, y: dt.y || null, number: num || null, wish: wish || null };
          if (existing) Object.assign(existing, item); else b.items.push(item);
          if (!job) auto.setDaily('birthday', ...auto.DEFAULT_TIME.birthday);
          sched.save();
          const nb = auto.nextBirthday(item, Date.now(), zone);
          return m.reply(`${existing ? 'Updated' : 'Saved'}: ${name}, ${item.d} ${T.MONTH_NAMES[item.mo - 1]}${item.y ? ` ${item.y}` : ''}${num ? `, +${num}` : ''}\n${nb.days === 0 ? 'That is today!' : `Next one in ${nb.days} day${nb.days === 1 ? '' : 's'}.`}${wish ? '\nI will send your wish on the day.' : ''}`);
        }
        if (sub === 'list' || sub === 'next') {
          if (!b.items.length) return m.reply(`No birthdays saved. Add one: ${P()}birthday add Ada 14/03`);
          const rows = sub === 'next' ? sorted().slice(0, 3) : sorted();
          return m.reply([S.head(sub === 'next' ? 'NEXT UP' : 'BIRTHDAYS'), ...rows.map((x) => ` ${S.bullet} ${x.it.name}  ${x.it.d} ${T.MONTH_NAMES[x.it.mo - 1]}  ${x.nb.days === 0 ? 'today' : `in ${x.nb.days}d`}${x.nb.turns ? `  (turns ${x.nb.turns})` : ''}${x.it.wish ? '  [wish]' : ''}`)].join('\n'));
        }
        if (sub === 'del' || sub === 'remove') {
          const q = args.slice(1).join(' ').toLowerCase();
          const i = b.items.findIndex((x) => x.name.toLowerCase() === q || x.id.toLowerCase() === q);
          if (!q || i < 0) return m.reply(`I could not find that name. See ${P()}birthday list`);
          const [gone] = b.items.splice(i, 1); sched.save();
          return m.reply(`Removed ${gone.name}.`);
        }
        if (sub === 'time') {
          const k = T.parseClock(args[1]);
          if (!k) return m.reply(`Usage: ${P()}birthday time 8am`);
          const j = auto.setDaily('birthday', k.h, k.mi);
          return m.reply(`Birthday check is now daily at ${String(k.h).padStart(2, '0')}:${String(k.mi).padStart(2, '0')}.\nNext: ${T.fmt(j.next, zone)}`);
        }
        if (sub === 'ahead') {
          const n = parseInt(args[1], 10);
          if (!(n >= 0 && n <= 14)) return m.reply(`Usage: ${P()}birthday ahead <0-14>  (0 = only on the day)`);
          b.ahead = n; sched.save();
          return m.reply(n ? `I will warn you ${n} day${n > 1 ? 's' : ''} before as well.` : 'Heads-up reminders are off. You still get one on the day.');
        }
        return m.reply(help);
      },
    }),
  ];
}
