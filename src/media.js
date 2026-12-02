'use strict';
/** Find and download the media a message carries (or the one it replies to). */
const message = require('./message');

const KINDS = { imageMessage: 'image', videoMessage: 'video', stickerMessage: 'sticker', audioMessage: 'audio', documentMessage: 'document' };

function findNode(m) {
  const own = message.unwrap(m.message);
  const q = m.quoted ? message.unwrap(m.quoted.message) : null;
  for (const c of [own, q]) {
    if (!c) continue;
    for (const [type, kind] of Object.entries(KINDS)) if (c[type]) return { node: c[type], kind, type };
  }
  return null;
}

async function download(lib, found) {
  const stream = await lib.downloadContentFromMessage(found.node, found.kind);
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

const shaOf = (node) => (node && node.fileSha256 ? Buffer.from(node.fileSha256).toString('base64') : null);

module.exports = { findNode, download, shaOf };
