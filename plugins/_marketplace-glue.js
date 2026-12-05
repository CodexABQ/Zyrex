'use strict';
/** Connects the marketplace engine to this bot: baileys, group status, album tracking, reconnects. */
const core = require('../src/core');
const config = require('../src/config');
const mp = require('../lib/marketplace');

// Group status (the "status" shown inside a group) - the same message the WhatsApp app creates.
// It must carry a messageSecret (outside AND inside the wrapper) and, for text, the isGroupStatus flag;
// without them WhatsApp accepts the message but never shows it in the group.
const crypto = require('crypto');
const toArgb = (c) => (typeof c === 'number' ? c >>> 0 : parseInt(`FF${String(c || '').replace(/^#/, '').padStart(6, '0')}`.slice(-8), 16) >>> 0);

async function postGroupStatus(sock, jid, content) {
  const lib = await core.baileys();
  const { generateWAMessageContent, generateWAMessageFromContent } = lib;
  const media = content.image ? 'image' : content.video ? 'video' : null;
  let inner;
  if (media) {
    inner = await generateWAMessageContent({ [media]: content[media], mimetype: content.mimetype, caption: content.caption || '' }, { upload: sock.waUploadToServer });
    const mm = inner[`${media}Message`];
    if (mm) mm.contextInfo = { ...(mm.contextInfo || {}), isGroupStatus: true };      // same flag the text status carries
    else throw new Error('could not prepare the media for a group status');
  } else {
    const bg = content.backgroundColor ? toArgb(content.backgroundColor) : (0xff000000 + Math.floor(Math.random() * 0xffffff)) >>> 0;
    inner = { extendedTextMessage: { text: content.text || '', backgroundArgb: bg, textArgb: 0xffffffff, font: 2, contextInfo: { isGroupStatus: true } } };
  }
  const messageSecret = crypto.randomBytes(32);
  const msg = generateWAMessageFromContent(jid, {
    messageContextInfo: { messageSecret },
    groupStatusMessageV2: { message: { ...inner, messageContextInfo: { messageSecret } } },
  }, { userJid: sock.user && sock.user.id });
  await sock.relayMessage(jid, msg.message, { messageId: msg.key.id });
  return msg;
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
