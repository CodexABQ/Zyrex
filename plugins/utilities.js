'use strict';
/** Calculator, unit conversion, currency, world time, countdowns and small helpers. All free, most work offline. */
const crypto = require('crypto');
const config = require('../src/config');
const S = require('../src/style');
const T = require('../src/timeparse');
const sched = require('../src/scheduler');
const http = require('../src/http');
const { calc } = require('../src/calc');
const units = require('../src/units');

const P = () => config.PREFIX;
const cmd = (def) => ({ category: 'utilities', permission: 'all', group: true, private: true, ...def });
const rawArgs = (m, args) => { const t = String(m.text || ''); return t.trim() ? t.replace(/^\s*\S+[ \t]*/, '').trim() : (args || []).join(' ').trim(); };

// ---- currency (open.er-api.com: free, no key) ----
let rates = null;
const SYMBOLS = { $: 'USD', '€': 'EUR', '£': 'GBP', '₦': 'NGN', '¥': 'JPY', '₹': 'INR', '₵': 'GHS' };
async function getRates() {
  if (rates && Date.now() - rates.at < 6 * 3600000) return rates;
  try {
    const j = await http.getJson('https://open.er-api.com/v6/latest/USD', 8000);
    if (!j || !j.rates) throw new Error('no rates');
    rates = { at: Date.now(), table: j.rates, stale: false };
  } catch (e) {
    if (!rates) throw e;
    rates = { ...rates, stale: true };           // keep using the last good rates
  }
  return rates;
}
const code = (s) => { const t = String(s || '').trim(); return SYMBOLS[t] || t.toUpperCase().replace(/[^A-Z]/g, ''); };
function parseMoney(text) {
  const t = String(text).trim().replace(/,(?=\d{3}\b)/g, '');
  const m = /^([$€£₦¥₹₵])?\s*(-?\d*\.?\d+)\s*([a-zA-Z$€£₦¥₹₵]{1,3})?\s*(?:to|in|into|->|=)\s*([a-zA-Z$€£₦¥₹₵]{1,3})$/i.exec(t);
  if (!m) return null;
  return { amount: parseFloat(m[2]), from: code(m[1] || m[3]), to: code(m[4]) };
}

// ---- world time ----
const CITIES = {
  lagos: 'Africa/Lagos', abuja: 'Africa/Lagos', nigeria: 'Africa/Lagos', minna: 'Africa/Lagos', accra: 'Africa/Accra', ghana: 'Africa/Accra', nairobi: 'Africa/Nairobi', kenya: 'Africa/Nairobi', cairo: 'Africa/Cairo', egypt: 'Africa/Cairo',
  johannesburg: 'Africa/Johannesburg', 'cape town': 'Africa/Johannesburg', pretoria: 'Africa/Johannesburg', 'south africa': 'Africa/Johannesburg', casablanca: 'Africa/Casablanca', addis: 'Africa/Addis_Ababa', 'addis ababa': 'Africa/Addis_Ababa',
  london: 'Europe/London', uk: 'Europe/London', paris: 'Europe/Paris', berlin: 'Europe/Berlin', madrid: 'Europe/Madrid', rome: 'Europe/Rome', amsterdam: 'Europe/Amsterdam', moscow: 'Europe/Moscow', istanbul: 'Europe/Istanbul', turkey: 'Europe/Istanbul',
  dubai: 'Asia/Dubai', uae: 'Asia/Dubai', riyadh: 'Asia/Riyadh', 'saudi arabia': 'Asia/Riyadh', doha: 'Asia/Qatar', karachi: 'Asia/Karachi', pakistan: 'Asia/Karachi', delhi: 'Asia/Kolkata', mumbai: 'Asia/Kolkata', india: 'Asia/Kolkata', dhaka: 'Asia/Dhaka',
  bangkok: 'Asia/Bangkok', jakarta: 'Asia/Jakarta', singapore: 'Asia/Singapore', 'kuala lumpur': 'Asia/Kuala_Lumpur', manila: 'Asia/Manila', beijing: 'Asia/Shanghai', shanghai: 'Asia/Shanghai', china: 'Asia/Shanghai', 'hong kong': 'Asia/Hong_Kong', seoul: 'Asia/Seoul', tokyo: 'Asia/Tokyo', japan: 'Asia/Tokyo',
  sydney: 'Australia/Sydney', melbourne: 'Australia/Melbourne', perth: 'Australia/Perth', auckland: 'Pacific/Auckland',
  'new york': 'America/New_York', nyc: 'America/New_York', washington: 'America/New_York', toronto: 'America/Toronto', chicago: 'America/Chicago', denver: 'America/Denver', 'los angeles': 'America/Los_Angeles', la: 'America/Los_Angeles', 'san francisco': 'America/Los_Angeles', vancouver: 'America/Vancouver',
  'mexico city': 'America/Mexico_City', bogota: 'America/Bogota', lima: 'America/Lima', 'sao paulo': 'America/Sao_Paulo', brazil: 'America/Sao_Paulo', 'buenos aires': 'America/Argentina/Buenos_Aires', utc: 'UTC', gmt: 'UTC',
};
const zoneOf = (q) => { const k = String(q || '').trim().toLowerCase(); if (CITIES[k]) return CITIES[k]; const iana = String(q || '').trim().replace(/\s+/g, '_'); return /\//.test(iana) && T.validTz(iana) ? iana : null; };
function clockLine(ts, tz, name) {
  const p = T.parts(ts, tz);
  const off = Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(ts / 60000) * 60000) / 60000);
  const sign = off < 0 ? '-' : '+', a = Math.abs(off);
  return `${S.bullet} ${name}  ${T.fmt(ts, tz)}  (UTC${sign}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, '0')}` : ''})`;
}
const HOLIDAYS = { christmas: '25 dec', 'new year': '1 jan', "new year's": '1 jan', valentine: '14 feb', valentines: '14 feb', halloween: '31 oct', independence: '1 oct', 'independence day': '1 oct' };

module.exports = [
  cmd({
    commands: ['calc', 'calculate', 'math'], description: 'Calculator: arithmetic, percentages, powers, roots, trig',
    usage: '{p}calc <expression>', examples: ['{p}calc 12*(3+4)', '{p}calc 15% of 240', '{p}calc 200+10%', '{p}calc sqrt(144)+2^10', '{p}calc 17 mod 5', '{p}calc sin(pi/2)'],
    run: async (sock, m, args) => {
      const e = rawArgs(m, args);
      if (!e) return m.reply(`Usage: ${P()}calc <expression>\nExamples: ${P()}calc 12*(3+4)   ${P()}calc 15% of 240   ${P()}calc sqrt(144)\nFunctions: sqrt cbrt abs sin cos tan ln log log2 exp floor ceil round min max pow hypot fact\nConstants: pi e tau phi`);
      const r = calc(e);
      await m.reply(r.ok ? `${e.replace(/\s+/g, ' ')} = ${r.text}` : r.error);
    },
  }),

  cmd({
    commands: ['convert', 'conv', 'unit'], description: 'Convert units: length, weight, volume, area, speed, data, time, temperature',
    usage: '{p}convert <number> <unit> to <unit>   ({p}convert list shows the units)', examples: ['{p}convert 10 km to mi', '{p}convert 72 f to c', '{p}convert 3 cups to ml', '{p}convert 50 mph to km/h', '{p}convert 2 gb to mb', '{p}convert 5 kg'],
    run: async (sock, m, args) => {
      const raw = rawArgs(m, args);
      if (!raw || /^list$/i.test(raw)) return m.reply([S.head('UNITS'), ...Object.entries(units.COMMON).map(([c, l]) => ` ${S.bullet} ${c}: ${l.join(' ')}`), '', `Many more names work (kilometers, pounds, litres, fahrenheit...).`, `Example: ${P()}convert 10 km to mi`].join('\n'));
      const q = units.parseQuery(raw);
      if (!q) return m.reply(`I could not read that. Example: ${P()}convert 10 km to mi`);
      if (q.to) {
        const r = units.convert(q.value, q.from, q.to);
        return m.reply(r.ok ? `${units.fmt(q.value)} ${r.from} = ${units.fmt(r.value)} ${r.to}` : r.error);
      }
      const from = units.norm(q.from);
      if (!from) return m.reply(`I do not know the unit "${q.from}". ${P()}convert list shows them.`);
      const lines = units.COMMON[units.OWNER[from]].filter((u) => u !== from).map((u) => { const r = units.convert(q.value, from, u); return ` ${S.bullet} ${units.fmt(r.value)} ${u}`; });
      await m.reply([`${units.fmt(q.value)} ${from} is`, ...lines].join('\n'));
    },
  }),

  cmd({
    commands: ['currency', 'cur', 'fx'], description: 'Convert money with live exchange rates (free)',
    usage: '{p}currency <amount> <from> to <to>', examples: ['{p}currency 100 usd to ngn', '{p}currency 5000 ngn to gbp', '{p}currency $50 to eur'],
    run: async (sock, m, args) => {
      const raw = rawArgs(m, args);
      const q = parseMoney(raw);
      if (!q) return m.reply(`Usage: ${P()}currency <amount> <from> to <to>\nExample: ${P()}currency 100 usd to ngn`);
      let r;
      try { r = await getRates(); } catch { return m.reply('I could not reach the exchange-rate service right now. Try again in a minute.'); }
      if (!r.table[q.from]) return m.reply(`I do not know the currency "${q.from}". Use 3-letter codes like USD, NGN, EUR, GBP.`);
      if (!r.table[q.to]) return m.reply(`I do not know the currency "${q.to}". Use 3-letter codes like USD, NGN, EUR, GBP.`);
      const out = (q.amount / r.table[q.from]) * r.table[q.to];
      const rate = r.table[q.to] / r.table[q.from];
      await m.reply(`${q.amount.toLocaleString('en-US')} ${q.from} = ${out.toLocaleString('en-US', { maximumFractionDigits: out < 1 ? 6 : 2 })} ${q.to}\n1 ${q.from} = ${Number(rate.toPrecision(6))} ${q.to}${r.stale ? `\n(rates are ${T.fmtRel(Date.now() - r.at)} old: the service did not answer)` : ''}`);
    },
  }),

  cmd({
    commands: ['time', 'clock', 'worldtime'], description: 'The time here or in another city or time zone',
    usage: '{p}time [city | Area/City][, another ...]', examples: ['{p}time', '{p}time london', '{p}time lagos, new york, tokyo', '{p}time Asia/Dubai'],
    run: async (sock, m, args) => {
      const raw = rawArgs(m, args);
      const now = Date.now();
      if (!raw) return m.reply(clockLine(now, sched.tz(), `here (${sched.tz()})`));
      const lines = [], unknown = [];
      for (const part of raw.split(/[,;|]/).map((x) => x.trim()).filter(Boolean).slice(0, 8)) {
        const tz = zoneOf(part);
        if (tz) lines.push(clockLine(now, tz, part)); else unknown.push(part);
      }
      if (unknown.length) lines.push('', `I do not know: ${unknown.join(', ')}. Try a big city or an exact zone like Europe/Paris.`);
      await m.reply(lines.join('\n').trim());
    },
  }),

  cmd({
    commands: ['countdown', 'until'], description: 'How long until a date',
    usage: '{p}countdown <date or time>', examples: ['{p}countdown 25 dec', '{p}countdown christmas', '{p}countdown 1 jan 2027', '{p}countdown tomorrow 9am'],
    run: async (sock, m, args) => {
      let raw = rawArgs(m, args);
      if (!raw) return m.reply(`Usage: ${P()}countdown <date>\nExample: ${P()}countdown 25 dec`);
      const key = raw.toLowerCase();
      if (HOLIDAYS[key]) raw = HOLIDAYS[key];
      const o = { now: Date.now(), tz: sched.tz() };
      let r = T.parseExact(raw, o);
      if (r.ok && r.defaulted) r = T.parseExact(`${raw} 00:00`, o);
      if (!r.ok || !r.once) return m.reply(`I could not read that date. Try 25 dec, 1 jan 2027 or tomorrow 9am.`);
      const ms = r.first - o.now;
      const days = Math.floor(ms / 86400000);
      await m.reply(`${raw}: ${T.fmt(r.first, o.tz)}\n${days > 0 ? `${days} day${days === 1 ? '' : 's'} ${T.fmtRel(ms % 86400000)}`.replace(/ now$/, '') : T.fmtRel(ms)} to go`);
    },
  }),

  cmd({
    commands: ['password', 'pass'], description: 'Make a strong random password', private: true, group: false,
    usage: '{p}password [length 8-64]', examples: ['{p}password', '{p}password 20'],
    run: async (sock, m, args) => {
      const n = Math.min(64, Math.max(8, parseInt(args[0], 10) || 16));
      const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+?'];
      const all = sets.join('');
      const chars = sets.map((s) => s[crypto.randomInt(s.length)]);
      while (chars.length < n) chars.push(all[crypto.randomInt(all.length)]);
      for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
      await m.reply(`${chars.join('')}\n\n${n} characters, made on this bot and not stored. Save it in a password manager.`);
    },
  }),

  cmd({
    commands: ['pick', 'choose'], description: 'Pick one option at random',
    usage: '{p}pick <option>, <option>, <option>', examples: ['{p}pick pizza, rice, pasta', '{p}pick yes | no'],
    run: async (sock, m, args) => {
      const opts = rawArgs(m, args).split(/[,|]/).map((x) => x.trim()).filter(Boolean);
      if (opts.length < 2) return m.reply(`Give me at least two options.\nExample: ${P()}pick pizza, rice, pasta`);
      await m.reply(`I pick: ${opts[crypto.randomInt(opts.length)]}`);
    },
  }),
];
