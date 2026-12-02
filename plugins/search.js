'use strict';
/** Web search and quick answers. Free services only: DuckDuckGo, Wikipedia, a dictionary, Open-Meteo. */
const config = require('../src/config');
const S = require('../src/style');
const T = require('../src/timeparse');
const search = require('../src/search');
const auto = require('../src/automation');
const llm = require('../src/llm');

const P = () => config.PREFIX;
const cmd = (def) => ({ category: 'search', permission: 'all', group: true, private: true, ...def });
const rawArgs = (m, args) => { const t = String(m.text || ''); return t.trim() ? t.replace(/^\s*\S+[ \t]*/, '').trim() : (args || []).join(' ').trim(); };
const cut = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trim()}…` : t; };

const last = new Map();
function cooling(m, ms = 4000) {                              // a small pause per person so nobody hammers the free services
  const k = m.sender, now = Date.now();
  if (now - (last.get(k) || 0) < ms) return true;
  last.set(k, now);
  if (last.size > 500) for (const [x, t] of last) if (now - t > 60000) last.delete(x);
  return false;
}
const fail = (m) => m.reply('I could not reach the service right now. Try again in a minute.');

module.exports = [
  cmd({
    commands: ['search', 'google', 'ddg', 'web'], description: 'Search the web',
    usage: '{p}search <query>', examples: ['{p}search best free pdf editor', '{p}search how to cook jollof rice'],
    run: async (sock, m, args) => {
      const q = rawArgs(m, args);
      if (!q) return m.reply(`Usage: ${P()}search <what to look for>`);
      if (cooling(m)) return m.reply('One moment, then ask again.');
      let results, via = 'DuckDuckGo';
      try { results = await search.ddg(q, 5); }
      catch {
        try { results = await search.searchResults(q, 5); via = 'Wikipedia'; } catch { return fail(m); }
      }
      if (!results.length) return m.reply(`Nothing found for "${cut(q, 60)}".`);
      await m.reply([`${S.head('SEARCH')}  ${cut(q, 50)}`, ...results.map((r, i) => `\n${i + 1}. ${cut(r.title, 90)}${r.snippet ? `\n   ${cut(r.snippet, 150)}` : ''}\n   ${r.url}`), `\nvia ${via}`].join('\n'));
    },
  }),

  cmd({
    commands: ['wiki', 'wikipedia'], description: 'A short summary from Wikipedia',
    usage: '{p}wiki <topic>', examples: ['{p}wiki Nigeria', '{p}wiki photosynthesis'],
    run: async (sock, m, args) => {
      const q = rawArgs(m, args);
      if (!q) return m.reply(`Usage: ${P()}wiki <topic>`);
      if (cooling(m)) return m.reply('One moment, then ask again.');
      let r;
      try { r = await search.wiki(q); } catch { return fail(m); }
      if (!r) return m.reply(`I found no Wikipedia page for "${cut(q, 60)}". Try ${P()}search ${cut(q, 40)}`);
      await m.reply([`${S.head(r.title.toUpperCase())}${r.description ? `\n${r.description}` : ''}`, '', cut(r.extract, 900), r.ambiguous ? '\n(This name has several meanings. Be more specific.)' : '', r.url].filter((x) => x !== '').join('\n'));
    },
  }),

  cmd({
    commands: ['define', 'dict', 'meaning'], description: 'What a word means',
    usage: '{p}define <word>', examples: ['{p}define serendipity'],
    run: async (sock, m, args) => {
      const w = (args[0] || '').toLowerCase();
      if (!w) return m.reply(`Usage: ${P()}define <word>`);
      if (cooling(m, 2500)) return m.reply('One moment, then ask again.');
      let r;
      try { r = await search.define(w); } catch { return fail(m); }
      if (!r) return m.reply(`I found no definition for "${cut(w, 40)}". Check the spelling.`);
      const lines = [`${S.head(r.word.toUpperCase())}${r.phonetic ? `  ${r.phonetic}` : ''}`];
      for (const mean of r.meanings) { lines.push('', `${mean.pos}`); mean.defs.forEach((d, i) => { lines.push(`${i + 1}. ${cut(d.text, 200)}`); if (d.example && i === 0) lines.push(`   e.g. ${cut(d.example, 120)}`); }); }
      await m.reply(lines.join('\n'));
    },
  }),

  cmd({
    commands: ['weather', 'forecast'], description: 'Weather now and the next two days',
    usage: '{p}weather <city>', examples: ['{p}weather Minna', '{p}weather Lagos, Nigeria'],
    run: async (sock, m, args) => {
      const q = rawArgs(m, args);
      if (!q) return m.reply(`Usage: ${P()}weather <city>\nExample: ${P()}weather Lagos, Nigeria`);
      if (cooling(m)) return m.reply('One moment, then ask again.');
      let city, f;
      try { city = await auto.geocode(q); } catch { return fail(m); }
      if (!city) return m.reply(`I could not find "${cut(q, 50)}". Try the city and country, like Lagos, Nigeria.`);
      try { f = await search.forecast(city, 3); } catch { return fail(m); }
      const lines = [`${S.head('WEATHER')}  ${auto.cityLabel(city)}`];
      if (f.now) lines.push(`Now: ${f.now.temp} C (feels ${f.now.feels}), ${auto.weatherWord(f.now.code)}, humidity ${f.now.humidity}%, wind ${f.now.wind} km/h`);
      lines.push('');
      f.days.forEach((d, i) => {
        const when = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : T.DAY_NAMES[new Date(`${d.date}T12:00:00Z`).getUTCDay()];
        lines.push(`${S.bullet} ${when}: ${d.max}/${d.min} C, ${auto.weatherWord(d.code)}${d.rain != null ? `, rain ${d.rain}%` : ''}`);
      });
      await m.reply(lines.join('\n'));
    },
  }),

  cmd({
    commands: ['ask', 'ai'], description: 'Ask a question and get an AI answer (needs a free Groq key)',
    usage: '{p}ask <question>', examples: ['{p}ask Explain inflation in simple words', '{p}ask What is the difference between RAM and storage?'],
    run: async (sock, m, args) => {
      const q = rawArgs(m, args) || (m.quoted && (m.quoted.text || m.quoted.caption)) || '';
      if (!q) return m.reply(`Usage: ${P()}ask <question>`);
      if (!llm.available()) return m.reply(`AI answers are off. To turn them on for free: get a key at console.groq.com, then add GROQ_API_KEY=<your key> to config.env and restart.\nMeanwhile ${P()}search, ${P()}wiki and ${P()}define work without any key.`);
      if (cooling(m, 6000)) return m.reply('One moment, then ask again.');
      try {
        const a = await llm.chat([{ role: 'system', content: 'You are a helpful assistant inside a WhatsApp bot. Answer clearly and briefly in plain text, without markdown headings. If you are not sure, say so.' }, { role: 'user', content: q.slice(0, 4000) }], { maxTokens: 500 });
        await m.reply(cut(a, 3000));
      } catch { await fail(m); }
    },
  }),
];
