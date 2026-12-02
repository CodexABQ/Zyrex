'use strict';
/** Group helpers: who is admin, cached group info, and per-group settings (welcome, goodbye, antilink, rules, warnings). */
const store = require('./store');
const identity = require('./identity');

const st = store.open('groups.json', { groups: {} });
const log = (...a) => console.log('[groups]', ...a);
const cache = new Map();
const TTL = 60000;

const DEFAULTS = () => ({
  welcome: { on: false, text: 'Welcome {user} to {group}! You are member {count}.' },
  goodbye: { on: false, text: '{user} has left {group}.' },
  antilink: { on: false, mode: 'invite', action: 'delete' },     // mode: invite (WhatsApp group links) | all (any link)
  rules: '', warns: {}, maxWarns: 3,
});
function settings(chat) {
  const g = (st.data.groups[chat] ||= DEFAULTS());
  const d = DEFAULTS();
  for (const k of Object.keys(d)) if (!(k in g)) g[k] = d[k]; else if (d[k] && typeof d[k] === 'object' && !Array.isArray(d[k])) for (const kk of Object.keys(d[k])) if (!(kk in g[k])) g[k][kk] = d[k][kk];
  return g;
}
const save = () => st.save();
const known = (chat) => !!st.data.groups[chat];

// ---- who is who ----
const idsOfJid = (jid) => [identity.digits(jid), identity.numberOf(jid)].filter(Boolean);
const idsOfParticipant = (p) => [p.id, p.lid, p.phoneNumber, p.jid].filter(Boolean).flatMap(idsOfJid);
const same = (jid, p) => { const a = idsOfJid(jid); return !!a.length && idsOfParticipant(p).some((x) => a.includes(x)); };
const isAdminP = (p) => p.admin === 'admin' || p.admin === 'superadmin' || p.isAdmin === true || p.isSuperAdmin === true;

async function metadata(sock, chat, { fresh = false } = {}) {
  const hit = cache.get(chat);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.meta;
  const meta = await sock.groupMetadata(chat);
  cache.set(chat, { at: Date.now(), meta });
  return meta;
}
const forget = (chat) => cache.delete(chat);

async function isAdmin(sock, chat, sender) {
  try { const meta = await metadata(sock, chat); const p = meta.participants.find((x) => same(sender, x)); return !!p && isAdminP(p); } catch { return false; }
}
const botIds = (sock) => [sock.user && sock.user.id, sock.user && sock.user.lid].filter(Boolean).flatMap(idsOfJid);
const isBot = (sock, p) => { const mine = botIds(sock); return idsOfParticipant(typeof p === 'string' ? { id: p } : p).some((x) => mine.includes(x)); };
async function botIsAdmin(sock, chat) {
  try { const meta = await metadata(sock, chat); const p = meta.participants.find((x) => isBot(sock, x)); return !!p && isAdminP(p); } catch { return false; }
}
/** The participant entry (as the group addresses them) for a user from targets.resolveUser. */
function findParticipant(meta, user) {
  if (!user) return null;
  const want = [user.id, user.number, identity.digits(user.jid)].filter(Boolean);
  return meta.participants.find((p) => idsOfParticipant(p).some((x) => want.includes(x))) || null;
}
/** Sets m.admin so permission checks and the menu know. Owner/sudo pass everything anyway. */
async function prime(sock, m) {
  m.admin = m.isGroup && !m.sudo ? await isAdmin(sock, m.chat, m.sender) : !!m.sudo;
  return m.admin;
}

// ---- text ----
const render = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (all, k) => (k in vars ? vars[k] : all));

// ---- warnings ----
function addWarn(chat, id) { const g = settings(chat); g.warns[id] = (g.warns[id] || 0) + 1; save(); return g.warns[id]; }
function removeWarn(chat, id) { const g = settings(chat); if (!g.warns[id]) return 0; g.warns[id]--; if (!g.warns[id]) delete g.warns[id]; save(); return g.warns[id] || 0; }
const clearWarns = (chat, id) => { const g = settings(chat); delete g.warns[id]; save(); };

// ---- join / leave messages ----
async function onParticipants(sock, ev) {
  forget(ev.id);
  const g = st.data.groups[ev.id];
  if (!g) return;
  const list = (ev.participants || []).map((p) => (typeof p === 'string' ? p : p.id || p.phoneNumber)).filter(Boolean).filter((j) => !isBot(sock, j));
  if (!list.length) return;
  const want = ev.action === 'add' ? 'welcome' : ev.action === 'remove' ? 'goodbye' : null;
  if (!want || !settings(ev.id)[want].on) return;
  let meta = null;
  try { meta = await metadata(sock, ev.id, { fresh: true }); } catch { /* still send without the numbers */ }
  const text = render(settings(ev.id)[want].text, {
    user: list.map((j) => `@${identity.digits(j)}`).join(', '),
    group: meta ? meta.subject : 'the group', count: meta ? meta.participants.length : '',
    rules: g.rules || '', desc: (meta && meta.desc) || '',
  }).trim();
  await sock.sendMessage(ev.id, { text, mentions: list });
}

module.exports = { settings, save, known, metadata, forget, isAdmin, botIsAdmin, findParticipant, prime, render, addWarn, removeWarn, clearWarns, onParticipants, isBot, isAdminP, same, log };
