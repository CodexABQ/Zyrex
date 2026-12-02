'use strict';
const core = require('../src/core');
const config = require('../src/config');
const media = require('../src/media');
const stk = require('../src/stickerlib');
const binds = require('../src/stickercmds');
const { registry } = require('../src/loader');

const packInfo = (args, raw) => {
  const t = String(raw || '').trim();
  if (!t) return { pack: config.BOT_NAME, author: config.STICKER_AUTHOR || 'Codex' };
  const [pack, author] = t.split('|').map((x) => x.trim());
  return { pack: pack || config.BOT_NAME, author: author || config.STICKER_AUTHOR || 'Codex' };
};
const restOf = (m) => String(m.text || '').replace(/^\s*\S+[ \t]*/, '').trim();

module.exports = [
  {
    commands: ['sticker', 's', 'stiker'], description: 'Make a sticker from an image, video or gif (reply or send with caption)', category: 'sticker', permission: 'all',
    run: async (sock, m, args) => {
      const found = media.findNode(m);
      if (!found || !['image', 'video', 'sticker'].includes(found.kind)) return m.reply(`Reply to an image, video or gif with *${config.PREFIX}sticker*, or send one with ${config.PREFIX}sticker as the caption.\nCustom name: *${config.PREFIX}sticker Pack | Author*`);
      if (found.kind === 'video' && (found.node.seconds || 0) > 20) return m.reply('That video is too long. Use one under 20 seconds.');
      const lib = await core.baileys();
      const buf = await media.download(lib, found);
      let out;
      try { out = await stk.make(buf, found.kind, found.node.mimetype, packInfo(args, restOf(m))); }
      catch (e) { return m.reply(`Could not make the sticker: ${e.message}`); }
      await sock.sendMessage(m.chat, { sticker: out }, { quoted: m._raw });
    },
  },
  {
    commands: ['toimg', 'toimage'], description: 'Turn a sticker back into a picture', category: 'sticker', permission: 'all',
    run: async (sock, m) => {
      const found = media.findNode(m);
      if (!found || found.kind !== 'sticker') return m.reply(`Reply to a sticker with *${config.PREFIX}toimg*.`);
      if (found.node.isAnimated) return m.reply('That sticker is animated; only still stickers can become pictures.');
      const lib = await core.baileys();
      const png = await stk.toPng(await media.download(lib, found));
      await sock.sendMessage(m.chat, { image: png }, { quoted: m._raw });
    },
  },
  {
    commands: ['setcmd', 'addcmd'], description: 'Bind a sticker to a command: reply to a sticker with .setcmd <command>', category: 'sticker', permission: 'owner',
    run: async (sock, m) => {
      const found = media.findNode(m);
      const want = restOf(m);
      if (!found || found.kind !== 'sticker') return m.reply(`Reply to a sticker with *${config.PREFIX}setcmd <command>*\nExample: *${config.PREFIX}setcmd mppost go*  then sending that sticker runs it.`);
      if (!want) return m.reply(`Tell me which command: *${config.PREFIX}setcmd mpsell*`);
      const name = want.split(/\s+/)[0].toLowerCase();
      if (!registry.commands.has(name)) return m.reply(`There is no command called "${name}". Check *${config.PREFIX}menu*.`);
      const sha = media.shaOf(found.node);
      if (!sha) return m.reply('That sticker cannot be identified. Send it again and retry.');
      binds.set(sha, want);
      await m.reply(`Done. That sticker now runs *${config.PREFIX}${want}*.\nSend it (or reply to something with it) to use it.`);
    },
  },
  {
    commands: ['delcmd', 'unsetcmd'], description: 'Unbind a sticker (reply to it) or a command (.delcmd <command>)', category: 'sticker', permission: 'owner',
    run: async (sock, m) => {
      const found = media.findNode(m);
      const want = restOf(m).toLowerCase();
      if (found && found.kind === 'sticker') {
        const had = binds.del(media.shaOf(found.node));
        return m.reply(had ? 'That sticker no longer runs a command.' : 'That sticker was not bound to anything.');
      }
      if (want) { const n = binds.delByCommand(want.split(/\s+/)[0]); return m.reply(n ? `Removed ${n} sticker${n === 1 ? '' : 's'} bound to ${want}.` : `No sticker is bound to ${want}.`); }
      await m.reply(`Reply to the sticker with *${config.PREFIX}delcmd*, or use *${config.PREFIX}delcmd <command>*.`);
    },
  },
  {
    commands: ['listcmd', 'stickercmds'], description: 'Commands that stickers run', category: 'sticker', permission: 'owner',
    run: async (sock, m) => {
      const all = Object.values(binds.all());
      if (!all.length) return m.reply(`No sticker commands yet. Reply to a sticker with *${config.PREFIX}setcmd <command>*.`);
      const count = {};
      for (const c of all) count[c] = (count[c] || 0) + 1;
      await m.reply(['Sticker commands', ...Object.entries(count).map(([c, n]) => `  ${config.PREFIX}${c}   (${n} sticker${n === 1 ? '' : 's'})`)].join('\n'));
    },
  },
];
