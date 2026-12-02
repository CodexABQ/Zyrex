'use strict';
/**
 * Who may do what.  Owner > sudo > everyone.  Stored in database/access.json:
 *   sudo      trusted users (numbers, or hidden LID ids when WhatsApp does not reveal the number)
 *   banned    users the bot ignores completely
 *   perms     per-command permission overrides  { ping: 'sudo' }
 *   disabled  commands switched off for everyone except the owner
 * Numbers from config.env (OWNER_NUMBER, SUDO_NUMBERS) always count and cannot be removed from WhatsApp.
 */
const config = require('./config');
const identity = require('./identity');
const store = require('./store');

const st = store.open('access.json', { sudo: [], banned: [], perms: {}, disabled: [] });
const D = st.data;
const LEVELS = ['all', 'admin', 'sudo', 'owner'];       // admin = group admins (and sudo / owner)
const NEVER_DISABLE = new Set(['perm', 'perms', 'enable', 'disable', 'menu', 'help', 'whoami']);   // so you can never lock yourself out

const idsOf = (jid) => [identity.digits(jid), identity.numberOf(jid)].filter(Boolean);
const has = (list, jid) => idsOf(jid).some((x) => list.includes(x));
const isOwnerNumber = (jid) => idsOf(jid).some((x) => config.OWNER.includes(x));

function add(list, id) { id = String(id || '').replace(/\D/g, ''); if (!id || list.includes(id)) return false; list.push(id); st.save(); return true; }
function del(list, id) { id = String(id || '').replace(/\D/g, ''); const i = list.indexOf(id); if (i < 0) return false; list.splice(i, 1); st.save(); return true; }

module.exports = {
  LEVELS,
  isSudo: (jid) => has(D.sudo, jid) || has(config.SUDO || [], jid),
  isBanned: (jid) => has(D.banned, jid),
  isOwnerNumber,
  addSudo: (id) => add(D.sudo, id), delSudo: (id) => del(D.sudo, id), listSudo: () => [...D.sudo],
  ban: (id) => add(D.banned, id), unban: (id) => del(D.banned, id), listBanned: () => [...D.banned],

  permissionOf: (def) => D.perms[def.name] || def.permission,
  /** Change who can run a command. A command that is owner-only by design can never be opened up. */
  setPerm(def, level) {
    level = String(level || '').toLowerCase();
    if (level === 'default' || level === 'reset') { delete D.perms[def.name]; st.save(); return { ok: true, level: def.permission }; }
    if (!LEVELS.includes(level)) return { ok: false, error: 'Use all, admin, sudo, owner or default.' };
    if (def.permission === 'owner' && level !== 'owner') return { ok: false, error: `${def.name} is owner-only by design and cannot be opened up.` };
    if (level === def.permission) delete D.perms[def.name]; else D.perms[def.name] = level;
    st.save();
    return { ok: true, level };
  },
  overrides: () => ({ ...D.perms }),

  isDisabled: (def) => D.disabled.includes(def.name),
  disable(def) {
    if (NEVER_DISABLE.has(def.name)) return { ok: false, error: `${def.name} cannot be disabled.` };
    if (!D.disabled.includes(def.name)) { D.disabled.push(def.name); st.save(); }
    return { ok: true };
  },
  enable(def) { const i = D.disabled.indexOf(def.name); if (i >= 0) { D.disabled.splice(i, 1); st.save(); } return { ok: true }; },
  listDisabled: () => [...D.disabled],

  /** The gate every command passes. reason is for logs and tests; denied commands stay silent. */
  check(def, m) {
    if (D.disabled.includes(def.name) && !m.owner) return { ok: false, reason: 'disabled' };
    const p = D.perms[def.name] || def.permission;
    if (p === 'owner' && !m.owner) return { ok: false, reason: 'owner' };
    if (p === 'sudo' && !m.sudo) return { ok: false, reason: 'sudo' };
    if (p === 'admin' && !m.sudo && !m.admin) return { ok: false, reason: 'admin' };
    return { ok: true };
  },
  /** Could this person run the command? (used by the menu to hide what they cannot use) */
  canUse(def, m) { return this.check(def, m).ok; },
};
