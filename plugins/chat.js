'use strict';
/** Chat tools: quote cards, reactions, auto-reactions, delete / forward / edit / pin, and say. Cards: src/quotecard.js */
const config = require('../src/config');
const S = require('../src/style');
const store = require('../src/store');
const identity = require('../src/identity');
const access = require('../src/access');
const groups = require('../src/groups');
const card = require('../src/quotecard');
const auto = require('../src/automation');

const P = () => config.PREFIX;
const cmd = (def) => ({ category: 'chat', permission: 'all', group: true, private: true, ...def });
const rawArgs = (m, args) => { const t = String(m.text || ''); return t.trim() ? t.replace(/^\s*\S+[ \t]*/, '').trim() : (args || []).join(' ').trim(); };
const EMOJI = /\p{Extended_Pictographic}/u;
const st = store.open('chat.json', { autoreact: {} });
const cooldown = new Map();
const cooling = (k, ms) => { const now = Date.now(); if (now - (cooldown.get(k) || 0) < ms) return true; cooldown.set(k, now); if (cooldown.size > 1000) for (const [x, t] of cooldown) if (now - t > 60000) cooldown.delete(x); return false; };
const needReply = (m, c) => m.reply(`Reply to a message with ${P()}${c}.`);

module.exports = [
  {
    hook: async (sock, m) => {
      card.learn(m);
      const a = st.data.autoreact[m.chat];
      if (!a || !a.on || !a.emojis.length || m.key.fromMe || (m.text && m.text.startsWith(P()))) return;
      if (access.isBanned(m.sender) && !m.sudo) return;
      if (Math.random() * 100 >= (a.chance || 30) || cooling(`ar:${m.chat}`, 8000)) return;      // never more than one reaction per 8 seconds per chat
      await sock.sendMessage(m.chat, { react: { text: a.emojis[Math.floor(Math.random() * a.emojis.length)], key: m.key } }).catch(() => {});
    },
  },

  cmd({
    commands: ['quote', 'q', 'qc'], description: 'Turn a message into a quote card image',
    usage: '{p}quote [dark|light]  (reply to a message, or add text after it)', examples: ['{p}quote', '{p}quote light', '{p}quote Be the change you wish to see'],
    run: async (sock, m, args) => {
      let theme = 'dark';
      let rest = rawArgs(m, args);
      const first = (rest.split(/\s+/)[0] || '').toLowerCase();
      if (card.THEMES[first]) { theme = first; rest = rest.replace(/^\S+\s*/, ''); }
      let name, text;
      if (m.quoted) {
        text = m.quoted.text || m.quoted.caption || card.placeholder(m.quoted.mtype);
        name = card.nameOf(m.quoted.sender, identity.numberOf(m.quoted.sender) ? `+${identity.numberOf(m.quoted.sender)}` : 'someone');
      } else if (rest) { text = rest; name = m.pushName || 'me'; }
      else return m.reply(`Reply to a message with ${P()}quote, or type: ${P()}quote <text>`);
      if (cooling(`q:${m.sender}`, 5000)) return m.reply('One moment, then try again.');
      let png;
      try { png = await card.render({ name, text, theme }); } catch (e) { return m.reply(`I could not draw the card (${String(e.message).slice(0, 60)}).`); }
      await sock.sendMessage(m.chat, { image: png, mimetype: 'image/png', caption: '' }, { quoted: m._raw });
    },
  }),

  cmd({
    commands: ['react'], description: 'React to a message with an emoji', permission: 'sudo',
    usage: '{p}react <emoji>  (reply to a message; without a reply it reacts to your command)', examples: ['{p}react 👍', '{p}react 🔥'],
    run: async (sock, m, args) => {
      const e = args[0];
      if (!e || !EMOJI.test(e) || e.length > 12) return m.reply(`Usage: ${P()}react <emoji>, replying to a message.`);
      await sock.sendMessage(m.chat, { react: { text: e, key: m.quoted ? m.quoted.key : m.key } });
    },
  }),

  cmd({
    commands: ['autoreact'], description: 'Let the bot react to some messages in this chat', permission: 'sudo',
    usage: '{p}autoreact [on | off | set <emojis> | chance <1-100> | status]', examples: ['{p}autoreact set 👍 😂 🔥', '{p}autoreact chance 20', '{p}autoreact on', '{p}autoreact off'],
    run: async (sock, m, args) => {
      const a = (st.data.autoreact[m.chat] ||= { on: false, emojis: ['👍', '😂', '🔥'], chance: 30 });
      const sub = (args[0] || 'status').toLowerCase();
      if (sub === 'on' || sub === 'off') { a.on = sub === 'on'; st.save(); }
      else if (sub === 'set') {
        const list = args.slice(1).filter((x) => EMOJI.test(x) && x.length <= 12).slice(0, 8);
        if (!list.length) return m.reply(`Usage: ${P()}autoreact set 👍 😂 🔥`);
        a.emojis = list; st.save();
      } else if (sub === 'chance') {
        const n = parseInt(args[1], 10);
        if (!(n >= 1 && n <= 100)) return m.reply(`Usage: ${P()}autoreact chance <1-100>  (percent of messages)`);
        a.chance = n; st.save();
      } else if (sub !== 'status') return m.reply(`Usage: ${P()}autoreact on | off | set <emojis> | chance <1-100> | status`);
      await m.reply(`${S.head('AUTO-REACT')}\nstatus  ${a.on ? 'on' : 'off'}\nemojis  ${a.emojis.join(' ')}\nchance  ${a.chance}% of messages (at most one every 8 seconds)`);
    },
  }),

  cmd({
    commands: ['del', 'delete'], description: 'Delete a message (the bot\'s own, or anyone\'s if the bot is admin)', permission: 'admin',
    usage: '{p}del  (reply to the message)', examples: ['{p}del'],
    run: async (sock, m) => {
      if (!m.quoted) return needReply(m, 'del');
      const k = m.quoted.key;
      if (!k.fromMe && !(m.isGroup && (await groups.botIsAdmin(sock, m.chat)))) return m.reply('I can only delete my own messages, unless I am a group admin.');
      await sock.sendMessage(m.chat, { delete: k.fromMe ? k : { remoteJid: m.chat, fromMe: false, id: k.id, participant: k.participant } });
    },
  }),

  cmd({
    commands: ['forward', 'fwd'], description: 'Forward the replied message to a chat, number or group', permission: 'sudo',
    usage: '{p}forward <here | me | number | g:group name>  (reply to a message)', examples: ['{p}forward me', '{p}forward 2348012345678', '{p}forward g:Class 300'],
    run: async (sock, m, args) => {
      if (!m.quoted) return needReply(m, 'forward');
      const t = await auto.resolveTarget(sock, m.chat, args.join(' '));
      if (t.error) return m.reply(t.error);
      await sock.sendMessage(t.jid, { forward: { key: m.quoted.key, message: m.quoted.message } });
      if (t.jid !== m.chat) await m.reply(`Forwarded to ${t.label}.`);
    },
  }),

  cmd({
    commands: ['say', 'echo'], description: 'Make the bot send a message', permission: 'sudo',
    usage: '{p}say <text>', examples: ['{p}say Meeting at 5pm'],
    run: async (sock, m, args) => {
      const text = rawArgs(m, args);
      if (!text) return m.reply(`Usage: ${P()}say <text>`);
      await sock.sendMessage(m.chat, { text: text.slice(0, 4000) });
    },
  }),

  cmd({
    commands: ['edit'], description: 'Edit one of the bot\'s own messages', permission: 'sudo',
    usage: '{p}edit <new text>  (reply to the bot\'s message)', examples: ['{p}edit Meeting moved to 6pm'],
    run: async (sock, m, args) => {
      const text = rawArgs(m, args);
      if (!m.quoted || !m.quoted.key.fromMe) return m.reply(`Reply to one of my messages with ${P()}edit <new text>.`);
      if (!text) return m.reply(`Usage: ${P()}edit <new text>`);
      await sock.sendMessage(m.chat, { text: text.slice(0, 4000), edit: m.quoted.key });
    },
  }),

  cmd({
    commands: ['pin'], description: 'Pin the replied message', permission: 'admin',
    usage: '{p}pin [24h | 7d | 30d]  (reply to a message)', examples: ['{p}pin', '{p}pin 7d'],
    run: async (sock, m, args) => {
      if (!m.quoted) return needReply(m, 'pin');
      const secs = { '24h': 86400, '7d': 604800, '30d': 2592000 }[(args[0] || '24h').toLowerCase()];
      if (!secs) return m.reply(`Choose 24h, 7d or 30d.`);
      if (m.isGroup && !(await groups.botIsAdmin(sock, m.chat))) return m.reply('I need to be a group admin to pin messages.');
      await sock.sendMessage(m.chat, { pin: m.quoted.key, type: 1, time: secs });
    },
  }),
  cmd({
    commands: ['unpin'], description: 'Unpin the replied message', permission: 'admin',
    usage: '{p}unpin  (reply to the pinned message)', examples: ['{p}unpin'],
    run: async (sock, m) => {
      if (!m.quoted) return needReply(m, 'unpin');
      if (m.isGroup && !(await groups.botIsAdmin(sock, m.chat))) return m.reply('I need to be a group admin to unpin messages.');
      await sock.sendMessage(m.chat, { pin: m.quoted.key, type: 2 });
    },
  }),
];
