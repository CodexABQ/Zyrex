'use strict';
/** Turns a raw Baileys message into the small, predictable object commands work with. */
const identity = require('./identity');

const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage'];
function unwrap(message) {
  let m = message;
  for (let i = 0; m && i < 6; i++) {
    const k = WRAPPERS.find((w) => m[w]);
    if (!k) break;
    m = m[k].message || m[k];
  }
  return m || null;
}
const typeOf = (c) => (c ? Object.keys(c).find((k) => k !== 'messageContextInfo' && k !== 'senderKeyDistributionMessage') : undefined);

function textOf(c) {
  if (!c) return '';
  return (
    c.conversation ||
    c.extendedTextMessage?.text ||
    c.imageMessage?.caption || c.videoMessage?.caption || c.documentMessage?.caption ||
    c.buttonsResponseMessage?.selectedButtonId ||
    c.listResponseMessage?.singleSelectReply?.selectedRowId ||
    c.templateButtonReplyMessage?.selectedId ||
    ''
  );
}
const contextOf = (c) => { const t = typeOf(c); return t && c[t] && typeof c[t] === 'object' ? c[t].contextInfo : undefined; };

function build(sock, raw) {
  const key = raw.key || {};
  const chat = key.remoteJid;
  const isGroup = /@g\.us$/.test(chat || '');
  const content = unwrap(raw.message);
  const mtype = typeOf(content);
  const me = sock.user?.id ? `${identity.digits(sock.user.id)}@s.whatsapp.net` : undefined;
  const sender = isGroup ? (key.participant || raw.participant) : (key.fromMe ? me : chat);
  const text = textOf(content);

  let quoted = null;
  const ctx = contextOf(content);
  if (ctx && ctx.quotedMessage) {
    const qc = unwrap(ctx.quotedMessage);
    const qt = typeOf(qc);
    quoted = {
      sender: ctx.participant || chat,
      key: { id: ctx.stanzaId, remoteJid: chat, participant: ctx.participant, fromMe: !!ctx.participant && identity.digits(ctx.participant) === identity.digits(sock.user?.id) },
      message: ctx.quotedMessage,
      mtype: qt,
      caption: qc?.imageMessage?.caption || qc?.videoMessage?.caption || qc?.documentMessage?.caption || '',
      text: textOf(qc),
    };
  }
  return { key, chat, sender, isGroup, message: raw.message, content, mtype, text, quoted, mentions: (ctx && ctx.mentionedJid) || [], pushName: raw.pushName || '', _raw: raw };
}

module.exports = { unwrap, typeOf, textOf, build };
