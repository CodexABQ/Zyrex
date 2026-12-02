'use strict';
/** Owner control, sudo users, bans and per-command permissions. Storage and rules: src/access.js */
const config = require('../src/config');
const S = require('../src/style');
const access = require('../src/access');
const identity = require('../src/identity');
const { resolveUser, label } = require('../src/targets');
const { find, registry } = require('../src/loader');

const P = () => config.PREFIX;
const cmd = (def) => ({ category: 'security', group: true, private: true, ...def });
const nameOf = (a) => String(a || '').replace(/^[^\w]+/, '').toLowerCase();
const WHO = 'Reply to their message, @mention them, or type their number.';

const isOwnerUser = (u) => access.isOwnerNumber(u.jid) || config.OWNER.includes(u.id);

module.exports = [
  cmd({
    commands: ['addsudo', 'sudo'], description: 'Give someone sudo access (trusted helper)', permission: 'owner',
    usage: '{p}addsudo <@user | number | reply>', examples: ['{p}addsudo 2348012345678', '{p}addsudo @Ada'],
    run: async (sock, m, args) => {
      const u = await resolveUser(sock, m, args);
      if (!u) return m.reply(`Who? ${WHO}`);
      if (isOwnerUser(u)) return m.reply('That is the owner. Nothing to add.');
      if (!access.addSudo(u.id)) return m.reply(`${label(u)} is already sudo.`);
      await m.reply(`${label(u)} now has sudo access.`);
    },
  }),
  cmd({
    commands: ['delsudo', 'unsudo', 'removesudo'], description: 'Remove someone\'s sudo access', permission: 'owner',
    usage: '{p}delsudo <@user | number | reply>', examples: ['{p}delsudo 2348012345678'],
    run: async (sock, m, args) => {
      const u = await resolveUser(sock, m, args);
      if (!u) return m.reply(`Who? ${WHO}`);
      const stored = [u.id, identity.digits(u.jid)].filter(Boolean).some((id) => access.delSudo(id));
      if (stored) return m.reply(`${label(u)} is no longer sudo.`);
      await m.reply((config.SUDO || []).includes(u.id) ? `${label(u)} is sudo through config.env (SUDO_NUMBERS). Remove it there.` : `${label(u)} is not sudo.`);
    },
  }),
  cmd({
    commands: ['sudolist', 'sudos'], description: 'List sudo users', permission: 'owner',
    usage: '{p}sudolist', examples: ['{p}sudolist'],
    run: async (sock, m) => {
      const fromEnv = (config.SUDO || []).map((n) => `+${n}  (config.env)`);
      const stored = access.listSudo().map((n) => (n.length <= 13 ? `+${n}` : `hidden id ${n}`));
      const all = [...fromEnv, ...stored];
      await m.reply([S.head('SUDO USERS'), `owner  ${config.OWNER.length ? config.OWNER.map((n) => `+${n}`).join(', ') : 'not set'}`, ...(all.length ? all.map((x) => ` ${S.bullet} ${x}`) : [`No sudo users. Add one: ${P()}addsudo <number>`])].join('\n'));
    },
  }),

  cmd({
    commands: ['ban', 'blockuser'], description: 'Make the bot ignore a user completely', permission: 'sudo',
    usage: '{p}ban <@user | number | reply>', examples: ['{p}ban 2348012345678'],
    run: async (sock, m, args) => {
      const u = await resolveUser(sock, m, args);
      if (!u) return m.reply(`Who? ${WHO}`);
      if (isOwnerUser(u)) return m.reply('The owner cannot be banned.');
      if (access.isSudo(u.jid) && !m.owner) return m.reply('Only the owner can ban a sudo user.');
      if (!access.ban(u.id)) return m.reply(`${label(u)} is already banned.`);
      await m.reply(`${label(u)} is banned. I will ignore everything they send.`);
    },
  }),
  cmd({
    commands: ['unban'], description: 'Let a banned user use the bot again', permission: 'sudo',
    usage: '{p}unban <@user | number | reply>', examples: ['{p}unban 2348012345678'],
    run: async (sock, m, args) => {
      const u = await resolveUser(sock, m, args);
      if (!u) return m.reply(`Who? ${WHO}`);
      const done = [u.id, identity.digits(u.jid)].filter(Boolean).some((id) => access.unban(id));
      await m.reply(done ? `${label(u)} is unbanned.` : `${label(u)} was not banned.`);
    },
  }),
  cmd({
    commands: ['banlist', 'banned'], description: 'List banned users', permission: 'sudo',
    usage: '{p}banlist', examples: ['{p}banlist'],
    run: async (sock, m) => {
      const l = access.listBanned();
      await m.reply(l.length ? [S.head('BANNED'), ...l.map((n) => ` ${S.bullet} ${n.length <= 13 ? `+${n}` : `hidden id ${n}`}`)].join('\n') : 'Nobody is banned.');
    },
  }),

  cmd({
    commands: ['perm', 'setperm'], description: 'Change who can run a command', permission: 'owner',
    usage: '{p}perm <command> <all|sudo|owner|default>', examples: ['{p}perm ping sudo', '{p}perm ping default', '{p}perm menu'],
    run: async (sock, m, args) => {
      const def = find(nameOf(args[0]));
      if (!args[0]) return m.reply(`Usage: ${P()}perm <command> <all|sudo|owner|default>\nSee changes with ${P()}perms`);
      if (!def) return m.reply(`There is no command "${nameOf(args[0])}".`);
      if (!args[1]) return m.reply(`${P()}${def.name} is ${access.permissionOf(def)}${access.permissionOf(def) !== def.permission ? ` (default ${def.permission})` : ''}.`);
      const r = access.setPerm(def, args[1]);
      if (!r.ok) return m.reply(r.error);
      await m.reply(`${P()}${def.name} is now ${r.level}${r.level === def.permission ? ' (the default)' : ''}.`);
    },
  }),
  cmd({
    commands: ['perms', 'permissions'], description: 'Show permission changes and disabled commands', permission: 'owner',
    usage: '{p}perms', examples: ['{p}perms'],
    run: async (sock, m) => {
      const o = Object.entries(access.overrides());
      const d = access.listDisabled();
      if (!o.length && !d.length) return m.reply(`Everything is on its default permission. Change one: ${P()}perm <command> <level>`);
      const lines = [S.head('PERMISSIONS')];
      for (const [n, lv] of o) { const def = find(n); lines.push(` ${S.bullet} ${P()}${n}  ${lv}${def ? ` (default ${def.permission})` : ''}`); }
      if (d.length) lines.push('', S.head('DISABLED'), ...d.map((n) => ` ${S.bullet} ${P()}${n}`));
      await m.reply(lines.join('\n'));
    },
  }),
  cmd({
    commands: ['disable'], description: 'Switch a command off for everyone but the owner', permission: 'owner',
    usage: '{p}disable <command>', examples: ['{p}disable sticker'],
    run: async (sock, m, args) => {
      const def = find(nameOf(args[0]));
      if (!args[0]) return m.reply(`Usage: ${P()}disable <command>`);
      if (!def) return m.reply(`There is no command "${nameOf(args[0])}".`);
      const r = access.disable(def);
      await m.reply(r.ok ? `${P()}${def.name} is disabled. Turn it back on with ${P()}enable ${def.name}` : r.error);
    },
  }),
  cmd({
    commands: ['enable'], description: 'Switch a disabled command back on', permission: 'owner',
    usage: '{p}enable <command>', examples: ['{p}enable sticker'],
    run: async (sock, m, args) => {
      const def = find(nameOf(args[0]));
      if (!args[0]) return m.reply(`Usage: ${P()}enable <command>`);
      if (!def) return m.reply(`There is no command "${nameOf(args[0])}".`);
      access.enable(def);
      await m.reply(`${P()}${def.name} is enabled.`);
    },
  }),
];
void registry;
