'use strict';
/** Connects the marketplace engine to this bot: baileys, group status, album tracking, reconnects. */
const core = require('../src/core');
const config = require('../src/config');
const mp = require('../lib/marketplace');

// Group status (the "status" shown inside a group) — same message the WhatsApp app creates.
async function postGroupStatus(sock, jid, content) {
  const lib = await core.baileys();
  const { generateWAMessageFromContent, proto, prepareWAMessageMedia } = lib;
  const media = content.image ? 'image' : content.video ? 'video' : null;
  let message;
  if (media) {
    const prepared = await prepareWAMessageMedia({ [media]: content[media], caption: content.caption || '' }, { upload: sock.waUploadToServer });
    message = media === 'video' ? { videoMessage: prepared.videoMessage } : { imageMessage: prepared.imageMessage };
  } else {
    const bg = content.backgroundColor || (0xff000000 + Math.floor(Math.random() * 0xffffff));
    message = { extendedTextMessage: { text: content.text || '', backgroundArgb: bg, font: 2 } };
  }
  const msg = generateWAMessageFromContent(jid, proto.Message.fromObject({ groupStatusMessageV2: { message } }), { userJid: sock.user.id });
  await sock.relayMessage(jid, msg.message, { messageId: msg.key.id });
}

mp.configure({
  baileys: () => core.baileys(),
  groupStatus: postGroupStatus,
  timezone: () => config.TIMEZONE,
});

const ready = mp.hydrate().then(() => console.log('[marketplace] ready')).catch((e) => console.log('[marketplace] storage init:', e.message));

module.exports = [
  // every message: remember album photos so "reply to one photo = the whole album" works
  { hook: async (sock, m) => { try { await ready; mp.attachFallback(sock); mp.trackAlbumChild({ key: m.key, message: m.message }); } catch { /* never disturb message flow */ } } },
  // every (re)connect: hand the live bot to the engine so smart posting / expiry alerts keep running
  { onOpen: async () => { await ready; mp.attach(core.bot); } },
];
