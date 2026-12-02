'use strict';
/**
 * Natural time phrases for reminders and schedules, with no dependencies.
 *
 *   once        in 10m · in 1h30m · in half an hour · today 5pm · tonight · tomorrow 8am · tomorrow morning
 *               friday 3pm · next monday 9:30 · on 25 dec 9am · 25/12 18:00 · 2026-12-25 09:00 · at 18:30 · 7pm
 *   recurring   every 2 hours · every 30 min · daily 7am · every day at 07:00 · weekdays 8am · weekends 10am
 *               every monday 9am · every mon, wed and fri 6:30pm · monthly on the 5th 9am · yearly 14 mar
 *
 * Dates are day-first (25/12). A bare hour needs "at" or am/pm ("at 5", "5pm"), so "tomorrow 5 apples" stays text.
 * When a day is given without a time, 09:00 is used and the result says so (defaulted: true).
 */

const DAY = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = { jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const UNIT_MS = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
const UNIT = '(?:seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)';
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const unitKey = (u) => { const c = String(u)[0].toLowerCase(); return c === 's' ? 's' : c === 'm' ? 'm' : c === 'h' ? 'h' : c === 'd' ? 'd' : 'w'; };
const MIN_RECURRING_MS = 5 * 60000;   // protects the number from WhatsApp spam limits

// ───────────────────────────── time zones (Intl only) ─────────────────────────────
const dtfCache = new Map();
function dtf(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
    dtfCache.set(tz, f);
  }
  return f;
}
function validTz(tz) { try { dtf(tz); return true; } catch { return false; } }
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of a timestamp in a zone. */
function parts(ts, tz) {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(ts))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: (+o.hour) % 24, mi: +o.minute, s: +o.second, dow: DOW[o.weekday] };
}
/** Wall-clock time in a zone -> UTC timestamp (handles daylight saving). */
function zoned(y, mo, d, h, mi, tz) {
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 4; i++) {
    const p = parts(guess, tz);
    const diff = want - Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
    if (!diff) break;
    guess += diff;
  }
  return guess;
}
const daysInMonth = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate();
function addDays(y, mo, d, n) { const t = new Date(Date.UTC(y, mo - 1, d + n)); return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() }; }
const dowOf = (y, mo, d) => new Date(Date.UTC(y, mo - 1, d)).getUTCDay();

// ───────────────────────────── small readers ─────────────────────────────
/** A clock time at the start of s: "18:30", "6pm", "6:30 pm", "noon", "at 5". Returns { h, mi, len } or null. */
function takeTime(s) {
  let m;
  if ((m = /^\s*(?:(?:at|@)\s*)?(noon|midnight)(?![a-z])/i.exec(s))) return { h: /noon/i.test(m[1]) ? 12 : 0, mi: 0, len: m[0].length };
  if ((m = /^\s*(?:(?:at|@)\s*)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?![a-z])/i.exec(s))) {
    const h = +m[1], mi = m[2] ? +m[2] : 0;
    if (h < 1 || h > 12 || mi > 59) return null;
    return { h: (h % 12) + (/p/i.test(m[3]) ? 12 : 0), mi, len: m[0].length };
  }
  if ((m = /^\s*(?:(?:at|@)\s*)?(\d{1,2}):(\d{2})(?![\d:a-z])/i.exec(s))) {
    const h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return null;
    return { h, mi, len: m[0].length };
  }
  if ((m = /^\s*(?:at|@)\s*(\d{1,2})(?![\d:a-z])/i.exec(s))) {
    const h = +m[1];
    if (h > 23) return null;
    return { h, mi: 0, len: m[0].length };
  }
  return null;
}
const PART_OF_DAY = { morning: [8, 0], afternoon: [14, 0], evening: [18, 0], night: [21, 0] };
function takePartOfDay(s) {
  const m = /^\s*(?:in\s+the\s+|at\s+)?(morning|afternoon|evening|night)(?![a-z])/i.exec(s);
  return m ? { h: PART_OF_DAY[m[1].toLowerCase()][0], mi: PART_OF_DAY[m[1].toLowerCase()][1], len: m[0].length } : null;
}
function takeAnyTime(s) { return takeTime(s) || takePartOfDay(s); }

/** A calendar date at the start of s (day first). Returns { d, mo, y|null, len } or null. */
function takeDate(s, { namedOnly = false } = {}) {
  let m;
  const ok = (d, mo) => mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(2024, mo);   // 2024 is a leap year: allows 29 Feb
  const year = (v) => (v === undefined ? null : +v < 100 ? 2000 + +v : +v);
  if (!namedOnly) {
    if ((m = /^\s*(?:on\s+)?(\d{4})-(\d{1,2})-(\d{1,2})(?![\d/-])/i.exec(s)) && ok(+m[3], +m[2]) && +m[1] >= 1900 && +m[1] <= 2100) return { d: +m[3], mo: +m[2], y: +m[1], len: m[0].length };
    if ((m = /^\s*(?:on\s+)?(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?(?![\d/-])/i.exec(s)) && ok(+m[1], +m[2])) return { d: +m[1], mo: +m[2], y: year(m[3]), len: m[0].length };
  }
  if ((m = new RegExp(`^\\s*(?:on\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}(?![a-z])(?:,?\\s+((?:19|20)\\d{2})(?!\\d))?`, 'i').exec(s))) {
    const mo = MONTH[m[2].toLowerCase()];
    if (ok(+m[1], mo)) return { d: +m[1], mo, y: year(m[3]), len: m[0].length };
  }
  if ((m = new RegExp(`^\\s*(?:on\\s+)?${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:a-z])(?:,?\\s+((?:19|20)\\d{2})(?!\\d))?`, 'i').exec(s))) {
    const mo = MONTH[m[1].toLowerCase()];
    if (ok(+m[2], mo)) return { d: +m[2], mo, y: year(m[3]), len: m[0].length };
  }
  return null;
}

/** Just a clock time, for settings like ".motivate time 7am": "07:00", "7am", "7:30pm", "19". Returns { h, mi } or null. */
function parseClock(str) {
  const s = String(str || '').trim();
  const t = takeTime(s);
  if (t && t.len >= s.length) return { h: t.h, mi: t.mi };
  const m = /^(\d{1,2})$/.exec(s);
  if (m && +m[1] <= 23) return { h: +m[1], mi: 0 };
  return null;
}

// ───────────────────────────── recurrence ─────────────────────────────
/** Next run strictly after `after` (a UTC timestamp). Interval rules just add the step. */
function nextRun(rule, after, tz) {
  const p = parts(after, tz);
  switch (rule.t) {
    case 'interval': return after + rule.ms;
    case 'daily':
    case 'weekly':
      for (let i = 0; i <= 8; i++) {
        const dd = addDays(p.y, p.mo, p.d, i);
        if (rule.t === 'weekly' && !rule.days.includes(dowOf(dd.y, dd.mo, dd.d))) continue;
        const ts = zoned(dd.y, dd.mo, dd.d, rule.h, rule.mi, tz);
        if (ts > after) return ts;
      }
      return null;
    case 'monthly':
      for (let i = 0; i <= 14; i++) {
        const y = p.y + Math.floor((p.mo - 1 + i) / 12), mo = ((p.mo - 1 + i) % 12) + 1;
        const ts = zoned(y, mo, Math.min(rule.d, daysInMonth(y, mo)), rule.h, rule.mi, tz);
        if (ts > after) return ts;
      }
      return null;
    case 'yearly':
      for (let i = 0; i <= 9; i++) {
        const y = p.y + i;
        const ts = zoned(y, rule.mo, Math.min(rule.d, daysInMonth(y, rule.mo)), rule.h, rule.mi, tz);
        if (ts > after) return ts;
      }
      return null;
    default: return null;
  }
}
/** The run after `from` that is also in the future (skips occurrences missed while the bot was off). */
function advance(rule, from, now, tz) {
  if (rule.t === 'interval') return from + rule.ms * Math.max(1, Math.floor((now - from) / rule.ms) + 1);
  return nextRun(rule, Math.max(from, now), tz);
}

// ───────────────────────────── formatting ─────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;
const hhmm = (h, mi) => `${pad(h)}:${pad(mi)}`;
/** "Tue 1 Dec 2026, 07:30" */
function fmt(ts, tz) { const p = parts(ts, tz); return `${DAY_NAMES[p.dow]} ${p.d} ${MONTH_NAMES[p.mo - 1]} ${p.y}, ${hhmm(p.h, p.mi)}`; }
function fmtTime(ts, tz) { const p = parts(ts, tz); return hhmm(p.h, p.mi); }
/** "2d 3h", "45m", "30s" */
function fmtRel(ms) {
  const a = Math.round(Math.abs(ms) / 1000) * 1000;      // round to the second so "in 10m" never reads "9m"
  if (a < 1000) return 'now';
  const d = Math.floor(a / 86400000), h = Math.floor((a % 86400000) / 3600000), mi = Math.floor((a % 3600000) / 60000), s = Math.floor((a % 60000) / 1000);
  if (d) return `${d}d${h ? ` ${h}h` : ''}`;
  if (h) return `${h}h${mi ? ` ${mi}m` : ''}`;
  if (mi) return `${mi}m`;
  return `${s}s`;
}
function describe(rule) {
  if (!rule) return 'once';
  const at = rule.h === undefined ? '' : ` at ${hhmm(rule.h, rule.mi)}`;
  switch (rule.t) {
    case 'interval': {
      const ms = rule.ms;
      const [n, u] = ms % 604800000 === 0 ? [ms / 604800000, 'week'] : ms % 86400000 === 0 ? [ms / 86400000, 'day'] : ms % 3600000 === 0 ? [ms / 3600000, 'hour'] : [ms / 60000, 'minute'];
      return `every ${n === 1 ? '' : `${+n.toFixed(2)} `}${u}${n === 1 ? '' : 's'}`;
    }
    case 'daily': return `every day${at}`;
    case 'weekly': {
      const k = [...rule.days].sort((a, b) => a - b).join('');
      if (k === '12345') return `every weekday${at}`;
      if (k === '06') return `every weekend${at}`;
      return `every ${[...rule.days].sort((a, b) => a - b).map((d) => DAY_NAMES[d]).join(', ')}${at}`;
    }
    case 'monthly': return `monthly on the ${ordinal(rule.d)}${at}`;
    case 'yearly': return `every year on ${rule.d} ${MONTH_NAMES[rule.mo - 1]}${at}`;
    default: return 'repeating';
  }
}

// ───────────────────────────── the parser ─────────────────────────────
const fail = (error) => ({ ok: false, error });

/** Reads a time phrase at the start of `input`. Returns { ok, once, first, rule, len, defaulted } or { ok: false, error }. */
function parseWhen(input, now, tz) {
  const s = String(input || '');
  let pos = /^\s*/.exec(s)[0].length;
  const cur = () => s.slice(pos);
  const eat = (re) => { const m = re.exec(cur()); if (m) pos += m[0].length; return m; };
  let defaulted = false;
  const time = (dflt) => {
    const t = takeAnyTime(cur());
    if (t) { pos += t.len; return t; }
    defaulted = true;
    return { h: dflt[0], mi: dflt[1] };
  };
  const recurring = (rule) => {
    const first = nextRun(rule, now, tz);
    return first ? { ok: true, once: false, first, rule, len: pos, defaulted } : fail('I could not work out the next date for that.');
  };

  if (!cur().trim()) return fail('Tell me when.');

  // ---- recurring ----
  if (eat(/^(?:every\s*day|everyday|daily|each\s+day)(?![a-z])/i)) { const t = time([9, 0]); return recurring({ t: 'daily', h: t.h, mi: t.mi }); }
  if (eat(/^(?:every\s+)?weekdays?(?![a-z])/i)) { const t = time([9, 0]); return recurring({ t: 'weekly', days: [1, 2, 3, 4, 5], h: t.h, mi: t.mi }); }
  if (eat(/^(?:every\s+)?weekends?(?![a-z])/i)) { const t = time([9, 0]); return recurring({ t: 'weekly', days: [0, 6], h: t.h, mi: t.mi }); }
  {
    const save = pos;
    if (eat(/^every\s+/i)) {
      const days = [];
      for (;;) {
        const w = /^([a-z]+)(?![a-z])/i.exec(cur());
        if (!w || DAY[w[1].toLowerCase()] === undefined) break;
        pos += w[0].length; days.push(DAY[w[1].toLowerCase()]);
        if (!eat(/^\s*(?:,|and|&)\s*/i)) break;
      }
      if (days.length) { const t = time([9, 0]); return recurring({ t: 'weekly', days: [...new Set(days)], h: t.h, mi: t.mi }); }
      pos = save;
    }
  }
  {
    const m = eat(/^(?:monthly|every\s+month)(?![a-z])\s*(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?![a-z\d])/i);
    if (m) { const d = +m[1]; if (d < 1 || d > 31) return fail('A month day is 1 to 31.'); const t = time([9, 0]); return recurring({ t: 'monthly', d, h: t.h, mi: t.mi }); }
    if (/^\s*(?:monthly|every\s+month)(?![a-z])/i.test(cur())) return fail('Which day of the month? Example: monthly on the 5th 9am');
  }
  {
    const save = pos;
    if (eat(/^(?:yearly|annually|every\s+year)(?![a-z])\s*(?:on\s+)?/i)) {
      const dt = takeDate(cur());
      if (!dt) return fail('Which date? Example: yearly 14 Mar 9am');
      pos += dt.len; const t = time([9, 0]);
      return recurring({ t: 'yearly', d: dt.d, mo: dt.mo, h: t.h, mi: t.mi });
    }
    if (eat(/^every\s+/i)) {
      const dt = takeDate(cur(), { namedOnly: true });
      if (dt) { pos += dt.len; const t = time([9, 0]); return recurring({ t: 'yearly', d: dt.d, mo: dt.mo, h: t.h, mi: t.mi }); }
      pos = save;
    }
  }
  {
    const m = eat(new RegExp(`^(?:every|each)\\s+(?:(\\d+(?:\\.\\d+)?|an?|other)\\s*)?(${UNIT})(?![a-z])`, 'i'));
    if (m) {
      const n = !m[1] ? 1 : /^other$/i.test(m[1]) ? 2 : /^an?$/i.test(m[1]) ? 1 : parseFloat(m[1]);
      const u = unitKey(m[2]);
      if (u === 's') return fail('Repeating reminders need at least 5 minutes between them.');
      const ms = Math.round(n * UNIT_MS[u]);
      if (!(ms >= MIN_RECURRING_MS)) return fail('Repeating reminders need at least 5 minutes between them.');
      return { ok: true, once: false, first: now + ms, rule: { t: 'interval', ms }, len: pos, defaulted: false };
    }
    if (/^\s*(?:every|each)(?![a-z])/i.test(cur())) return fail('I could not read that repeat. Try: every day 7am, every monday 9am, every 2 hours.');
  }

  // ---- once ----
  if (eat(/^in\s+/i)) {
    let total = 0, chunks = 0;
    for (;;) {
      const m = eat(new RegExp(`^\\s*(?:(?:and|,)\\s*)?(?:(\\d+(?:\\.\\d+)?)|(an?)|(half\\s+an?))\\s*(${UNIT})(?![a-z])`, 'i'));
      if (!m) break;
      total += (m[1] ? parseFloat(m[1]) : m[3] ? 0.5 : 1) * UNIT_MS[unitKey(m[4])];
      chunks++;
    }
    if (!chunks) return fail('I could not read that duration. Examples: in 10m, in 2 hours, in 1h30m, in 3 days.');
    total = Math.round(total);
    if (total < 1000) return fail('That is too soon.');
    return { ok: true, once: true, first: now + total, rule: null, len: pos, defaulted: false };
  }

  const base = parts(now, tz);
  const at = (dd, t) => zoned(dd.y, dd.mo, dd.d, t.h, t.mi, tz);
  const done = (first) => ({ ok: true, once: true, first, rule: null, len: pos, defaulted });

  {
    const m = eat(/^(today|tonight|tomorrow|tmrw|tmr)(?![a-z])/i);
    if (m) {
      const w = m[1].toLowerCase();
      const dd = addDays(base.y, base.mo, base.d, w === 'today' || w === 'tonight' ? 0 : 1);
      const t = time(w === 'tonight' ? [20, 0] : [9, 0]);
      const first = at(dd, t);
      if (first <= now) return fail(`That time has already passed today (${hhmm(t.h, t.mi)}). Try "tomorrow ${hhmm(t.h, t.mi)}".`);
      return done(first);
    }
  }
  {
    const m = eat(/^(next\s+)?([a-z]+)(?![a-z])/i);
    if (m && DAY[m[2].toLowerCase()] !== undefined) {
      const target = DAY[m[2].toLowerCase()];
      const t = time([9, 0]);
      let diff = (target - base.dow + 7) % 7;
      if (diff === 0) diff = m[1] || at(addDays(base.y, base.mo, base.d, 0), t) <= now ? 7 : 0;
      return done(at(addDays(base.y, base.mo, base.d, diff), t));
    }
    if (m) pos -= m[0].length;
  }
  {
    const dt = takeDate(cur());
    if (dt) {
      pos += dt.len;
      const t = time([9, 0]);
      let y = dt.y || base.y;
      let first = zoned(y, dt.mo, Math.min(dt.d, daysInMonth(y, dt.mo)), t.h, t.mi, tz);
      if (first <= now) {
        if (dt.y) return fail('That date is in the past.');
        y += 1; first = zoned(y, dt.mo, Math.min(dt.d, daysInMonth(y, dt.mo)), t.h, t.mi, tz);
      }
      return done(first);
    }
  }
  {
    const t = takeTime(cur());
    if (t) {
      pos += t.len;
      let first = at({ y: base.y, mo: base.mo, d: base.d }, t);
      if (first <= now) first = at(addDays(base.y, base.mo, base.d, 1), t);
      return done(first);
    }
  }
  return fail('I could not find a time. Try: in 10m, tomorrow 8am, friday 3pm, 25 dec 9am, every day 7am.');
}

/** Reads the time phrase at the start, returns the rest as the message text. */
function parse(input, { now = Date.now(), tz = 'UTC' } = {}) {
  const src = String(input || '');
  const r = parseWhen(src, now, tz);
  if (!r.ok) return r;
  const rest = src.slice(r.len).replace(/^[\s,:;\u2013-]+/, '').replace(/^(?:to|that)\s+(?=\S)/i, '').trim();
  return { ...r, rest };
}
/** The whole text must be a time phrase (used before a "|" separator). */
function parseExact(input, { now = Date.now(), tz = 'UTC' } = {}) {
  const src = String(input || '');
  const r = parseWhen(src, now, tz);
  if (!r.ok) return r;
  const left = src.slice(r.len).trim();
  if (left) return fail(`I could not read "${left}" as part of the time.`);
  return r;
}

module.exports = { parse, parseExact, parseClock, takeTime, takeDate, nextRun, advance, describe, fmt, fmtTime, fmtRel, parts, zoned, validTz, daysInMonth, addDays, dowOf, DAY_NAMES, MONTH_NAMES, MIN_RECURRING_MS };
