'use strict';
/** Usage numbers kept in database/stats.json: messages, command runs, errors, active chats, per day. */
const store = require('./store');
const config = require('./config');

const st = store.open('stats.json', { since: Date.now(), messages: 0, commands: 0, errors: 0, byCommand: {}, daily: {}, lastError: null });
const D = st.data;
const KEEP_DAYS = 30;

function dayKey(ts = Date.now()) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: config.TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts)); } catch { return new Date(ts).toISOString().slice(0, 10); }
}
function today() {
  const k = dayKey();
  if (!D.daily[k]) {
    D.daily[k] = { messages: 0, commands: 0, errors: 0, chats: {}, groups: 0 };
    for (const old of Object.keys(D.daily).sort().slice(0, -KEEP_DAYS)) delete D.daily[old];
  }
  return D.daily[k];
}

module.exports = {
  dayKey,
  message(m) {
    D.messages++;
    const t = today();
    t.messages++;
    if (m.chat && !t.chats[m.chat]) { t.chats[m.chat] = 1; if (m.isGroup) t.groups++; }
    st.save(5000);
  },
  command(name, ms, ok, err) {
    D.commands++;
    const t = today();
    t.commands++;
    const c = (D.byCommand[name] ||= { n: 0, err: 0, ms: 0 });
    c.n++; c.ms += ms;
    if (!ok) { c.err++; D.errors++; t.errors++; D.lastError = { at: Date.now(), command: name, message: String(err || '').slice(0, 160) }; }
    st.save(5000);
  },
  summary(topN = 5) {
    const t = today();
    const top = Object.entries(D.byCommand).sort((a, b) => b[1].n - a[1].n).slice(0, topN).map(([name, v]) => ({ name, n: v.n, err: v.err, avgMs: v.n ? Math.round(v.ms / v.n) : 0 }));
    const days = Object.keys(D.daily).sort().slice(-7).map((k) => ({ day: k, messages: D.daily[k].messages, commands: D.daily[k].commands }));
    return {
      since: D.since, messages: D.messages, commands: D.commands, errors: D.errors, lastError: D.lastError,
      today: { messages: t.messages, commands: t.commands, errors: t.errors, chats: Object.keys(t.chats).length, groups: t.groups },
      top, days,
    };
  },
  reset() { D.since = Date.now(); D.messages = 0; D.commands = 0; D.errors = 0; D.byCommand = {}; D.daily = {}; D.lastError = null; st.save(); },
};
