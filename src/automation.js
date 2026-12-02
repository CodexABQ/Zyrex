'use strict';
/**
 * What the scheduler actually does when a job is due: reminders, scheduled messages, scheduled commands,
 * the daily motivation, the daily briefing and birthday reminders. Everything here is free:
 * weather comes from Open-Meteo (no key), quotes are built in.
 */
const config = require('./config');
const S = require('./style');
const T = require('./timeparse');
const sched = require('./scheduler');
const quotes = require('./quotes');
const http = require('./http');
const identity = require('./identity');

const IDS = { motivate: 'MOTIV', briefing: 'BRIEF', birthday: 'BDAY' };
const DEFAULT_TIME = { motivate: [7, 0], briefing: [7, 30], birthday: [8, 0] };
const SECTIONS = ['weather', 'today', 'birthdays', 'quote'];

/** Settings for the daily features, kept next to the jobs. */
function cfg() {
  const c = sched.state().cfg;
  c.motivate ||= { target: 'me', label: 'your DM', custom: [], used: [] };
  c.briefing ||= { target: 'me', label: 'your DM', city: null, sections: { weather: true, today: true, birthdays: true, quote: true } };
  c.birthdays ||= { items: [], ahead: 1 };
  return c;
}

// ───────────────────────────── where messages go ─────────────────────────────
const ownJid = (sock) => (sock && sock.user && sock.user.id ? `${identity.digits(sock.user.id)}@s.whatsapp.net` : null);
/** "me": the owner's own chat (the bot's own number when it runs on the owner's phone). */
const ownerChat = (sock) => (config.OWNER[0] ? `${config.OWNER[0]}@s.whatsapp.net` : ownJid(sock));
const destination = (sock, stored) => (!stored || stored === 'me' ? ownerChat(sock) : stored);

/**
 * here · me · a number · a full jid · g:<part of a group name>
 * Returns { jid, stored, label } or { error }.  `stored` is what to keep ("me" stays "me").
 */
async function resolveTarget(sock, chat, text) {
  const s = String(text || '').trim();
  if (!s || /^(here|this)$/i.test(s)) return { jid: chat, stored: chat, label: 'this chat' };
  if (/^(me|dm|owner)$/i.test(s)) return { jid: ownerChat(sock), stored: 'me', label: 'your DM' };
  const d = s.replace(/[+\s-]/g, '');
  if (/^\d{7,15}$/.test(d)) return { jid: `${d}@s.whatsapp.net`, stored: `${d}@s.whatsapp.net`, label: `+${d}` };
  if (/^[\w.-]+@(s\.whatsapp\.net|g\.us)$/.test(s)) return { jid: s, stored: s, label: s.endsWith('@g.us') ? 'that group' : s };
  const g = /^g(?:roup)?:\s*(.+)$/i.exec(s);
  if (g) {
    let all;
    try { all = Object.values(await sock.groupFetchAllParticipating()); } catch { return { error: 'I could not read my group list right now. Try again in a moment.' }; }
    const q = g[1].trim().toLowerCase();
    let hits = all.filter((x) => String(x.subject || '').toLowerCase() === q);
    if (!hits.length) hits = all.filter((x) => String(x.subject || '').toLowerCase().includes(q));
    if (!hits.length) return { error: `I am not in a group matching "${g[1].trim()}".` };
    if (hits.length > 1) return { error: `More than one group matches "${g[1].trim()}": ${hits.slice(0, 5).map((x) => x.subject).join(', ')}. Be more specific.` };
    return { jid: hits[0].id, stored: hits[0].id, label: hits[0].subject };
  }
  return { error: `I do not know where "${s}" is. Use here, me, a phone number, or g:<group name>.` };
}

// ───────────────────────────── weather (Open-Meteo, free, no key) ─────────────────────────────
const WMO = [[0, 'Clear sky'], [1, 'Mostly clear'], [2, 'Partly cloudy'], [3, 'Overcast'], [45, 'Fog'], [48, 'Fog'], [51, 'Light drizzle'], [53, 'Drizzle'], [55, 'Heavy drizzle'], [56, 'Freezing drizzle'], [57, 'Freezing drizzle'], [61, 'Light rain'], [63, 'Rain'], [65, 'Heavy rain'], [66, 'Freezing rain'], [67, 'Freezing rain'], [71, 'Light snow'], [73, 'Snow'], [75, 'Heavy snow'], [77, 'Snow grains'], [80, 'Light showers'], [81, 'Showers'], [82, 'Heavy showers'], [85, 'Snow showers'], [86, 'Snow showers'], [95, 'Thunderstorm'], [96, 'Thunderstorm with hail'], [99, 'Thunderstorm with hail']];
const weatherWord = (code) => (WMO.find(([c]) => c === code) || [0, 'Mixed conditions'])[1];

async function geocode(query) {
  const [name, ...qual] = String(query).split(',').map((x) => x.trim()).filter(Boolean);
  if (!name) return null;
  const j = await http.getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json`);
  let hits = j.results || [];
  if (qual.length) {
    const q = qual.join(' ').toLowerCase();
    const f = hits.filter((h) => `${h.admin1 || ''} ${h.country || ''} ${h.country_code || ''}`.toLowerCase().includes(q));
    if (f.length) hits = f;
  }
  const h = hits[0];
  return h ? { name: h.name, admin1: h.admin1 || '', country: h.country || '', lat: h.latitude, lon: h.longitude } : null;
}
const cityLabel = (c) => [c.name, c.admin1, c.country].filter((x, i, a) => x && a.indexOf(x) === i).join(', ');

async function weatherFor(city) {
  const j = await http.getJson(`https://api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1`);
  const d = j.daily || {};
  if (!d.temperature_2m_max) throw new Error('no forecast');
  return { code: d.weather_code && d.weather_code[0], max: Math.round(d.temperature_2m_max[0]), min: Math.round(d.temperature_2m_min[0]), rain: d.precipitation_probability_max ? d.precipitation_probability_max[0] : null };
}

// ───────────────────────────── birthdays ─────────────────────────────
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/** Days until the next birthday (0 = today) and the age they turn. 29 Feb is celebrated on 28 Feb in common years. */
function nextBirthday(item, now, zone) {
  const p = T.parts(now, zone);
  const today = Date.UTC(p.y, p.mo - 1, p.d);
  for (const y of [p.y, p.y + 1]) {
    const d = item.mo === 2 && item.d === 29 && !isLeap(y) ? 28 : item.d;
    const days = Math.round((Date.UTC(y, item.mo - 1, d) - today) / 86400000);
    if (days >= 0) return { days, turns: item.y ? y - item.y : null };
  }
  return null;
}
const dayLabel = (n) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`);
const bdayLine = (item, nb) => `${dayLabel(nb.days)}: ${item.name}${nb.turns ? ` (turns ${nb.turns})` : ''}`;

// ───────────────────────────── briefing ─────────────────────────────
async function buildBriefing({ now = Date.now(), zone = sched.tz() } = {}) {
  const c = cfg().briefing;
  const sec = { weather: true, today: true, birthdays: true, quote: true, ...(c.sections || {}) };
  const p = T.parts(now, zone);
  const long = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(now));
  const greet = p.h < 12 ? 'GOOD MORNING' : p.h < 17 ? 'GOOD AFTERNOON' : 'GOOD EVENING';
  const out = [S.head(greet), long];

  if (sec.weather && c.city) {
    try {
      const w = await weatherFor(c.city);
      out.push('', `${S.bullet} ${c.city.name}: ${w.max}/${w.min} C, ${weatherWord(w.code)}${w.rain != null ? `, rain ${w.rain}%` : ''}`);
    } catch { /* no network: leave the weather out rather than fail the briefing */ }
  }
  if (sec.today) {
    const endOfDay = T.zoned(...Object.values(T.addDays(p.y, p.mo, p.d, 1)), 0, 0, zone) - 1;
    const items = sched.list(['remind', 'message', 'task']).filter((j) => !j.paused && j.next >= now && j.next <= endOfDay);
    if (items.length) {
      out.push('', S.head('TODAY'));
      for (const j of items.slice(0, 8)) out.push(` ${S.bullet} ${T.fmtTime(j.next, zone)}  ${j.kind === 'task' ? `${config.PREFIX}${j.text}` : j.kind === 'message' ? `message: ${j.text.split('\n')[0].slice(0, 50)}` : j.text.split('\n')[0].slice(0, 70)}`);
      if (items.length > 8) out.push(`   and ${items.length - 8} more`);
    }
  }
  if (sec.birthdays) {
    const near = cfg().birthdays.items.map((it) => ({ it, nb: nextBirthday(it, now, zone) })).filter((x) => x.nb && x.nb.days <= 7).sort((a, b) => a.nb.days - b.nb.days);
    if (near.length) { out.push('', S.head('BIRTHDAYS')); for (const x of near) out.push(` ${S.bullet} ${bdayLine(x.it, x.nb)}`); }
  }
  if (sec.quote) { const m = cfg().motivate; out.push('', quotes.pick(m)); sched.save(); }
  return out.join('\n');
}

// ───────────────────────────── executors ─────────────────────────────
const isGroup = (jid) => /@g\.us$/.test(jid || '');

function register() {
  sched.register('remind', async (job, { sock, late, scheduledFor, tz }) => {
    const mention = isGroup(job.chat) && job.byJid;
    const lines = [`${S.head('REMINDER')}${mention ? `  @${identity.digits(job.byJid)}` : ''}`, job.text];
    if (late > 120000) lines.push('', `(was due ${T.fmt(scheduledFor, tz)}; I was offline)`);
    if (job.rule) lines.push('', `repeats ${T.describe(job.rule)}  ${S.bullet}  ${job.id}`);
    await sock.sendMessage(job.chat, mention ? { text: lines.join('\n'), mentions: [job.byJid] } : { text: lines.join('\n') });
  }, { maxLateMs: 3600000 });

  sched.register('message', async (job, { sock }) => { await sock.sendMessage(job.chat, { text: job.text }); }, { maxLateMs: 3600000 });

  sched.register('task', async (job, { sock }) => {
    const core = require('./core');                       // loaded late: core loads the plugins that load this file
    const me = ownJid(sock);
    const raw = {
      key: { remoteJid: job.chat, fromMe: true, id: `ZXJOB${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, participant: isGroup(job.chat) ? me : undefined },
      message: { conversation: `${config.PREFIX}${job.text}` }, pushName: 'scheduler', _scheduled: true,
    };
    await core.handle(sock, raw);
  }, { maxLateMs: 3600000 });

  sched.register('motivate', async (job, { sock }) => { await sendMotivation(sock); }, { maxLateMs: 3 * 3600000 });
  sched.register('briefing', async (job, { sock, now, tz }) => { await sendBriefing(sock, now, tz); }, { maxLateMs: 3 * 3600000 });
  sched.register('birthday', async (job, { sock, now, tz }) => { await runBirthdays(sock, now, tz); }, { maxLateMs: 18 * 3600000 });
}

async function sendMotivation(sock) {
  const c = cfg().motivate;
  const q = quotes.pick(c);
  sched.save();
  await sock.sendMessage(destination(sock, c.target), { text: `${S.head('DAILY MOTIVATION')}\n${q}` });
}
async function sendBriefing(sock, now = Date.now(), zone = sched.tz()) {
  const text = await buildBriefing({ now, zone });
  await sock.sendMessage(destination(sock, cfg().briefing.target), { text });
}
async function runBirthdays(sock, now = Date.now(), zone = sched.tz()) {
  const b = cfg().birthdays;
  const lines = [];
  for (const it of b.items) {
    const nb = nextBirthday(it, now, zone);
    if (!nb) continue;
    if (nb.days === 0 || (b.ahead > 0 && nb.days === b.ahead)) lines.push(bdayLine(it, nb));
    if (nb.days === 0 && it.number && it.wish) {                 // only when you gave a number AND a wish text
      try { await sock.sendMessage(`${it.number}@s.whatsapp.net`, { text: it.wish }); lines.push(`   (sent your wish to +${it.number})`); }
      catch { lines.push(`   (could not send your wish to +${it.number})`); }
    }
  }
  if (lines.length) await sock.sendMessage(ownerChat(sock), { text: `${S.head('BIRTHDAYS')}\n${lines.join('\n')}` });
}

/** Creates or updates one of the daily jobs. */
function setDaily(kind, h, mi) {
  const rule = { t: 'daily', h, mi };
  const first = T.nextRun(rule, Date.now(), sched.tz());
  let job = sched.get(IDS[kind]);
  if (job) { job.rule = rule; job.next = first; job.paused = false; job.tz = sched.tz(); sched.save(); }
  else job = sched.add({ id: IDS[kind], kind, system: true, first, rule });
  return job;
}
const dailyJob = (kind) => sched.get(IDS[kind]);

register();

module.exports = {
  cfg, IDS, DEFAULT_TIME, SECTIONS, ownerChat, destination, resolveTarget, geocode, cityLabel, weatherFor, weatherWord,
  nextBirthday, bdayLine, buildBriefing, sendMotivation, sendBriefing, runBirthdays, setDaily, dailyJob, isLeap,
};
