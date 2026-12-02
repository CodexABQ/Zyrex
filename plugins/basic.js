'use strict';
const config = require('../src/config');
const identity = require('../src/identity');
const { find } = require('../src/loader');
const access = require('../src/access');
const menu = require('../src/menu');
const groups = require('../src/groups');
const S = require('../src/style');

const fmtUp = (s) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return `${d ? d + 'd ' : ''}${h}h ${m}m`; };

/** WhatsApp is happy with long messages, but they are easier to read in a few pieces. */
async function sendLong(m, text) {
  let cur = '';
  for (const line of String(text).split('\n')) {
    if (cur.length + line.length + 1 > 3000) { await m.reply(cur); cur = ''; }
    cur += (cur ? '\n' : '') + line;
  }
  if (cur) await m.reply(cur);
}

module.exports = [
  {
    commands: ['ping', 'alive'], description: 'Is the bot awake?', category: 'general', permission: 'all',
    usage: '{p}ping', examples: ['{p}ping'],
    run: async (sock, m) => {
      const t = Date.now();
      const sent = await m.reply('pong...');
      const ms = Date.now() - t;
      try { await sock.sendMessage(m.chat, { text: `Pong  ${ms} ms  |  up ${fmtUp(process.uptime())}`, edit: sent.key }, { ui: true }); } catch { await m.reply(`Pong  ${ms} ms`); }
    },
  },
  {
    commands: ['menu', 'commands'], description: 'Browse commands by category', category: 'general', permission: 'all',
    usage: '{p}menu [category|all]', examples: ['{p}menu', '{p}menu automation', '{p}menu all'],
    run: async (sock, m, args) => {
      await groups.prime(sock, m);                               // so group admins see the admin commands
      const q = (args[0] || '').toLowerCase();
      if (!q) return m.reply(menu.overview(m));
      if (q === 'all') return sendLong(m, menu.everything(m));
      const cat = menu.findCategory(q, m);
      if (cat) return m.reply(menu.category(cat, m));
      const def = find(q);
      if (def && access.canUse(def, m) && !def.hidden) return m.reply(menu.card(def));
      const near = menu.suggest(q, m);
      await m.reply(near.length ? `No category called "${q}". Did you mean: ${near.map((d) => config.PREFIX + d.name).join(', ')}?` : `No category called "${q}". Send ${config.PREFIX}menu to see them all.`);
    },
  },
  {
    commands: ['help', 'cmdinfo'], description: 'Usage, access and examples for one command', category: 'general', permission: 'all',
    usage: '{p}help <command>', examples: ['{p}help remind', '{p}help ping'],
    run: async (sock, m, args) => {
      await groups.prime(sock, m);
      const q = (args[0] || '').replace(/^[^\w]+/, '').toLowerCase();
      if (!q) return m.reply(`Send ${config.PREFIX}help <command> for usage and examples, or ${config.PREFIX}menu to browse.`);
      const def = find(q);
      if (def && access.canUse(def, m) && !def.hidden) return m.reply(menu.card(def));
      const near = menu.suggest(q, m);
      await m.reply(near.length ? `No command called "${q}". Did you mean: ${near.map((d) => config.PREFIX + d.name).join(', ')}?` : `No command called "${q}". Send ${config.PREFIX}menu to browse.`);
    },
  },
  {
    // The first thing to run when "the bot does not answer": shows how the bot sees you.
    commands: ['whoami', 'debug'], description: 'How the bot sees you (owner / number / lid)', category: 'owner', permission: 'all',
    usage: '{p}whoami', examples: ['{p}whoami'],
    run: async (sock, m) => {
      const num = await identity.resolve(sock, m.sender);
      await m.reply([
        S.top('WHO I SEE'),
        `Sender: ${m.sender}`,
        `Number: ${num ? '+' + num : 'unknown (a hidden LID id)'}`,
        `Owner: ${m.owner ? 'yes' : 'no'}   Sudo: ${m.sudo ? 'yes' : 'no'}`,
        `Chat: ${m.isGroup ? 'group' : 'DM'} · fromMe: ${m.key.fromMe ? 'yes' : 'no'}`,
        `Bot account: ${identity.digits(sock.user?.id)}${sock.user?.lid ? ` · lid ${identity.digits(sock.user.lid)}` : ''}`,
        `Owner numbers set: ${config.OWNER.length ? config.OWNER.map((n) => '+' + n).join(', ') : 'none — set OWNER_NUMBER'}`,
        `Mode: ${config.MODE} · Prefix: ${config.PREFIX}`,
      ].join('\n'));
    },
  },
  {
    commands: ['mode'], description: 'public / private', category: 'owner', permission: 'owner',
    usage: '{p}mode [public|private]', examples: ['{p}mode private'],
    run: async (sock, m, args) => {
      const v = (args[0] || '').toLowerCase();
      if (!['public', 'private'].includes(v)) return m.reply(`Mode: *${config.MODE}*\nUse *${config.PREFIX}mode public|private* (private = only you can use the bot).`);
      config.save({ mode: v });
      await m.reply(`Mode is now *${v}*.`);
    },
  },
  {
    commands: ['prefix', 'setprefix'], description: 'Change the command prefix', category: 'owner', permission: 'owner',
    usage: '{p}prefix <1-2 characters>', examples: ['{p}prefix !'],
    run: async (sock, m, args) => {
      const v = args[0];
      if (!v || v.length > 2) return m.reply(`Prefix: *${config.PREFIX}*\nChange it: *${config.PREFIX}prefix !*  (1–2 characters)`);
      config.save({ prefix: v });
      await m.reply(`Prefix is now *${v}*. Use *${v}menu*.`);
    },
  },
  {
    commands: ['restart'], description: 'Restart the bot (the panel starts it again)', category: 'owner', permission: 'owner',
    usage: '{p}restart', examples: ['{p}restart'],
    run: async (sock, m) => { await m.reply('Restarting...'); setTimeout(() => process.exit(0), 800); },
  },
];
