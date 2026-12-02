'use strict';
/** Group admin tools, welcome / goodbye messages, anti-link, warnings and rules. Helpers: src/groups.js */
const config = require('../src/config');
const S = require('../src/style');
const T = require('../src/timeparse');
const sched = require('../src/scheduler');
const access = require('../src/access');
const groups = require('../src/groups');
const identity = require('../src/identity');
const { resolveUser, label } = require('../src/targets');

const P = () => config.PREFIX;
const cmd = (def) => ({ category: 'groups', group: true, private: false, permission: 'admin', ...def });
const rawArgs = (m, args) => { const t = String(m.text || ''); return t.trim() ? t.replace(/^\s*\S+[ \t]*/, '').trim() : (args || []).join(' ').trim(); };
const WHO = 'Reply to their message, @mention them, or type their number.';
const INVITE = /chat\.whatsapp\.com\/[A-Za-z0-9]{10,}/i;
const ANYLINK = /(?:https?:\/\/|www\.)\S+/i;
const numberOf = (p) => { const d = [p.phoneNumber, p.id, p.lid].filter(Boolean).map((x) => identity.digits(x)).find((x) => x && x.length <= 15); return d ? `+${d}` : 'hidden number'; };
const okStatus = (r) => { const s = r && r[0] && r[0].status; return s === undefined || String(s) === '200'; };
const ADD_ERRORS = { 403: 'their privacy settings do not allow being added. Send them the invite link instead (.link).', 408: 'they left recently.', 409: 'they are already in the group.', 401: 'they have blocked the bot.', 500: 'WhatsApp refused it.' };

async function needBotAdmin(sock, m) {
  if (await groups.botIsAdmin(sock, m.chat)) return true;
  await m.reply('I need to be a group admin to do that. Make me admin first.');
  return false;
}
/** Finds who the command points at, inside this group. */
async function target(sock, m, args) {
  const u = await resolveUser(sock, m, args);
  if (!u) { await m.reply(`Who? ${WHO}`); return null; }
  const meta = await groups.metadata(sock, m.chat, { fresh: true });
  return { u, meta, p: groups.findParticipant(meta, u) };
}

async function change(action, sock, m, args) {
  const t = await target(sock, m, args);
  if (!t) return;
  const { u, meta, p } = t;
  if (!p) return m.reply(`${label(u)} is not in this group.`);
  if (groups.isBot(sock, p)) return m.reply('I will not do that to myself.');
  if (!(await needBotAdmin(sock, m))) return;
  const admin = groups.isAdminP(p);
  if (action === 'remove' && admin && !m.sudo) return m.reply('That person is an admin. Demote them first.');
  if (action === 'promote' && admin) return m.reply(`${label(u)} is already an admin.`);
  if (action === 'demote' && !admin) return m.reply(`${label(u)} is not an admin.`);
  let res;
  try { res = await sock.groupParticipantsUpdate(m.chat, [p.id], action); } catch (e) { return m.reply(`WhatsApp refused: ${e.message}`); }
  groups.forget(m.chat);
  const word = { remove: 'Removed', promote: 'Promoted', demote: 'Demoted' }[action];
  await m.reply(okStatus(res) ? `${word} ${numberOf(p)}.` : `Could not do that (status ${res[0].status}).`);
  void meta;
}

function messageSetting(kind, title, example) {
  return cmd({
    commands: [kind], description: `${title} message for this group`,
    usage: `{p}${kind} [on | off | set <text> | show | test]`,
    examples: [`{p}${kind} on`, `{p}${kind} set ${example}`, `{p}${kind} test`],
    run: async (sock, m, args) => {
      const g = groups.settings(m.chat);
      const s = g[kind];
      const sub = (args[0] || 'show').toLowerCase();
      if (sub === 'on' || sub === 'off') { s.on = sub === 'on'; groups.save(); return m.reply(`${title} message is ${s.on ? 'on' : 'off'}.`); }
      if (sub === 'set') {
        const text = rawArgs(m, args).replace(/^\S+\s*/, '').trim();
        if (!text) return m.reply(`Usage: ${P()}${kind} set <text>\nVariables: {user} {group} {count} {rules} {desc}`);
        if (text.length > 1500) return m.reply('That is too long (1500 characters at most).');
        s.text = text; s.on = true; groups.save();
        return m.reply(`${title} message saved and turned on. Preview it with ${P()}${kind} test`);
      }
      if (sub === 'test') {
        const meta = await groups.metadata(sock, m.chat).catch(() => null);
        const text = groups.render(s.text, { user: `@${identity.digits(m.sender)}`, group: meta ? meta.subject : 'this group', count: meta ? meta.participants.length : '', rules: g.rules || '', desc: (meta && meta.desc) || '' });
        return sock.sendMessage(m.chat, { text, mentions: [m.sender] });
      }
      await m.reply(`${S.head(title.toUpperCase())}\nstatus  ${s.on ? 'on' : 'off'}\n\n${s.text}\n\nVariables: {user} {group} {count} {rules} {desc}\n${P()}${kind} on|off|set <text>|test`);
    },
  });
}

module.exports = [
  {
    onOpen: async (sock) => {
      if (!sock.ev || typeof sock.ev.on !== 'function') return;
      sock.ev.on('group-participants.update', (ev) => { groups.onParticipants(sock, ev).catch((e) => groups.log('welcome failed:', e.message)); });
      sock.ev.on('groups.update', (list) => { for (const u of list || []) if (u.id) groups.forget(u.id); });
    },
  },
  {
    hook: async (sock, m) => {
      if (!m.isGroup || m.key.fromMe || !m.text || m.sudo || !groups.known(m.chat)) return;
      const a = groups.settings(m.chat).antilink;
      if (!a.on || !(a.mode === 'all' ? ANYLINK : INVITE).test(m.text)) return;
      if (await groups.isAdmin(sock, m.chat, m.sender)) return;
      if (!(await groups.botIsAdmin(sock, m.chat))) return;
      const tag = `@${identity.digits(m.sender)}`;
      await sock.sendMessage(m.chat, { delete: m.key }).catch(() => {});
      if (a.action === 'warn') {
        const id = identity.numberOf(m.sender) || identity.digits(m.sender);
        const n = groups.addWarn(m.chat, id);
        const max = groups.settings(m.chat).maxWarns;
        if (n >= max) { await sock.groupParticipantsUpdate(m.chat, [m.sender], 'remove').catch(() => {}); groups.clearWarns(m.chat, id); return sock.sendMessage(m.chat, { text: `${tag} was removed after ${max} warnings (links are not allowed here).`, mentions: [m.sender] }); }
        return sock.sendMessage(m.chat, { text: `${tag} links are not allowed here. Warning ${n} of ${max}.`, mentions: [m.sender] });
      }
      if (a.action === 'kick') { await sock.groupParticipantsUpdate(m.chat, [m.sender], 'remove').catch(() => {}); return sock.sendMessage(m.chat, { text: `${tag} was removed for posting a link.`, mentions: [m.sender] }); }
      await sock.sendMessage(m.chat, { text: `${tag} links are not allowed here.`, mentions: [m.sender] });
    },
  },

  // ───── people ─────
  cmd({ commands: ['kick', 'remove'], description: 'Remove someone from the group', usage: '{p}kick <@user | number | reply>', examples: ['{p}kick @Ada', '{p}kick 2348012345678'], run: (sock, m, args) => change('remove', sock, m, args) }),
  cmd({ commands: ['promote', 'makeadmin'], description: 'Make someone a group admin', usage: '{p}promote <@user | number | reply>', examples: ['{p}promote @Ada'], run: (sock, m, args) => change('promote', sock, m, args) }),
  cmd({ commands: ['demote', 'removeadmin'], description: 'Remove someone\'s admin rights', usage: '{p}demote <@user | number | reply>', examples: ['{p}demote @Ada'], run: (sock, m, args) => change('demote', sock, m, args) }),
  cmd({
    commands: ['add', 'invite'], description: 'Add a number to the group', usage: '{p}add <number>', examples: ['{p}add 2348012345678'],
    run: async (sock, m, args) => {
      const d = args.map((a) => a.replace(/\D/g, '')).find((x) => x.length >= 7 && x.length <= 15);
      if (!d) return m.reply(`Usage: ${P()}add <number with country code>`);
      if (!(await needBotAdmin(sock, m))) return;
      let res;
      try { res = await sock.groupParticipantsUpdate(m.chat, [`${d}@s.whatsapp.net`], 'add'); } catch (e) { return m.reply(`WhatsApp refused: ${e.message}`); }
      groups.forget(m.chat);
      const s = res && res[0] && res[0].status;
      await m.reply(s === undefined || String(s) === '200' ? `Added +${d}.` : `Could not add +${d}: ${ADD_ERRORS[s] || `status ${s}`}`);
    },
  }),
  cmd({
    commands: ['tagall', 'everyone'], description: 'Mention every member', usage: '{p}tagall [message]', examples: ['{p}tagall Meeting starts in 5 minutes'],
    run: async (sock, m, args) => {
      const meta = await groups.metadata(sock, m.chat, { fresh: true });
      const text = rawArgs(m, args) || 'Attention everyone';
      const list = meta.participants.filter((p) => !groups.isBot(sock, p));
      await sock.sendMessage(m.chat, { text: `${text}\n\n${list.map((p) => `${S.bullet} @${identity.digits(p.id)}`).join('\n')}`, mentions: list.map((p) => p.id) });
    },
  }),
  cmd({
    commands: ['hidetag', 'notify'], description: 'Notify everyone without showing a list of names', usage: '{p}hidetag <message>  (or reply to a message)', examples: ['{p}hidetag Please read the pinned message'],
    run: async (sock, m, args) => {
      const text = rawArgs(m, args) || (m.quoted && (m.quoted.text || m.quoted.caption)) || '';
      if (!text) return m.reply(`Usage: ${P()}hidetag <message>, or reply to a message with ${P()}hidetag`);
      const meta = await groups.metadata(sock, m.chat, { fresh: true });
      await sock.sendMessage(m.chat, { text, mentions: meta.participants.filter((p) => !groups.isBot(sock, p)).map((p) => p.id) });
    },
  }),

  // ───── settings ─────
  cmd({
    commands: ['mute', 'close'], description: 'Only admins can send messages', usage: '{p}mute', examples: ['{p}mute'],
    run: async (sock, m) => { if (!(await needBotAdmin(sock, m))) return; await sock.groupSettingUpdate(m.chat, 'announcement'); groups.forget(m.chat); await m.reply('Group muted. Only admins can send messages. Undo with ' + P() + 'unmute'); },
  }),
  cmd({
    commands: ['unmute', 'open'], description: 'Let everyone send messages again', usage: '{p}unmute', examples: ['{p}unmute'],
    run: async (sock, m) => { if (!(await needBotAdmin(sock, m))) return; await sock.groupSettingUpdate(m.chat, 'not_announcement'); groups.forget(m.chat); await m.reply('Group unmuted. Everyone can send messages.'); },
  }),
  cmd({
    commands: ['lock'], description: 'Only admins can edit group info', usage: '{p}lock', examples: ['{p}lock'],
    run: async (sock, m) => { if (!(await needBotAdmin(sock, m))) return; await sock.groupSettingUpdate(m.chat, 'locked'); groups.forget(m.chat); await m.reply('Group info is locked to admins.'); },
  }),
  cmd({
    commands: ['unlock'], description: 'Let everyone edit group info', usage: '{p}unlock', examples: ['{p}unlock'],
    run: async (sock, m) => { if (!(await needBotAdmin(sock, m))) return; await sock.groupSettingUpdate(m.chat, 'unlocked'); groups.forget(m.chat); await m.reply('Group info can be edited by everyone.'); },
  }),
  cmd({
    commands: ['link', 'grouplink'], description: 'Get the invite link', usage: '{p}link', examples: ['{p}link'],
    run: async (sock, m) => { if (!(await needBotAdmin(sock, m))) return; const code = await sock.groupInviteCode(m.chat); await m.reply(`https://chat.whatsapp.com/${code}`); },
  }),
  cmd({
    commands: ['revoke', 'resetlink'], description: 'Reset the invite link (the old one stops working)', usage: '{p}revoke', examples: ['{p}revoke'],
    run: async (sock, m) => { if (!(await needBotAdmin(sock, m))) return; await sock.groupRevokeInvite(m.chat); const code = await sock.groupInviteCode(m.chat); await m.reply(`The old link no longer works.\nNew link: https://chat.whatsapp.com/${code}`); },
  }),
  cmd({
    commands: ['setname'], description: 'Change the group name', usage: '{p}setname <new name>', examples: ['{p}setname Class of 2027'],
    run: async (sock, m, args) => {
      const name = rawArgs(m, args);
      if (!name) return m.reply(`Usage: ${P()}setname <new name>`);
      if (name.length > 100) return m.reply('Group names are 100 characters at most.');
      if (!(await needBotAdmin(sock, m))) return;
      await sock.groupUpdateSubject(m.chat, name); groups.forget(m.chat); await m.reply('Group name changed.');
    },
  }),
  cmd({
    commands: ['setdesc'], description: 'Change the group description', usage: '{p}setdesc <text>', examples: ['{p}setdesc Study group. Be kind.'],
    run: async (sock, m, args) => {
      const text = rawArgs(m, args);
      if (!text) return m.reply(`Usage: ${P()}setdesc <text>`);
      if (text.length > 2000) return m.reply('Descriptions are 2000 characters at most.');
      if (!(await needBotAdmin(sock, m))) return;
      await sock.groupUpdateDescription(m.chat, text); groups.forget(m.chat); await m.reply('Description changed.');
    },
  }),

  // ───── information ─────
  cmd({
    commands: ['ginfo', 'groupinfo'], description: 'Group name, size, admins and settings', permission: 'all', usage: '{p}ginfo', examples: ['{p}ginfo'],
    run: async (sock, m) => {
      const meta = await groups.metadata(sock, m.chat, { fresh: true });
      const admins = meta.participants.filter((p) => groups.isAdminP(p));
      const lines = [S.head(String(meta.subject || 'GROUP').toUpperCase()),
        ` ${S.bullet} members   ${meta.participants.length}`, ` ${S.bullet} admins    ${admins.length}`,
        ` ${S.bullet} who can send  ${meta.announce ? 'admins only' : 'everyone'}`, ` ${S.bullet} who can edit   ${meta.restrict ? 'admins only' : 'everyone'}`];
      if (meta.creation) lines.push(` ${S.bullet} created   ${T.fmt(meta.creation * 1000, sched.tz()).split(',')[0]}`);
      if (meta.desc) lines.push('', String(meta.desc).slice(0, 500));
      await m.reply(lines.join('\n'));
    },
  }),
  cmd({
    commands: ['admins', 'adminlist'], description: 'List the group admins', permission: 'all', usage: '{p}admins', examples: ['{p}admins'],
    run: async (sock, m) => {
      const meta = await groups.metadata(sock, m.chat);
      const admins = meta.participants.filter((p) => groups.isAdminP(p));
      await m.reply([S.head('ADMINS'), ...admins.map((p) => ` ${S.bullet} ${numberOf(p)}${p.admin === 'superadmin' ? '  (creator)' : ''}`)].join('\n'));
    },
  }),
  cmd({
    commands: ['rules'], description: 'Show the group rules', permission: 'all', usage: '{p}rules', examples: ['{p}rules'],
    run: async (sock, m) => { const r = groups.settings(m.chat).rules; await m.reply(r ? `${S.head('RULES')}\n${r}` : `No rules set yet. An admin can add them with ${P()}setrules <text>`); },
  }),
  cmd({
    commands: ['setrules'], description: 'Set the group rules', usage: '{p}setrules <text>', examples: ['{p}setrules 1. Be kind\n2. No spam\n3. No links'],
    run: async (sock, m, args) => {
      const text = rawArgs(m, args);
      if (!text) return m.reply(`Usage: ${P()}setrules <text>   (use ${P()}setrules off to clear)`);
      const g = groups.settings(m.chat);
      g.rules = /^(off|clear|none)$/i.test(text) ? '' : text.slice(0, 1500); groups.save();
      await m.reply(g.rules ? `Rules saved. Show them with ${P()}rules` : 'Rules cleared.');
    },
  }),

  // ───── welcome, goodbye, antilink, warnings ─────
  messageSetting('welcome', 'Welcome', 'Welcome {user} to {group}! Read the {rules}'),
  messageSetting('goodbye', 'Goodbye', '{user} left {group}. Take care!'),
  cmd({
    commands: ['antilink'], description: 'Delete links posted by non-admins', usage: '{p}antilink [on | off | all | invite | action delete|warn|kick]',
    examples: ['{p}antilink on', '{p}antilink all', '{p}antilink action warn', '{p}antilink off'],
    run: async (sock, m, args) => {
      const a = groups.settings(m.chat).antilink;
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'on' || sub === 'off') a.on = sub === 'on';
      else if (sub === 'all' || sub === 'invite') { a.mode = sub; a.on = true; }
      else if (sub === 'action' && ['delete', 'warn', 'kick'].includes((args[1] || '').toLowerCase())) { a.action = args[1].toLowerCase(); a.on = true; }
      else if (sub) return m.reply(`Usage: ${P()}antilink on | off | all | invite | action delete|warn|kick`);
      groups.save();
      const hasAdmin = a.on ? await groups.botIsAdmin(sock, m.chat) : true;
      await m.reply(`Anti-link is ${a.on ? 'on' : 'off'}.\nblocks    ${a.mode === 'all' ? 'every link' : 'WhatsApp group invite links'}\naction    ${a.action}\n${a.on && !hasAdmin ? '\nI am not an admin yet, so I cannot delete anything. Make me admin.' : ''}`.trim());
    },
  }),
  cmd({
    commands: ['warn'], description: 'Warn a member (they are removed after the maximum)', usage: '{p}warn <@user | number | reply> [reason]', examples: ['{p}warn @Ada spamming'],
    run: async (sock, m, args) => {
      const t = await target(sock, m, args);
      if (!t) return;
      const { u, p } = t;
      if (!p) return m.reply(`${label(u)} is not in this group.`);
      if (groups.isBot(sock, p) || groups.isAdminP(p)) return m.reply('Admins and the bot cannot be warned.');
      const id = u.number || u.id;
      const n = groups.addWarn(m.chat, id);
      const max = groups.settings(m.chat).maxWarns;
      const reason = args.filter((a) => !/^@/.test(a) && !/^\+?\d{7,}$/.test(a)).join(' ').trim();
      if (n >= max) {
        if (await groups.botIsAdmin(sock, m.chat)) { await sock.groupParticipantsUpdate(m.chat, [p.id], 'remove').catch(() => {}); groups.clearWarns(m.chat, id); groups.forget(m.chat); return m.reply(`${numberOf(p)} reached ${max} warnings and was removed.`); }
        return m.reply(`${numberOf(p)} reached ${max} warnings, but I am not admin so I cannot remove them.`);
      }
      await sock.sendMessage(m.chat, { text: `@${identity.digits(p.id)} warning ${n} of ${max}${reason ? `: ${reason}` : ''}`, mentions: [p.id] });
    },
  }),
  cmd({
    commands: ['unwarn'], description: 'Take back one warning', usage: '{p}unwarn <@user | number | reply>', examples: ['{p}unwarn @Ada'],
    run: async (sock, m, args) => {
      const u = await resolveUser(sock, m, args);
      if (!u) return m.reply(`Who? ${WHO}`);
      const left = groups.removeWarn(m.chat, u.number || u.id);
      await m.reply(`${label(u)} now has ${left} warning${left === 1 ? '' : 's'}.`);
    },
  }),
  cmd({
    commands: ['warnings', 'warns'], description: 'Show warnings (everyone, or one person)', usage: '{p}warnings [@user | number | reply]', examples: ['{p}warnings', '{p}warnings @Ada'],
    run: async (sock, m, args) => {
      const g = groups.settings(m.chat);
      const u = await resolveUser(sock, m, args);
      if (u) return m.reply(`${label(u)} has ${g.warns[u.number || u.id] || 0} of ${g.maxWarns} warnings.`);
      const all = Object.entries(g.warns);
      await m.reply(all.length ? [S.head('WARNINGS'), ...all.map(([id, n]) => ` ${S.bullet} ${id.length <= 15 ? `+${id}` : `hidden id ${id}`}  ${n} of ${g.maxWarns}`)].join('\n') : 'Nobody has warnings.');
    },
  }),
  cmd({
    commands: ['maxwarns'], description: 'How many warnings lead to removal', usage: '{p}maxwarns <1-10>', examples: ['{p}maxwarns 3'],
    run: async (sock, m, args) => {
      const n = parseInt(args[0], 10);
      const g = groups.settings(m.chat);
      if (!(n >= 1 && n <= 10)) return m.reply(`Currently ${g.maxWarns}. Change it: ${P()}maxwarns <1-10>`);
      g.maxWarns = n; groups.save();
      await m.reply(`Members are removed after ${n} warning${n === 1 ? '' : 's'}.`);
    },
  }),
  cmd({
    commands: ['gconfig', 'gsettings'], description: 'All settings of this group in one view', usage: '{p}gconfig', examples: ['{p}gconfig'],
    run: async (sock, m) => {
      const g = groups.settings(m.chat);
      const meta = await groups.metadata(sock, m.chat).catch(() => null);
      const botAdmin = await groups.botIsAdmin(sock, m.chat);
      await m.reply([S.head('GROUP SETTINGS'),
        ` ${S.bullet} bot is admin  ${botAdmin ? 'yes' : 'no (needed for kick, mute, link, anti-link)'}`,
        ` ${S.bullet} welcome       ${g.welcome.on ? 'on' : 'off'}`, ` ${S.bullet} goodbye       ${g.goodbye.on ? 'on' : 'off'}`,
        ` ${S.bullet} anti-link     ${g.antilink.on ? `on (${g.antilink.mode === 'all' ? 'every link' : 'invite links'}, ${g.antilink.action})` : 'off'}`,
        ` ${S.bullet} max warnings  ${g.maxWarns}`, ` ${S.bullet} rules         ${g.rules ? 'set' : 'not set'}`,
        meta ? ` ${S.bullet} who can send  ${meta.announce ? 'admins only' : 'everyone'}` : '',
        '', `${P()}welcome  ${P()}goodbye  ${P()}antilink  ${P()}setrules  ${P()}maxwarns`].filter((x) => x !== '').join('\n'));
    },
  }),
];
void access;
