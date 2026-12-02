'use strict';
/** Your own commands, aliases and triggers. Storage and matching: src/custom.js */
const config = require('../src/config');
const S = require('../src/style');
const custom = require('../src/custom');
const access = require('../src/access');

const P = () => config.PREFIX;
const cmd = (def) => ({ category: 'custom', permission: 'sudo', group: true, private: true, ...def });
const rawArgs = (m, args) => { const t = String(m.text || ''); return t.trim() ? t.replace(/^\s*\S+[ \t]*/, '').trim() : (args || []).join(' ').trim(); };
const one = (s, n = 50) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** Splits at the separator: " | " if the text has one (so a regex may contain |), otherwise the first |. */
const splitBar = (s) => { let i = s.indexOf(' | '); let w = 3; if (i < 0) { i = s.indexOf('|'); w = 1; } return i < 0 ? null : [s.slice(0, i), s.slice(i + w)]; };
/** "--admin --here name" -> { flags, rest } */
const takeFlags = (s) => { const flags = []; const rest = String(s).replace(/(^|\s)--([a-z]+)(?=\s|$)/gi, (a, sp, f) => { flags.push(f.toLowerCase()); return sp; }).trim(); return { flags, rest }; };

module.exports = [
  { afterLoad: () => custom.syncAll() },
  {
    hook: async (sock, m) => {
      if (m.key.fromMe || !m.text || m.text.startsWith(config.PREFIX)) return;
      if (access.isBanned(m.sender) && !m.sudo) return;
      if (config.MODE === 'private' && !m.sudo) return;
      const t = custom.matchTrigger(m.text, m.chat);
      if (!t) return;
      const out = await custom.build(sock, t.reply, m, [], t.uses);
      await sock.sendMessage(m.chat, out);
    },
  },

  cmd({
    commands: ['newcmd', 'mkcmd'], description: 'Create your own command with a fixed reply',
    usage: '{p}newcmd <name> [--all|--admin|--sudo|--owner] [--here] | <reply>',
    examples: ['{p}newcmd rules | Be kind. No spam. No links.', '{p}newcmd hello | Hi {user}, welcome!', '{p}newcmd secret --sudo --here | Only for the team here'],
    run: async (sock, m, args) => {
      const raw = rawArgs(m, args);
      const sp = splitBar(raw);
      if (!sp) return m.reply(`Usage: ${P()}newcmd <name> | <reply>\nOptions before the |: --all --admin --sudo --owner, and --here (only this chat)\nReply variables: {user} {name} {args} {group} {date} {time} {count}`);
      const { flags, rest } = takeFlags(sp[0]);
      const perm = ['owner', 'sudo', 'admin', 'all'].find((p) => flags.includes(p)) || 'all';
      if (perm === 'owner' && !m.owner) return m.reply('Only the owner can make owner-only commands.');
      const r = custom.addCommand(rest.split(/\s+/)[0], { reply: sp[1], perm, chat: flags.includes('here') ? m.chat : null, by: m.sender });
      if (!r.ok) return m.reply(r.error);
      await m.reply(`${r.updated ? 'Updated' : 'Created'} ${P()}${r.name}  (${perm}${flags.includes('here') ? ', this chat only' : ''}).\nTry it: ${P()}${r.name}`);
    },
  }),
  cmd({
    commands: ['rmcmd', 'removecmd'], description: 'Delete one of your custom commands',
    usage: '{p}rmcmd <name>', examples: ['{p}rmcmd rules'],
    run: async (sock, m, args) => {
      const name = (args[0] || '').replace(/^[^\w]+/, '').toLowerCase();
      if (!name) return m.reply(`Usage: ${P()}rmcmd <name>\nSee them with ${P()}customs`);
      await m.reply(custom.delCommand(name) ? `Deleted ${P()}${name}.` : `You have no custom command called ${name}.`);
    },
  }),
  cmd({
    commands: ['customs', 'cmds'], description: 'List your custom commands, aliases and triggers',
    usage: '{p}customs', examples: ['{p}customs'],
    run: async (sock, m) => {
      const c = custom.listCommands(), a = custom.listAliases(), t = custom.listTriggers(m.chat);
      if (!c.length && !a.length && !t.length) return m.reply(`Nothing yet.\n${P()}newcmd rules | Be kind\n${P()}alias add w weather\n${P()}trigger add hello | Hi there`);
      const lines = [];
      if (c.length) lines.push(S.head('COMMANDS'), ...c.map((x) => ` ${S.bullet} ${P()}${x.name}  ${x.perm}${x.chat ? ', one chat' : ''}  (${x.uses} uses)`));
      if (a.length) lines.push('', S.head('ALIASES'), ...a.map((x) => ` ${S.bullet} ${P()}${x.alias}  ->  ${P()}${x.command}${x.args ? ` ${x.args}` : ''}`));
      if (t.length) lines.push('', S.head('TRIGGERS'), ...t.map((x) => ` ${S.bullet} ${x.id}  ${x.kind}: ${one(x.pattern, 30)}${x.chat ? '' : '  (everywhere)'}`));
      await m.reply(lines.join('\n').trim());
    },
  }),

  cmd({
    commands: ['alias'], description: 'Short names for commands, with optional preset arguments',
    usage: '{p}alias add <short> <command> [arguments] | del <short> | list',
    examples: ['{p}alias add w weather', '{p}alias add lagos time Africa/Lagos', '{p}alias del w', '{p}alias list'],
    run: async (sock, m, args) => {
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'add' && args[1] && args[2]) {
        const r = custom.setAlias(args[1].replace(/^[^\w]+/, ''), args[2].replace(/^[^\w]+/, ''), args.slice(3).join(' '));
        return m.reply(r.ok ? `${P()}${r.alias} now runs ${P()}${r.command}${args.slice(3).length ? ` ${args.slice(3).join(' ')}` : ''}.` : r.error);
      }
      if (sub === 'del' || sub === 'remove') return m.reply(custom.delAlias((args[1] || '').replace(/^[^\w]+/, '')) ? 'Alias removed.' : 'No alias with that name.');
      if (sub === 'list') { const a = custom.listAliases(); return m.reply(a.length ? [S.head('ALIASES'), ...a.map((x) => ` ${S.bullet} ${P()}${x.alias}  ->  ${P()}${x.command}${x.args ? ` ${x.args}` : ''}`)].join('\n') : 'No aliases yet.'); }
      await m.reply(`Usage:\n${P()}alias add <short> <command> [arguments]\n${P()}alias del <short>\n${P()}alias list\nAn alias runs the real command, so its permissions still apply.`);
    },
  }),

  cmd({
    commands: ['trigger', 'triggers'], description: 'Reply automatically when a word or phrase is said',
    usage: '{p}trigger add [exact|starts|regex] [--all] <text> | <reply>  ·  del <id>  ·  list',
    examples: ['{p}trigger add good morning | Good morning! Have a great day.', '{p}trigger add exact: ping | pong', '{p}trigger add regex: ^(hi|hey)\\b | Hello there', '{p}trigger add --all price | Check the pinned message for prices', '{p}trigger del T4K'],
    run: async (sock, m, args) => {
      const raw = rawArgs(m, args);
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'list' || !sub) {
        const t = custom.listTriggers(m.chat);
        return m.reply(t.length ? [S.head('TRIGGERS'), ...t.map((x) => ` ${S.bullet} ${x.id}  ${x.kind}: ${one(x.pattern, 30)}${x.chat ? '' : '  (everywhere)'}  ${x.uses}x\n    ${one(x.reply, 60)}`)].join('\n') : `No triggers here.\nExample: ${P()}trigger add good morning | Good morning!`);
      }
      if (sub === 'del' || sub === 'remove') return m.reply(custom.delTrigger(args[1]) ? 'Trigger removed.' : `No trigger with id ${(args[1] || '').toUpperCase()}. See ${P()}trigger list`);
      if (sub === 'add') {
        const body = raw.replace(/^\S+\s*/, '');
        const sp = splitBar(body);
        if (!sp) return m.reply(`Usage: ${P()}trigger add <text> | <reply>`);
        const { flags, rest } = takeFlags(sp[0]);
        let kind = 'contains', pattern = rest;
        const k = /^(exact|starts|regex|contains):?\s+(.*)$/is.exec(rest);
        if (k) { kind = k[1].toLowerCase(); pattern = k[2]; }
        const r = custom.addTrigger({ kind, pattern, reply: sp[1], chat: flags.includes('all') ? null : m.chat, by: m.sender });
        if (!r.ok) return m.reply(r.error);
        return m.reply(`Trigger ${r.trigger.id} saved: ${kind} "${one(pattern, 40)}" ${flags.includes('all') ? 'in every chat' : 'in this chat'}.\nIt answers at most once every ${r.trigger.cooldown}s per chat.`);
      }
      await m.reply(`Usage: ${P()}trigger add <text> | <reply>   ·   ${P()}trigger list   ·   ${P()}trigger del <id>`);
    },
  }),
];
