'use strict';
/** Who does a command point at?  An @mention, else the sender of the replied-to message, else a number in the text. */
const identity = require('./identity');

async function resolveUser(sock, m, args = []) {
  let jid = (m.mentions || [])[0] || (m.quoted && m.quoted.sender) || null;
  if (!jid) {
    const d = (args || []).map((a) => String(a).replace(/\D/g, '')).find((x) => x.length >= 7 && x.length <= 15);
    if (d) jid = `${d}@s.whatsapp.net`;
  }
  if (!jid) return null;
  const number = await identity.resolve(sock, jid);
  const id = number || identity.digits(jid);
  return { jid, number, id, hidden: !number };
}
const label = (u) => (u.number ? `+${u.number}` : `hidden id ${u.id}`);

module.exports = { resolveUser, label };
