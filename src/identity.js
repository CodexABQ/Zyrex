'use strict';
/**
 * Who is this message from?  WhatsApp now hides numbers behind "LID" ids in many chats, which is the
 * classic reason a bot "ignores" DMs: it compares the LID to the owner's phone number and decides
 * the sender is a stranger.  This module resolves both forms and remembers LID <-> number pairs.
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');

const FILE = path.join(config.DB_DIR, 'lid-map.json');
let map = {};
try { map = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { map = {}; }
let dirty = false;
setInterval(() => { if (dirty) { dirty = false; try { fs.mkdirSync(config.DB_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(map)); } catch { /* ignore */ } } }, 5000).unref();

const digits = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const isLid = (j) => /@lid$/.test(String(j || ''));
const isPn = (j) => /@s\.whatsapp\.net$/.test(String(j || ''));

function learn(lid, pn) {
  const l = digits(lid), p = digits(pn);
  if (!l || !p || l === p) return;
  if (map[l] !== p) { map[l] = p; dirty = true; }
}

/** Phone-number digits for any jid (pn jid → itself; lid → learned number, else null). */
function numberOf(jid) {
  if (!jid) return null;
  if (isPn(jid)) return digits(jid);
  if (isLid(jid)) return map[digits(jid)] || null;
  return digits(jid) || null;
}

/** Call with each incoming key so pairs are learned from what WhatsApp already tells us. */
function learnFromKey(key) {
  if (!key) return;
  learn(key.participant, key.participantAlt);
  learn(key.participantAlt, key.participant);
  learn(key.remoteJid, key.remoteJidAlt);
  learn(key.remoteJidAlt, key.remoteJid);
  for (const k of ['senderPn', 'participantPn']) if (key[k]) { learn(key.participant || key.remoteJid, key[k]); }
}

/** Ask Baileys' own mapping store when we don't know yet. */
async function resolve(sock, jid) {
  const known = numberOf(jid);
  if (known || !isLid(jid)) return known;
  try {
    const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(jid);
    if (pn) { learn(jid, pn); return numberOf(jid); }
  } catch { /* ignore */ }
  return null;
}

/** Is this sender the owner? Works with numbers, LIDs, and messages sent from the bot's own phone. */
async function isOwner(sock, key, sender) {
  if (key?.fromMe) return true;
  const mine = new Set([...config.OWNER, digits(sock?.user?.id)].filter(Boolean));
  const myLid = digits(sock?.user?.lid);
  if (myLid && digits(sender) === myLid) return true;
  const n = await resolve(sock, sender);
  if (n && mine.has(n)) return true;
  const alt = key?.participantAlt || key?.remoteJidAlt;
  if (alt && mine.has(digits(alt))) return true;
  return false;
}

module.exports = { digits, isLid, isPn, learn, learnFromKey, numberOf, resolve, isOwner };
