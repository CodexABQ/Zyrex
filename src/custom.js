'use strict';
/**
 * Your own commands, aliases and triggers (database/custom.json).
 *   custom command  .name  -> a fixed reply (with {user} {name} {args} {group} {date} {time} {count})
 *   alias           .short -> an existing command with optional preset arguments
 *   trigger         a word or phrase said in chat -> an automatic reply (per chat, or everywhere)
 */
const store = require('./store');
const loader = require('./loader');
const identity = require('./identity');
const groups = require('./groups');

const st = store.open('custom.json', { commands: {}, aliases: {}, triggers: [] });
const D = st.data;
const LIMITS = { commands: 100, aliases: 50, triggers: 100, reply: 2000 };
const NAME = /^[a-z0-9_-]{1,20}$/;

// ---- commands ----
function defFor(name, c) {
  return {
    commands: [name], category: 'custom', custom: true,
    description: `${c.desc || 'Custom command'}${c.chat ? ' (one chat only)' : ''}`,
    permission: c.perm || 'all', usage: `{p}${name} [text]`, examples: [`{p}${name}`],
    run: async (sock, m, args) => {
      if (c.chat && c.chat !== m.chat) return;
      c.uses = (c.uses || 0) + 1; st.save();
      const out = await build(sock, c.reply, m, args, c.uses);
      await sock.sendMessage(m.chat, out);       // no emoji stripping: this is your own text
    },
  };
}
async function build(sock, tpl, m, args, count) {
  const d = new Date();
  const vars = {
    user: m.isGroup ? `@${identity.digits(m.sender)}` : (m.pushName || 'you'), name: m.pushName || 'friend', args: (args || []).join(' '),
    date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16), count: String(count || 0), group: '',
  };
  if (m.isGroup && /\{group\}/.test(tpl)) { try { vars.group = (await groups.metadata(sock, m.chat)).subject; } catch { /* leave blank */ } }
  const text = groups.render(tpl, vars);
  return m.isGroup && /\{user\}/.test(tpl) ? { text, mentions: [m.sender] } : { text };
}
function validName(name) {
  name = String(name || '').toLowerCase();
  if (!NAME.test(name)) return { ok: false, error: 'Names are 1 to 20 letters, numbers, - or _.' };
  return { ok: true, name };
}
const builtIn = (name) => { const d = loader.registry.commands.get(name); return d && !d.custom; };

function addCommand(name, { reply, perm = 'all', chat = null, by = null }) {
  const v = validName(name);
  if (!v.ok) return v;
  name = v.name;
  if (builtIn(name)) return { ok: false, error: `.${name} is already a built-in command.` };
  if (D.aliases[name]) return { ok: false, error: `.${name} is already an alias. Remove it first.` };
  if (!reply || !String(reply).trim()) return { ok: false, error: 'The reply is empty.' };
  if (String(reply).length > LIMITS.reply) return { ok: false, error: `Replies are limited to ${LIMITS.reply} characters.` };
  const existing = D.commands[name];
  if (!existing && Object.keys(D.commands).length >= LIMITS.commands) return { ok: false, error: `You have ${LIMITS.commands} custom commands already.` };
  D.commands[name] = { reply: String(reply).trim(), perm, chat, by, created: existing ? existing.created : Date.now(), uses: existing ? existing.uses : 0 };
  st.save();
  loader.unregister(name);
  loader.register(defFor(name, D.commands[name]), 'custom');
  return { ok: true, name, updated: !!existing };
}
function delCommand(name) {
  name = String(name || '').toLowerCase();
  if (!D.commands[name]) return false;
  delete D.commands[name]; st.save(); loader.unregister(name);
  return true;
}
const listCommands = () => Object.entries(D.commands).map(([name, c]) => ({ name, ...c }));

// ---- aliases ----
function setAlias(alias, command, args = '') {
  const v = validName(alias);
  if (!v.ok) return v;
  alias = v.name; command = String(command || '').toLowerCase();
  if (loader.registry.commands.has(alias)) return { ok: false, error: `.${alias} is already a command.` };
  if (D.aliases[command]) return { ok: false, error: `.${command} is itself an alias. Point to the real command.` };
  if (!loader.registry.commands.has(command)) return { ok: false, error: `There is no command called ${command}.` };
  if (!D.aliases[alias] && Object.keys(D.aliases).length >= LIMITS.aliases) return { ok: false, error: `You have ${LIMITS.aliases} aliases already.` };
  const def = loader.registry.commands.get(command);
  D.aliases[alias] = { command: def.name, args: String(args || '').trim() };
  st.save();
  return { ok: true, alias, command: def.name };
}
const delAlias = (alias) => { alias = String(alias || '').toLowerCase(); if (!D.aliases[alias]) return false; delete D.aliases[alias]; st.save(); return true; };
const aliasFor = (name) => D.aliases[String(name || '').toLowerCase()] || null;
const listAliases = () => Object.entries(D.aliases).map(([alias, a]) => ({ alias, ...a }));

// ---- triggers ----
const KINDS = ['contains', 'exact', 'starts', 'regex'];
function addTrigger({ kind = 'contains', pattern, reply, chat = null, by = null, cooldown = 20 }) {
  if (!KINDS.includes(kind)) return { ok: false, error: `Kinds: ${KINDS.join(', ')}.` };
  pattern = String(pattern || '').trim();
  if (!pattern) return { ok: false, error: 'The trigger text is empty.' };
  if (pattern.length > 100) return { ok: false, error: 'Triggers are limited to 100 characters.' };
  if (!reply || !String(reply).trim()) return { ok: false, error: 'The reply is empty.' };
  if (String(reply).length > LIMITS.reply) return { ok: false, error: `Replies are limited to ${LIMITS.reply} characters.` };
  if (kind === 'regex') { try { new RegExp(pattern, 'i'); } catch (e) { return { ok: false, error: `That pattern is not valid: ${e.message}` }; } }
  if (D.triggers.length >= LIMITS.triggers) return { ok: false, error: `You have ${LIMITS.triggers} triggers already.` };
  let id; do { id = `T${Math.random().toString(36).slice(2, 5).toUpperCase()}`; } while (D.triggers.some((t) => t.id === id));
  const t = { id, kind, pattern, reply: String(reply).trim(), chat, by, cooldown, uses: 0, last: {} };
  D.triggers.push(t); st.save();
  return { ok: true, trigger: t };
}
function delTrigger(id) { const i = D.triggers.findIndex((t) => t.id === String(id || '').toUpperCase()); if (i < 0) return false; D.triggers.splice(i, 1); st.save(); return true; }
const listTriggers = (chat) => D.triggers.filter((t) => !t.chat || t.chat === chat);
function matches(t, text) {
  const x = text.toLowerCase(), p = t.pattern.toLowerCase();
  if (t.kind === 'exact') return x.trim() === p;
  if (t.kind === 'starts') return x.trim().startsWith(p);
  if (t.kind === 'regex') { try { return new RegExp(t.pattern, 'i').test(text.slice(0, 500)); } catch { return false; } }
  return x.includes(p);
}
/** The first trigger that fits this text in this chat (and is not cooling down). */
function matchTrigger(text, chat, now = Date.now()) {
  for (const t of D.triggers) {
    if (t.chat && t.chat !== chat) continue;
    if (!matches(t, String(text))) continue;
    if (now - (t.last[chat] || 0) < t.cooldown * 1000) return null;
    t.last[chat] = now; t.uses++; st.save(5000);
    return t;
  }
  return null;
}

/** Puts the saved custom commands into the command list (runs after every plugin load). */
function syncAll() { for (const [name, c] of Object.entries(D.commands)) if (!loader.registry.commands.has(name)) loader.register(defFor(name, c), 'custom'); }

module.exports = { addCommand, delCommand, listCommands, setAlias, delAlias, aliasFor, listAliases, addTrigger, delTrigger, listTriggers, matchTrigger, syncAll, build, LIMITS, KINDS };
