'use strict';
/**
 * Marketplace engine (v2) — storage, media, native albums, posting runs and the
 * smart daily poster. The commands live in plugins/marketplace.js.
 *
 * Data (same files as before, so existing listings carry over untouched):
 *   database/marketplace_listings.json   { "S4K9P": { id, type, caption, ownerNumber, media[], status, ... } }
 *   database/marketplace_groups.json     [ "1203...@g.us", ... ]
 *   database/marketplace_msgmap.json     { "<sent message id>": "<item id>" }
 *   database/marketplace_groupnames.json { "<jid>": "<name>" }
 *   database/marketplace_smart.json      smart poster settings + today's plan
 *   media/marketplace/<ID>/<file>        the photos / videos
 *
 * Wiring (one line in lib/connection.js, right after `_pipeMark(bot, "idle");`):
 *   try { require("./marketplace").attach(bot); } catch (e) { console.log("marketplace:", e.message); }
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const ROOT = process.env.CODEX_PROJECT_ROOT || path.join(__dirname, '..');
const DB_DIR = process.env.MP_DATA_DIR || path.join(ROOT, 'database');
const MEDIA_DIR = process.env.MP_MEDIA_DIR || path.join(ROOT, 'media', 'marketplace');

// Host-specific pieces are injected (see configure()); the defaults below are for the Codex-AI bot.
const HOOKS = {
  baileys: async () => { const b = require('./baileys'); if (typeof b.__load === 'function') await b.__load(); return b; },
  groupStatus: null,           // async (sock, jid, { text, backgroundColor } | { image|video, mimetype, caption })
  timezone: null,              // () => 'Africa/Lagos'
  groupMeta: null,             // async (sock, chatJid) => group metadata
  mirror: null,                // { get(name) -> Promise<object|undefined>, set(name, jsonString) -> Promise }  (optional remote copy)
};
function configure(opts = {}) { Object.assign(HOOKS, opts); }
const F = {
  listings: path.join(DB_DIR, 'marketplace_listings.json'),
  groups: path.join(DB_DIR, 'marketplace_groups.json'),
  msgmap: path.join(DB_DIR, 'marketplace_msgmap.json'),
  names: path.join(DB_DIR, 'marketplace_groupnames.json'),
  smart: path.join(DB_DIR, 'marketplace_smart.json'),
  settings: path.join(DB_DIR, 'marketplace_settings.json'),
};

const CFG = {
  MAX_MEDIA: 10,                       // photos/videos per listing (one album)
  MAX_FILE_BYTES: 64 * 1024 * 1024,
  INACTIVE_DAYS: 3,                    // !mpremove'd items are deleted after this
  MSGMAP_MAX: 4000,
  // Pacing (ms). "safe" is the default: slow and irregular on purpose, to look like a person and avoid bans.
  PROFILES: {
    safe:   { send: [8000, 20000], item: [30000, 90000], restEvery: [8, 10],  rest: [60000, 180000] },
    normal: { send: [5000, 12000], item: [15000, 40000], restEvery: [12, 15], rest: [30000, 90000] },
    fast:   { send: [2500, 5500],  item: [4000, 8000],   restEvery: [0, 0],   rest: [0, 0] },
  },
  PACE: null,                          // tests can force a profile here
  ALBUM_GAP: [500, 1100],
  REQUEST_TWICE_GAP: [3000, 6000],     // a text-only request is sent twice, this far apart
  GROUP_FAIL_LIMIT: 3,                 // listings in a row a group may fail (after retries) before it is dropped for the run
  GROUP_RETRY_ROUNDS: 3,               // extra passes over the groups that failed for a listing
  GROUP_RETRY_WAIT: [30000, 90000, 180000],
  AUTOPAUSE_FAILS: 5,                  // this many groups in a row failing (not locked/left) pauses the run
  DEFAULT_EXPIRY_DAYS: 7,              // counted from the FIRST post of a listing
  EXPIRY_WARN_MS: 24 * 3600 * 1000,
  EXPIRED_DELETE_DAYS: 5,              // expired listings are kept this long before they are deleted
  EXPIRY_CHECK_MS: 10 * 60 * 1000,
  SMART_MAX_ITEMS: 40,
  SMART_RETRY_MIN: 10,
  SMART_MAX_RETRIES: 3,
  DEFAULT_WINDOW: { from: '09:00', to: '12:30' },
  ALBUM_TTL: 6 * 3600 * 1000,          // how long received albums stay in memory
  ALBUM_MAX: 300,
  STATUS_MAX_MEDIA: 3,
  RETRY: { conn: 6000, other: 2500, rate: 45000 },   // back-off per attempt (ms)
  OPEN_WAIT_MS: 90000,                 // how long a send waits for a dropped connection to come back
};

// ───────────────────────────── small helpers ─────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
const jitter = (pair) => rnd(pair[0], pair[1]);
const digits = (s) => String(s || '').replace(/\D/g, '');
/** phone/LID digits of a JID, WITHOUT the device part ("2348...:12@s.whatsapp.net" -> "2348...") */
const idDigits = (s) => String(s || '').replace(/:\d+(?=@)/, '').replace(/@.*$/, '').replace(/\D/g, '');
const log = (...a) => console.log('[marketplace]', ...a);
const bareJid = (j) => String(j || '').replace(/:\d+@/, '@');
const cleanId = (s) => String(s || '').trim().replace(/^#/, '').toUpperCase();
const ID_RE = /^[SR][A-Z0-9]{4}$/;
const GJID_RE = /^\d{5,}(-\d+)?@g\.us$/;
const INVITE_RE = /chat\.whatsapp\.com\/([A-Za-z0-9]{10,})/i;

/** Any number the admin types → digits with country code (Nigeria assumed for local 0xxx numbers). */
function normNumber(input) {
  let d = digits(input);
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = '234' + d.slice(1);
  else if (d.length === 10 && /^[789]/.test(d)) d = '234' + d;
  return d.length >= 8 && d.length <= 15 ? d : '';
}

// ───────────────────────────── JSON stores ─────────────────────────────
// In-memory copy is authoritative; every change is written atomically (tmp + rename),
// writes are queued so two saves can never interleave. A corrupt file is backed up, not lost.
function makeStore(file, fallback, name) {
  let data;
  let chain = Promise.resolve();
  let timer = null;
  const load = () => {
    if (data !== undefined) return data;
    let raw = null;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { /* not created yet */ }
    if (raw === null) { data = fallback(); return data; }
    try { data = JSON.parse(raw); } catch (e) {
      try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      log(`${path.basename(file)} was unreadable (${e.message}) — backed it up and started fresh`);
      data = fallback();
    }
    const fb = fallback();
    if (data === null || typeof data !== 'object' || Array.isArray(data) !== Array.isArray(fb)) data = fb;
    return data;
  };
  const save = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    const snap = JSON.stringify(load(), null, 2);
    chain = chain.then(async () => {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, snap);
      await fsp.rename(tmp, file);
    }).catch((e) => log(`could not save ${path.basename(file)}: ${e.message}`));
    if (name) chain = chain.then(() => HOOKS.mirror?.set(name, snap)).catch((e) => log(`remote copy of ${name} failed: ${e.message}`));
    return chain;
  };
  const replace = (obj) => { data = obj; };
  const exists = () => { try { return fs.existsSync(file); } catch { return false; } };
  const saveSoon = (ms = 2000) => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; save(); }, ms);
    timer.unref?.();
  };
  return { load, save, saveSoon, replace, exists, name };
}
const S = {
  listings: makeStore(F.listings, () => ({}), 'listings'),
  groups: makeStore(F.groups, () => [], 'groups'),
  msgmap: makeStore(F.msgmap, () => ({}), 'msgmap'),
  names: makeStore(F.names, () => ({}), 'names'),
  smart: makeStore(F.smart, () => ({}), 'smart'),
  settings: makeStore(F.settings, () => ({}), 'settings'),
};

/**
 * With a remote copy configured (e.g. MongoDB), pull it at start: the remote copy wins when it exists,
 * otherwise whatever is on disk is pushed up once. Call (and await) before first use. Never throws.
 */
async function hydrate() {
  if (!HOOKS.mirror) return false;
  let ok = false;
  for (const st of Object.values(S)) {
    try {
      const remote = await HOOKS.mirror.get(st.name);
      if (remote && typeof remote === 'object') { st.replace(remote); ok = true; }
      else if (st.exists()) { await HOOKS.mirror.set(st.name, JSON.stringify(st.load())); }
    } catch (e) { log(`remote copy of ${st.name} unavailable (${e.message}) — using local files`); }
  }
  return ok;
}

// ───────────────────────────── listings ─────────────────────────────
const items = () => S.listings.load();
const getItem = (id) => items()[cleanId(id)] || null;

function newId(type) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const all = items();
  for (;;) {
    let id = type === 'request' ? 'R' : 'S';
    for (let i = 0; i < 4; i++) id += chars[crypto.randomInt(chars.length)];
    if (!all[id]) return id;
  }
}

const MIME_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/3gpp': '.3gp', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/x-matroska': '.mkv' };
const EXT_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.3gp': 'video/3gpp', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska' };
const extFor = (mime, kind) => MIME_EXT[String(mime || '').toLowerCase()] || (kind === 'video' ? '.mp4' : '.jpg');

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const itemDir = (id) => path.join(MEDIA_DIR, id);

/** Write media files for an item; returns the new media entries (duplicates skipped). */
async function writeMedia(item, files) {
  const dir = itemDir(item.id);
  await fsp.mkdir(dir, { recursive: true });
  const have = new Set((item.media || []).map((m) => m.hash).filter(Boolean));
  const added = [];
  let dup = 0;
  for (const f of files) {
    if (!f.buffer || f.buffer.length < 100) continue;
    const hash = sha1(f.buffer);
    if (have.has(hash)) { dup++; continue; }
    if ((item.media || []).length + added.length >= CFG.MAX_MEDIA) break;
    have.add(hash);
    const filename = `${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}${extFor(f.mimetype, f.kind)}`;
    await fsp.writeFile(path.join(dir, filename), f.buffer);
    added.push({ filename, kind: f.kind, mimetype: f.mimetype || (f.kind === 'video' ? 'video/mp4' : 'image/jpeg'), hash });
  }
  return { added, dup };
}

async function createItem({ type, caption = '', ownerNumber = '', files = [], sourceIds = [] }) {
  const id = newId(type);
  const now = Date.now();
  const item = { id, type, caption, ownerNumber, mediaCount: 0, media: [], status: 'active', createdAt: now, updatedAt: now, inactiveAt: null, lastPostedAt: null, firstPostedAt: null, postCount: 0, lastPost: null, expiry: null, expiredAt: null, warnedAt: null, sourceIds: sourceIds.slice(0, 20) };
  if (files.length) {
    const w = await writeMedia(item, files);
    item.media = w.added;
    item.mediaCount = item.media.length;
  }
  items()[id] = item;
  await S.listings.save();
  return item;
}

async function addMedia(id, files, sourceIds = []) {
  const item = getItem(id);
  if (!item) throw new Error('Listing not found');
  const w = await writeMedia(item, files);
  item.media = [...(item.media || []), ...w.added];
  item.mediaCount = item.media.length;
  item.updatedAt = Date.now();
  if (sourceIds.length) item.sourceIds = [...new Set([...(item.sourceIds || []), ...sourceIds])].slice(-30);
  await S.listings.save();
  return { added: w.added.length, dup: w.dup, total: item.media.length, full: item.media.length >= CFG.MAX_MEDIA };
}

/** Remove media by position (1-based) or all of it; the files are deleted from disk. */
async function removeMedia(id, which) {
  const item = getItem(id);
  if (!item) throw new Error('Listing not found');
  const list = item.media || [];
  const idx = which === 'all' ? list.map((_, i) => i) : [...new Set(which)].filter((n) => n >= 1 && n <= list.length).map((n) => n - 1);
  const gone = idx.map((i) => list[i]);
  for (const m of gone) { try { await fsp.rm(path.join(itemDir(id), m.filename), { force: true }); } catch { /* ignore */ } }
  const drop = new Set(idx);
  item.media = list.filter((_, i) => !drop.has(i));
  item.mediaCount = item.media.length;
  item.updatedAt = Date.now();
  await S.listings.save();
  return { removed: gone.length, left: item.media.length, ignored: which === 'all' ? 0 : [...new Set(which)].length - gone.length };
}

async function updateItem(id, patch) {
  const item = getItem(id);
  if (!item) return null;
  Object.assign(item, patch, { updatedAt: Date.now() });
  await S.listings.save();
  return item;
}

async function setInactive(id) {
  return updateItem(id, { status: 'inactive', inactiveAt: Date.now() });
}
async function setActive(id) {
  return updateItem(id, { status: 'active', inactiveAt: null });
}

/** Archive = a store shelf: kept for good, never posted, never expires, never auto-deleted. */
async function archiveItem(id) {
  const it = getItem(id);
  if (!it) return null;
  if (it.status === 'archived') return it;
  return updateItem(it.id, { status: 'archived', archivedAt: Date.now(), inactiveAt: null, expiredAt: null, warnedAt: null, delWarnedAt: null });
}
/** Back from the shelf: active again, and its expiry clock starts again at its next first post. */
async function unarchiveItem(id) {
  const it = getItem(id);
  if (!it || it.status !== 'archived') return null;
  return updateItem(it.id, { status: 'active', archivedAt: null, firstPostedAt: null, warnedAt: null, delWarnedAt: null });
}
/** kind: 'all' | 'sell' | 'request' — active listings only */
async function archiveMany(kind) {
  const ids = activeItems(kind === 'all' ? undefined : kind).map((i) => i.id);
  for (const id of ids) await archiveItem(id);
  return ids;
}
async function unarchiveMany(kind) {
  const ids = Object.values(items()).filter((i) => i.status === 'archived' && (kind === 'all' || i.type === kind)).map((i) => i.id);
  for (const id of ids) await unarchiveItem(id);
  return ids;
}

async function deleteItem(id) {
  id = cleanId(id);
  const all = items();
  if (!all[id]) return false;
  delete all[id];
  const map = S.msgmap.load();
  for (const k of Object.keys(map)) if (map[k] === id) delete map[k];
  await Promise.all([S.listings.save(), S.msgmap.save()]);
  try { await fsp.rm(itemDir(id), { recursive: true, force: true }); } catch { /* ignore */ }
  return true;
}

async function purgeInactive() {
  const cutoff = Date.now() - CFG.INACTIVE_DAYS * 86400000;
  const gone = [];
  for (const it of Object.values(items())) {
    if (it.status === 'inactive' && it.inactiveAt && it.inactiveAt < cutoff) gone.push(it.id);
  }
  for (const id of gone) await deleteItem(id);
  return gone;
}

/** Read an item's media from disk. */
async function readMedia(item) {
  const files = [];
  let missing = 0;
  let list = item.media || [];
  if (!list.length) {                                   // items saved by older versions: media only on disk
    try { list = (await fsp.readdir(itemDir(item.id))).filter((f) => /\.(jpe?g|png|webp|mp4)$/i.test(f)).sort().map((filename) => ({ filename })); } catch { list = []; }
  }
  for (const m of list) {
    try {
      const buffer = await fsp.readFile(path.join(itemDir(item.id), path.basename(m.filename)));
      if (buffer.length < 100) { missing++; continue; }
      const ext = path.extname(m.filename).toLowerCase();
      const kind = m.kind || (String(EXT_MIME[ext] || '').startsWith('video') ? 'video' : 'image');
      files.push({ buffer, kind, mimetype: m.mimetype || EXT_MIME[ext] || (kind === 'video' ? 'video/mp4' : 'image/jpeg') });
    } catch { missing++; }
  }
  return { files, missing };
}

const activeItems = (type) => Object.values(items())
  .filter((i) => (!i.status || i.status === 'active') && (!type || i.type === type))
  .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

// ───────────────────────────── groups ─────────────────────────────
const groupList = () => S.groups.load();
async function addGroups(jids) {
  const list = groupList();
  const added = [];
  for (const j of jids) if (!list.includes(j)) { list.push(j); added.push(j); }
  if (added.length) await S.groups.save();
  return added;
}
async function removeGroups(jids) {
  const list = groupList();
  const removed = [];
  for (const j of jids) { const i = list.indexOf(j); if (i >= 0) { list.splice(i, 1); removed.push(j); } }
  if (removed.length) await S.groups.save();
  return removed;
}
async function clearGroups() {
  const n = groupList().length;
  groupList().length = 0;
  await S.groups.save();
  return n;
}

let nameCache = { at: 0, map: null };
const knownName = (jid) => S.names.load()[jid] || null;
async function groupNames(getSock, force = false) {
  if (!force && nameCache.map && Date.now() - nameCache.at < 60000) return nameCache.map;
  try {
    const sock = getSock();
    const all = await sock.groupFetchAllParticipating();
    const map = {};
    const names = S.names.load();
    let changed = false;
    for (const [jid, meta] of Object.entries(all || {})) {
      map[jid] = meta?.subject || jid;
      if (meta?.subject && names[jid] !== meta.subject) { names[jid] = meta.subject; changed = true; }
    }
    if (changed) S.names.saveSoon();
    if (Object.keys(map).length) nameCache = { at: Date.now(), map };
    return map;
  } catch { return nameCache.map || null; }
}
const nameOf = (jid, map) => (map && map[jid]) || knownName(jid) || null;

/** JID, bare group id, or invite link → group JID. */
async function resolveGroup(getSock, token) {
  const t = String(token || '').trim();
  if (GJID_RE.test(t)) return t;
  if (/^\d{10,}(-\d+)?$/.test(t)) return `${t}@g.us`;
  const m = t.match(INVITE_RE);
  if (m) {
    const info = await getSock().groupGetInviteInfo(m[1]);
    const id = info?.id || '';
    if (!id) throw new Error('Could not read that invite link');
    return id.endsWith('@g.us') ? id : `${id}@g.us`;
  }
  throw new Error(`"${t}" is not a group JID or invite link`);
}
const looksLikeTarget = (t) => GJID_RE.test(t) || /^\d{10,}(-\d+)?$/.test(t) || INVITE_RE.test(t);

// ───────────────────────────── message map ─────────────────────────────
function recordSent(itemId, ids) {
  const map = S.msgmap.load();
  for (const id of ids || []) if (id) map[id] = itemId;
  const keys = Object.keys(map);
  if (keys.length > CFG.MSGMAP_MAX) for (const k of keys.slice(0, keys.length - CFG.MSGMAP_MAX)) delete map[k];
  S.msgmap.saveSoon();
}
/** Which listing does a replied-to message belong to? (a post the bot sent, or the original photo) */
function findItemByMessageId(id) {
  if (!id) return null;
  const direct = S.msgmap.load()[id];
  if (direct && getItem(direct)) return getItem(direct);
  for (const it of Object.values(items())) if ((it.sourceIds || []).includes(id)) return it;
  return null;
}

/** Which listing does a replied-to message point at?  Checks the message map first (confirmations, ID
 *  messages, posts, original media), then any listing ID written in the replied-to text itself. */
function itemFromQuoted(q) {
  if (!q) return null;
  const byMsg = findItemByMessageId(q.key?.id);
  if (byMsg) return byMsg;
  const msg = q.message || {};
  const inner = unwrap(msg) || msg;
  const text = String(inner.conversation || inner.extendedTextMessage?.text || inner.imageMessage?.caption || inner.videoMessage?.caption || q.text || q.caption || '');
  const ids = [...text.toUpperCase().matchAll(/(?<![A-Z0-9])[SR][A-Z0-9]{4}(?![A-Z0-9])/g)].map((x) => x[0]).filter((id) => items()[id]);
  return ids.length ? items()[ids[0]] : null;
}

// ───────────────────────────── incoming media ─────────────────────────────
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage'];
function unwrap(message) {
  let cur = message;
  for (let i = 0; i < 5 && cur; i++) {
    const w = WRAPPERS.find((k) => cur[k]);
    if (!w) break;
    cur = cur[w].message || cur[w];
  }
  return cur || null;
}
function mediaNode(content) {
  if (!content) return null;
  if (content.imageMessage) return { kind: 'image', node: content.imageMessage };
  if (content.videoMessage) return { kind: 'video', node: content.videoMessage };
  return null;
}
let LIB = null;
const baileys = async () => LIB || (LIB = await HOOKS.baileys());

async function downloadNode(n) {
  const stream = await (await baileys()).downloadContentFromMessage(n.node, n.kind);
  const chunks = [];
  let size = 0;
  for await (const c of stream) {
    size += c.length;
    if (size > CFG.MAX_FILE_BYTES) throw new Error('file too large');
    chunks.push(Buffer.from(c));
  }
  return Buffer.concat(chunks);
}

// Albums arrive as separate photo messages that point at an album parent. We remember them
// (in memory) so replying to ONE photo can save the WHOLE album.
const albums = new Map();        // parentId -> { at, kids: Map(childId -> { content, order }) }
const parentOf = new Map();      // childId -> parentId
function pruneAlbums() {
  const cutoff = Date.now() - CFG.ALBUM_TTL;
  for (const [pid, v] of albums) {            // Map iterates oldest first
    if (albums.size <= CFG.ALBUM_MAX && v.at >= cutoff) break;
    for (const cid of v.kids.keys()) parentOf.delete(cid);
    albums.delete(pid);
  }
}
function trackAlbumChild(msg) {
  const raw = msg?.message;
  if (!raw || !msg.key?.id) return;
  const content = unwrap(raw);
  const ctxInfo = raw.messageContextInfo || content?.messageContextInfo;
  const assoc = ctxInfo?.messageAssociation;
  if (!assoc) return;
  const t = assoc.associationType;
  if (t !== 1 && t !== 'MEDIA_ALBUM') return;
  const parentId = assoc.parentMessageKey?.id;
  if (!parentId || !mediaNode(content)) return;
  let a = albums.get(parentId);
  if (!a) {
    a = { at: Date.now(), kids: new Map() };
    albums.set(parentId, a);
    pruneAlbums();
  }
  a.kids.set(msg.key.id, { content, order: Number.isFinite(assoc.messageIndex) ? assoc.messageIndex : a.kids.size });
  parentOf.set(msg.key.id, parentId);
}
function albumSiblings(id) {
  const pid = albums.has(id) ? id : parentOf.get(id);
  const a = pid && albums.get(pid);
  if (!a || Date.now() - a.at > CFG.ALBUM_TTL) return [];
  return [...a.kids.entries()].sort((x, y) => x[1].order - y[1].order).map(([cid, v]) => ({ id: cid, content: v.content }));
}
function ensureAlbumListener(sock) {
  if (!sock?.ev || sock.__mpAlbumListener) return;
  sock.__mpAlbumListener = true;
  sock.ev.on('messages.upsert', ({ messages }) => {
    for (const m of messages || []) { try { trackAlbumChild(m); } catch { /* never break message flow */ } }
  });
}

/**
 * Collect media for a command: from the replied-to message (whole album when known),
 * otherwise from the command message itself (caption command).
 */
async function collectMedia(m) {
  const out = { files: [], captions: [], sourceIds: [], senderJid: null, failed: 0, albumUnknown: false, hasSource: false };
  let cands = [];
  const q = m.quoted;
  if (q) {
    out.senderJid = q.key?.participant || null;
    const qid = q.key?.id;
    const sibs = albumSiblings(qid);
    if (sibs.length) cands = sibs;
    else {
      const c = unwrap(q.message);
      if (mediaNode(c)) cands = [{ id: qid, content: c }];
      else if (c?.albumMessage) out.albumUnknown = true;
    }
  } else {
    const c = unwrap(m.message);
    if (mediaNode(c)) { cands = [{ id: m.key?.id, content: c }]; out.senderJid = m.sender || null; }
  }
  out.hasSource = cands.length > 0;
  for (const cand of cands.slice(0, CFG.MAX_MEDIA)) {
    const n = mediaNode(cand.content);
    if (!n) continue;
    try {
      const buffer = await Promise.race([downloadNode(n), sleep(90000).then(() => { throw new Error('download timed out'); })]);
      out.files.push({ buffer, kind: n.kind, mimetype: n.node.mimetype || (n.kind === 'video' ? 'video/mp4' : 'image/jpeg') });
      if (n.node.caption) out.captions.push(n.node.caption);
      if (cand.id) out.sourceIds.push(cand.id);
    } catch (e) { out.failed++; log('media download failed:', e.message); }
  }
  return out;
}

/** Text of a replied-to message (plain text OR a caption). */
function quotedText(m) {
  const c = unwrap(m.quoted?.message);
  if (!c) return '';
  return c.conversation || c.extendedTextMessage?.text || c.imageMessage?.caption || c.videoMessage?.caption || '';
}

/** Replied-to sender (maybe a @lid) → phone number digits, or '' when it can't be resolved. */
async function resolveNumber(sock, chat, jid) {
  if (!jid) return '';
  const own = digits(String(sock?.user?.id || '').split(':')[0].split('@')[0]);
  const clean = (j) => { const d = digits(String(j).split('@')[0].split(':')[0]); return d && d !== own ? d : ''; };
  jid = String(jid);
  if (jid.endsWith('@s.whatsapp.net')) return clean(jid);
  if (!jid.endsWith('@lid')) return '';
  try {
    if (String(chat || '').endsWith('@g.us')) {
      let meta = null;
      try { meta = HOOKS.groupMeta ? await HOOKS.groupMeta(sock, chat) : await require('./groupMetaCache').get(sock, chat); } catch { meta = await sock.groupMetadata(chat); }
      const base = jid.split(':')[0];
      const p = (meta?.participants || []).find((x) => [x.id, x.lid].some((v) => v && String(v).split(':')[0] === base));
      const pn = p?.phoneNumber || p?.jid || p?.pn || (p?.id && String(p.id).endsWith('@s.whatsapp.net') ? p.id : '');
      if (pn) return clean(pn);
    }
  } catch { /* fall through */ }
  try {
    const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(jid);
    if (pn) return clean(pn);
  } catch { /* ignore */ }
  return '';
}

// ───────────────────────────── sending ─────────────────────────────
const isOpen = (sock) => {
  if (!sock) return false;
  const ws = sock.ws;
  if (!ws) return true;
  if (typeof ws.isOpen === 'boolean') return ws.isOpen;
  if (typeof ws.readyState === 'number') return ws.readyState === 1;
  return true;
};

let liveBot = null;
/** Always the CURRENT socket (it is replaced on every reconnect), falling back to the one the command received. */
function sockGetter(fallback) {
  return () => {
    const s = liveBot?.sock;
    return s && isOpen(s) ? s : (fallback || s);
  };
}

function classify(e) {
  const t = `${e?.message || ''} ${e?.output?.statusCode || ''} ${e?.data || ''}`.toLowerCase();
  if (e?.nonRetry) return 'fatal';
  if (/forbidden|not-authorized|not authorized|403|item-not-found|404|not a participant|not in group|no longer|\b410\b|gone/.test(t)) return 'permanent';
  if (/rate-overlimit|overlimit|429|too many/.test(t)) return 'ratelimit';
  if (/closed|lost|timed out|timeout|not connected|stream|econn|socket|precondition|\b428\b|\b408\b|\b503\b|offline/.test(t)) return 'conn';
  return 'other';
}
/** Human reason for a failed send. */
function failReason(e) {
  const t = `${e?.message || ''} ${e?.output?.statusCode || ''} ${e?.data || ''}`.toLowerCase();
  if (/item-not-found|404|not a participant|not in group|no longer|\b410\b|gone/.test(t)) return 'the bot is no longer in this group';
  if (/forbidden|not-authorized|not authorized|403|\b401\b/.test(t)) return 'not allowed to post (group locked to admins, or bot removed)';
  if (/rate-overlimit|overlimit|429|too many/.test(t)) return 'rate limited by WhatsApp';
  if (/closed|lost|not connected|stream|econn|socket|offline|precondition/.test(t)) return 'connection lost';
  if (/timed out|timeout/.test(t)) return 'timed out';
  return shortErr(e);
}
const shortErr = (e) => String(e?.message || e || 'error').replace(/\s+/g, ' ').slice(0, 90);

function newRun(kind, source) {
  const run = { id: crypto.randomBytes(3).toString('hex'), kind, source, startedAt: Date.now(), cancelled: false, _wake: null };
  run.cancel = () => { run.cancelled = true; if (run._wake) run._wake(); };
  run.sleep = (ms) => new Promise((res) => {
    const t = setTimeout(() => { run._wake = null; res(); }, ms);
    run._wake = () => { clearTimeout(t); run._wake = null; res(); };
  });
  return run;
}
const nap = (run, ms) => (run ? run.sleep(ms) : sleep(ms));

/** Wait (up to ms) for the socket to be open — covers short reconnects mid-run. */
async function waitOpen(getSock, run, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const s = getSock();
    if (isOpen(s)) return s;
    if (run?.cancelled || Date.now() > end) return null;
    await nap(run, 1000);
  }
}

async function withRetry(getSock, run, fn, tries = 3) {
  let last;
  for (let a = 1; a <= tries; a++) {
    if (run?.cancelled) { const e = new Error('cancelled'); e.cancelled = true; throw e; }
    const sock = await waitOpen(getSock, run, CFG.OPEN_WAIT_MS);
    if (!sock) { last = new Error('connection closed'); if (run?.cancelled) break; continue; }
    try { return await fn(sock); } catch (e) {
      last = e;
      const kind = classify(e);
      if (kind === 'permanent') { e.permanent = true; throw e; }
      if (kind === 'fatal' || a === tries) break;
      await nap(run, kind === 'ratelimit' ? CFG.RETRY.rate * a : kind === 'conn' ? CFG.RETRY.conn * a : CFG.RETRY.other);
    }
  }
  throw last || new Error('send failed');
}

const fmtCaption = (item) => String(item.caption || '').trim();      // exactly what you wrote — no headers
const mediaMsg = (f, caption) => (f.kind === 'video'
  ? { video: f.buffer, mimetype: f.mimetype, ...(caption ? { caption } : {}) }
  : { image: f.buffer, mimetype: f.mimetype, ...(caption ? { caption } : {}) });

// Native WhatsApp album = an album "parent" message + each photo/video linked to it by a
// MEDIA_ALBUM association. (This Baileys build dropped the old `album:` helper, so we build it.)
let albumOffUntil = 0;
let albumFails = 0;
async function albumStep(sock, st, jid, files, caption) {
  const B = await baileys();
  if (typeof B.generateWAMessage !== 'function' || typeof B.generateWAMessageFromContent !== 'function') {
    const e = new Error('album helpers missing in this Baileys build'); e.nonRetry = true; throw e;
  }
  const userJid = sock.user?.id;
  if (!st.parent) {
    st.parent = B.generateWAMessageFromContent(jid, {
      albumMessage: {
        expectedImageCount: files.filter((f) => f.kind === 'image').length,
        expectedVideoCount: files.filter((f) => f.kind === 'video').length,
      },
    }, { userJid });
  }
  // 1) prepare + upload everything first, so a failure here leaves nothing half-sent
  while (st.prepared.length < files.length) {
    const i = st.prepared.length;
    const msg = await B.generateWAMessage(jid, mediaMsg(files[i], i === 0 ? caption : ''), {
      userJid, upload: sock.waUploadToServer, logger: sock.logger,
    });
    msg.message.messageContextInfo = {
      ...(msg.message.messageContextInfo || {}),
      messageSecret: msg.message.messageContextInfo?.messageSecret || crypto.randomBytes(32),
      messageAssociation: { associationType: 1, parentMessageKey: st.parent.key },
    };
    st.prepared.push(msg);
  }
  // 2) relay the parent, then the children (resumable if the connection drops midway)
  if (!st.parentSent) {
    await sock.relayMessage(jid, st.parent.message, { messageId: st.parent.key.id });
    st.parentSent = true;
  }
  while (st.relayed < st.prepared.length) {
    const msg = st.prepared[st.relayed];
    await sock.relayMessage(jid, msg.message, { messageId: msg.key.id });
    st.relayed++;
    if (st.relayed < st.prepared.length) await sleep(jitter(CFG.ALBUM_GAP));
  }
}

async function deliverItem(getSock, run, jid, item, files) {
  const caption = fmtCaption(item);
  const idOf = (r) => r?.key?.id;
  if (!files.length) {
    const ids = [];
    const times = item.type === 'request' && !item.virtual ? 2 : 1;          // a text-only request goes out twice
    for (let k = 0; k < times; k++) {
      if (k) await nap(run, jitter(CFG.REQUEST_TWICE_GAP));
      const r = await withRetry(getSock, run, (s) => s.sendMessage(jid, { text: caption || '(no details)' }));
      ids.push(idOf(r));
    }
    return ids;
  }
  if (files.length === 1) {
    const r = await withRetry(getSock, run, (s) => s.sendMessage(jid, mediaMsg(files[0], caption)));
    return [idOf(r)];
  }
  if (Date.now() >= albumOffUntil) {
    const st = { parent: null, prepared: [], parentSent: false, relayed: 0 };
    try {
      await withRetry(getSock, run, (s) => albumStep(s, st, jid, files, caption));
      albumFails = 0;
      return [st.parent.key.id, ...st.prepared.map((p) => p.key.id)];
    } catch (e) {
      if (e.cancelled || e.permanent || st.parentSent) throw e;     // album already (partly) out: don't double-send
      log(`native album failed (${shortErr(e)}) — sending one by one`);
      albumFails++;
      if (classify(e) === 'fatal' || albumFails >= 2) { albumOffUntil = Date.now() + 30 * 60000; albumFails = 0; }
    }
  }
  const ids = [];
  for (let i = 0; i < files.length; i++) {
    const r = await withRetry(getSock, run, (s) => s.sendMessage(jid, mediaMsg(files[i], i === 0 ? caption : '')));
    ids.push(idOf(r));
    if (i < files.length - 1) await nap(run, jitter(CFG.ALBUM_GAP));
  }
  return ids;
}

async function statusItem(getSock, run, jid, item, files) {
  const gc = HOOKS.groupStatus ? { postGroupStatus: HOOKS.groupStatus, TEXT_BG_COLOR: undefined } : require('./gcstatsus-core');
  const caption = fmtCaption(item);
  if (!files.length) {
    await withRetry(getSock, run, (s) => gc.postGroupStatus(s, jid, { text: caption || '(no details)', backgroundColor: gc.TEXT_BG_COLOR }));
    return;
  }
  for (const f of files.slice(0, CFG.STATUS_MAX_MEDIA)) {
    await withRetry(getSock, run, (s) => gc.postGroupStatus(s, jid, mediaMsg(f, caption)));
    await nap(run, 1200);
  }
}

// ───────────────────────────── settings, speed, skip list ─────────────────────────────
function settings() {
  const st = S.settings.load();
  if (!CFG.PROFILES[st.speed]) st.speed = 'safe';
  if (!Number.isFinite(st.expiryDays) || st.expiryDays < 0) st.expiryDays = CFG.DEFAULT_EXPIRY_DAYS;
  if (!Array.isArray(st.skip)) st.skip = [];
  if (!MODES.includes(st.bcMode)) st.bcMode = 'both';
  return st;
}
const bcMode = () => settings().bcMode;
async function setBcMode(m) { if (!MODES.includes(m)) return null; settings().bcMode = m; await S.settings.save(); return m; }
const pace = () => CFG.PACE || CFG.PROFILES[settings().speed];
async function setSpeed(name) {
  if (!CFG.PROFILES[name]) return null;
  settings().speed = name;
  await S.settings.save();
  return name;
}
const isSkipped = (jid) => settings().skip.includes(jid);
async function skipGroups(jids) {
  const st = settings();
  const done = [];
  for (const j of jids) if (groupList().includes(j) && !st.skip.includes(j)) { st.skip.push(j); done.push(j); }
  if (done.length) await S.settings.save();
  return done;
}
async function unskipGroups(jids) {
  const st = settings();
  const done = [];
  const all = jids === 'all' ? [...st.skip] : jids;
  for (const j of all) { const i = st.skip.indexOf(j); if (i >= 0) { st.skip.splice(i, 1); done.push(j); } }
  if (done.length) await S.settings.save();
  return done;
}
const shuffle = (arr) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ───────────────────────────── group health ─────────────────────────────
/** One WhatsApp query for every group the bot is in: member? locked? is the bot an admin? */
async function inspectGroups(getSock, jids) {
  const sock = getSock();
  if (!sock || typeof sock.groupFetchAllParticipating !== 'function') return { error: 'unavailable', map: {} };
  let all;
  try { all = await sock.groupFetchAllParticipating(); } catch (e) { return { error: shortErr(e), map: {} }; }
  const keys = Object.keys(all || {});
  if (!keys.length) return { error: 'empty answer', map: {} };            // never treat a glitch as "left everything"
  const me = new Set([idDigits(sock.user?.id), idDigits(sock.user?.lid)].filter(Boolean));
  const map = {};
  const names = S.names.load();
  let namesChanged = false;
  for (const jid of jids) {
    const g = all[jid];
    if (!g) { map[jid] = { state: 'left', name: nameOf(jid, null) }; continue; }
    const parts = g.participants || [];
    const mine = parts.find((p) => [p.id, p.lid, p.phoneNumber, p.jid].some((x) => x && me.has(idDigits(x))));
    const admin = !!(mine && (mine.admin === 'admin' || mine.admin === 'superadmin' || mine.isAdmin || mine.isSuperAdmin));
    const locked = !!g.announce;
    map[jid] = { state: locked && !admin ? 'locked' : 'ok', name: g.subject || nameOf(jid, null), size: g.size || parts.length, admin, announce: locked };
    if (g.subject && names[jid] !== g.subject) { names[jid] = g.subject; namesChanged = true; }
  }
  if (namesChanged) S.names.saveSoon();
  return { error: null, map };
}

/** Every group the bot is in, with open/locked, size, whether the bot is admin and whether it is a marketplace group.
 *  Order: marketplace groups first, then the rest, each A-Z - the numbers are what `mpgroup pick` uses. */
async function groupOverview(getSock) {
  const sock = getSock();
  if (!sock || typeof sock.groupFetchAllParticipating !== 'function') return { error: 'unavailable', rows: [] };
  let all;
  try { all = await sock.groupFetchAllParticipating(); } catch (e) { return { error: shortErr(e), rows: [] }; }
  const me = new Set([idDigits(sock.user?.id), idDigits(sock.user?.lid)].filter(Boolean));
  const have = new Set(groupList());
  const rows = Object.entries(all || {}).map(([k, g]) => {
    const jid = g.id || k;
    const parts = g.participants || [];
    const mine = parts.find((p) => [p.id, p.lid, p.phoneNumber, p.jid].some((x) => x && me.has(idDigits(x))));
    const admin = !!(mine && (mine.admin === 'admin' || mine.admin === 'superadmin' || mine.isAdmin || mine.isSuperAdmin));
    const locked = !!g.announce;
    return { jid, name: g.subject || '(no name)', size: g.size || parts.length, admin, locked, canPost: !locked || admin, inMp: have.has(jid), skipped: isSkipped(jid), community: !!(g.isCommunity || g.isCommunityAnnounce) };
  }).sort((a, b) => (b.inMp - a.inMp) || a.name.localeCompare(b.name));
  return { error: null, rows };
}
/** Invite links, one by one (only admins can read them). */
async function inviteLinks(getSock, rows, onTick) {
  const sock = getSock();
  const out = {};
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r.admin) { out[r.jid] = null; continue; }
    try { const code = await sock.groupInviteCode(r.jid); out[r.jid] = code ? `https://chat.whatsapp.com/${code}` : null; } catch { out[r.jid] = null; }
    if (onTick) onTick(i + 1, rows.length);
    await new Promise((res) => setTimeout(res, 350));
  }
  return out;
}

/** Add groups, telling you what happened to each one. */
async function addGroupsChecked(getSock, jids) {
  const out = { added: [], already: [], left: [], locked: [], unverified: false };
  const fresh = [];
  for (const j of jids) { if (groupList().includes(j)) out.already.push({ jid: j, name: nameOf(j, null) }); else if (!fresh.includes(j)) fresh.push(j); }
  const insp = fresh.length ? await inspectGroups(getSock, fresh) : { error: null, map: {} };
  out.unverified = !!insp.error;
  const ok = [];
  for (const j of fresh) {
    const g = insp.map[j];
    if (g && g.state === 'left') { out.left.push({ jid: j, name: g.name }); continue; }
    ok.push(j);
    const row = { jid: j, name: g?.name || nameOf(j, null) };
    out.added.push(row);
    if (g && g.state === 'locked') out.locked.push(row);
  }
  if (ok.length) await addGroups(ok);
  return out;
}

/** State of every saved group (for mpgroup check). */
async function checkGroups(getSock) {
  const jids = groupList();
  const insp = await inspectGroups(getSock, jids);
  const rows = jids.map((jid) => {
    const g = insp.map[jid];
    return { jid, name: g?.name || nameOf(jid, null), state: g ? g.state : 'unknown', size: g?.size, skipped: isSkipped(jid) };
  });
  return { error: insp.error, rows };
}
async function cleanGroups(rows, includeLocked = false) {
  const gone = rows.filter((r) => r.state === 'left' || (includeLocked && r.state === 'locked')).map((r) => r.jid);
  await removeGroups(gone);
  await unskipGroups(gone);
  return gone;
}

// ───────────────────────────── expiry ─────────────────────────────
// A listing's clock starts when it is FIRST posted (manually or by smart posting) and runs for the
// general default (7 days) or the item's own setting. Expired listings stop posting but are NOT
// deleted: relist them (mprelist). They are deleted EXPIRED_DELETE_DAYS after expiring.
const DAY = 86400000;
function parseDuration(str) {
  const t = String(str || '').trim().toLowerCase();
  if (['off', 'never', 'none', '0'].includes(t)) return { never: true };
  const m = t.match(/^(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|d|day|days|w|wk|week|weeks)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] || 'd')[0];
  const days = unit === 'h' ? n / 24 : unit === 'w' ? n * 7 : n;
  return days > 0 ? { days } : null;
}
function expiryDaysFor(item) {
  if (item.expiry && item.expiry.never) return 0;
  if (item.expiry && Number.isFinite(item.expiry.days)) return item.expiry.days;
  return settings().expiryDays;
}
function expiresAtOf(item) {
  const days = expiryDaysFor(item);
  if (!days || !item.firstPostedAt) return null;
  return item.firstPostedAt + days * DAY;
}
const fmtLeft = (ms) => (ms <= 0 ? 'now' : ms < 3600000 ? `${Math.max(1, Math.round(ms / 60000))}m` : ms < 2 * DAY ? `${Math.round(ms / 3600000)}h` : `${Math.round(ms / DAY)}d`);
function expiryLine(item) {
  if (item.status === 'archived') return '📦 archived — no expiry while archived';
  if (item.status === 'expired') return `⌛ expired ${fmtLeft(Date.now() - (item.expiredAt || Date.now()))} ago · deleted in ${fmtLeft((item.expiredAt || Date.now()) + CFG.EXPIRED_DELETE_DAYS * DAY - Date.now())}`;
  const days = expiryDaysFor(item);
  const own = item.expiry ? ' (own setting)' : '';
  if (!days) return `⏳ never expires${own}`;
  if (!item.firstPostedAt) return `⏳ expires ${days}d after its first post${own}`;
  return `⏳ expires in ${fmtLeft(expiresAtOf(item) - Date.now())}${own}`;
}
async function setExpiry(id, spec) {
  const item = getItem(id);
  if (!item) return null;
  const t = String(spec || '').trim().toLowerCase();
  if (t === 'default') item.expiry = null;
  else { const d = parseDuration(t); if (!d) throw new Error('Use a time like 3d, 12h, 2w, never, or default'); item.expiry = d; }
  item.warnedAt = null;
  item.updatedAt = Date.now();
  await S.listings.save();
  return item;
}
async function setDefaultExpiry(spec) {
  const d = parseDuration(spec);
  if (!d) throw new Error('Use a time like 7d, 3d, 12h, or off');
  settings().expiryDays = d.never ? 0 : d.days;
  await S.settings.save();
  return settings().expiryDays;
}
/** Bring expired listings back; their clock starts again at their next first post. */
async function relist(ids) {
  const all = ids === 'all' ? Object.values(items()).filter((i) => i.status === 'expired').map((i) => i.id) : ids.map(cleanId);
  const back = [];
  for (const id of all) {
    const it = getItem(id);
    if (!it || it.status !== 'expired') continue;
    Object.assign(it, { status: 'active', expiredAt: null, warnedAt: null, delWarnedAt: null, firstPostedAt: null, updatedAt: Date.now() });
    back.push(id);
  }
  if (back.length) await S.listings.save();
  return back;
}
const oneLine = (item, n = 34) => `${item.id} — ${String(item.caption || '(no caption)').replace(/\s+/g, ' ').slice(0, n)}`;
async function notifyOwn(text) {
  try {
    await sendReport(liveBot?.sock, text);
  } catch (e) { log('alert not delivered:', shortErr(e)); }
}
let expiryBusy = false;
/** Expire / warn / delete. Alerts go to your own DM, once each. */
async function expiryTick({ silent = false } = {}) {
  if (expiryBusy) return { expired: [], soon: [], deleted: [] };
  expiryBusy = true;
  try {
    const now = Date.now();
    const expired = [], soon = [], delSoon = [], deleted = [];
    for (const it of Object.values(items())) {
      if (it.status === 'active' || !it.status) {
        const at = expiresAtOf(it);
        if (!at) continue;
        if (now >= at) { it.status = 'expired'; it.expiredAt = now; expired.push(it); }
        else if (at - now <= CFG.EXPIRY_WARN_MS && !it.warnedAt) { it.warnedAt = now; soon.push({ it, at }); }
      } else if (it.status === 'expired') {
        const delAt = (it.expiredAt || now) + CFG.EXPIRED_DELETE_DAYS * DAY;
        if (now >= delAt) deleted.push(it);
        else if (delAt - now <= CFG.EXPIRY_WARN_MS && !it.delWarnedAt) { it.delWarnedAt = now; delSoon.push(it); }
      }
    }
    const goneLines = deleted.map((i) => oneLine(i));
    for (const it of deleted) await deleteItem(it.id);
    if (expired.length || soon.length || delSoon.length) await S.listings.save();
    if (!silent) {
      if (soon.length) await notifyOwn([`⏳ *${soon.length} listing${soon.length > 1 ? 's' : ''} expiring soon*`, ...soon.slice(0, 15).map(({ it, at }) => `• ${oneLine(it)} (in ${fmtLeft(at - now)})`), '', 'Change it: *mpexpire ID 5d* (or *never*)'].join('\n'));
      if (expired.length) await notifyOwn([`⌛ *${expired.length} listing${expired.length > 1 ? 's' : ''} expired* — not posting any more, not deleted`, ...expired.slice(0, 15).map((i) => `• ${oneLine(i)}`), '', `Bring back: *mprelist ID* or *mprelist all*`, `They are deleted automatically in ${CFG.EXPIRED_DELETE_DAYS} days.`].join('\n'));
      if (delSoon.length) await notifyOwn([`🗑 *Deleting tomorrow* (expired ${CFG.EXPIRED_DELETE_DAYS - 1}+ days ago)`, ...delSoon.slice(0, 15).map((i) => `• ${oneLine(i)}`), '', 'Keep them: *mprelist ID*'].join('\n'));
      if (goneLines.length) await notifyOwn([`🗑 *Deleted — expired ${CFG.EXPIRED_DELETE_DAYS} days ago*`, ...goneLines.slice(0, 15).map((l) => `• ${l}`)].join('\n'));
    }
    return { expired: expired.map((i) => i.id), soon: soon.map((x) => x.it.id), deleted: deleted.map((i) => i.id) };
  } finally { expiryBusy = false; }
}

// ───────────────────────────── bulk delete, backup ─────────────────────────────
async function deleteAll(kind) {
  const pick = {
    // archived listings are only ever deleted by naming them (kind 'archived'), never by all / sell / request
    all: (i) => i.status !== 'archived', sell: (i) => i.type === 'sell' && i.status !== 'archived', request: (i) => i.type === 'request' && i.status !== 'archived',
    expired: (i) => i.status === 'expired', inactive: (i) => i.status === 'inactive', archived: (i) => i.status === 'archived',
  }[kind];
  if (!pick) return null;
  const ids = Object.values(items()).filter(pick).map((i) => i.id);
  for (const id of ids) await deleteItem(id);
  return ids;
}
function buildBackup() {
  return {
    kind: 'marketplace-backup', version: 3, at: Date.now(),
    listings: items(), groups: groupList(), names: S.names.load(), settings: settings(), smart: S.smart.load(),
  };
}
/** Merge a backup in: existing listings/groups stay, missing ones are added. Photos are not part of a backup. */
async function importBackup(obj, { replace = false } = {}) {
  if (!obj || obj.kind !== 'marketplace-backup' || typeof obj.listings !== 'object') throw new Error('This is not a marketplace backup file');
  const res = { items: 0, groups: 0, skipped: 0 };
  if (replace) { for (const k of Object.keys(items())) delete items()[k]; groupList().length = 0; }
  for (const [id, it] of Object.entries(obj.listings || {})) {
    if (items()[id]) { res.skipped++; continue; }
    items()[id] = it; res.items++;
  }
  for (const j of obj.groups || []) if (!groupList().includes(j)) { groupList().push(j); res.groups++; }
  Object.assign(S.names.load(), obj.names || {});
  if (obj.settings && typeof obj.settings === 'object') Object.assign(settings(), obj.settings);
  await Promise.all([S.listings.save(), S.groups.save(), S.names.save(), S.settings.save()]);
  return res;
}
/** A replied-to / attached document, as bytes. */
async function collectDocument(m) {
  const c = unwrap(m.quoted ? m.quoted.message : m.message);
  const node = c?.documentMessage || c?.documentWithCaptionMessage?.message?.documentMessage;
  if (!node) return null;
  return downloadNode({ node, kind: 'document' });
}

// ───────────────────────────── posting runs ─────────────────────────────
let current = null;
const currentRun = () => current;
function cancelRun() {
  if (!current) return false;
  current.cancel();
  return true;
}

/**
 * Post listings to groups, listing by listing (a group never gets a burst). Safe pacing: irregular gaps,
 * a rest every few sends, group order shuffled per listing. A failed group is retried (rounds, with
 * waits) while the bot is still in it and it isn't locked; one failure never stops the run. If many
 * groups in a row fail the run PAUSES (resume with "mppost resume"). `virtual` items (broadcasts)
 * carry their own media and are not stored.
 */
/** mode: 'group' = message only · 'both' = message + group status · 'status' = group status only (withStatus:true is the old spelling of 'both') */
const MODES = ['group', 'both', 'status'];
const normMode = (m, withStatus) => (MODES.includes(m) ? m : withStatus ? 'both' : 'group');
async function runPost({ getSock, list, groups, source = 'manual', withStatus = false, mode, onProgress, doneFor = {} }) {
  mode = normMode(mode, withStatus);
  if (current) throw Object.assign(new Error('A post is already running'), { busy: true });
  const run = newRun('post', source);
  current = run;
  const P = pace();
  const rep = {
    runId: run.id, source, mode, items: list.length, groups: groups.length, sent: 0, failed: 0, recovered: 0, retries: 0, rests: 0,
    statusOk: 0, statusFailed: 0, perGroup: {}, perItem: {}, dead: {}, skippedItems: [], skippedGroups: [],
    cancelled: false, paused: null, pausedAt: null, startedAt: Date.now(), endedAt: 0, speed: CFG.PACE ? 'custom' : settings().speed,
  };
  const streak = {};
  let consec = 0, sinceRest = 0, restAt = P.restEvery[1] ? rnd(P.restEvery[0], P.restEvery[1]) : 0;
  const live = groups.filter((j) => { if (isSkipped(j)) { rep.skippedGroups.push(j); return false; } return true; });
  rep.groups = live.length;
  try {
    for (let i = 0; i < list.length && !run.cancelled && !rep.paused; i++) {
      const item = list[i].virtual ? list[i] : getItem(list[i].id);
      if (!item || item.status === 'inactive') { rep.skippedItems.push(`${list[i].id} (removed)`); continue; }
      if (item.status === 'expired') { rep.skippedItems.push(`${item.id} (expired)`); continue; }
      if (item.status === 'archived') { rep.skippedItems.push(`${item.id} (archived)`); continue; }
      let files;
      if (item.virtual) files = item._files || [];
      else {
        const r = await readMedia(item);
        files = r.files;
        if ((item.media || []).length && !files.length) { rep.skippedItems.push(`${item.id} (media files missing)`); continue; }
      }
      const st = (rep.perItem[item.id || `#${i}`] ||= { ok: 0, fail: 0, failed: [] });
      const done = new Set(doneFor[item.id] || []);
      const order = shuffle(live).filter((j) => !done.has(j) && !rep.dead[j]);
      let queue = order, round = 0;
      const failedNow = new Map();                         // jid -> reason, for this listing
      const tryGroup = async (jid, isRetry) => {
        const g = (rep.perGroup[jid] ||= { ok: 0, fail: 0, last: '', recovered: 0 });
        try {
          if (mode !== 'status') {
            const ids = await deliverItem(getSock, run, jid, item, files);
            if (!item.virtual) recordSent(item.id, ids);
          }
          if (mode === 'status') {
            // status only: a failed status counts as a failed group (so it is retried and reported)
            await statusItem(getSock, run, jid, item, files);
            rep.statusOk++;
          }
          rep.sent++; st.ok++; g.ok++; done.add(jid); streak[jid] = 0; consec = 0; sinceRest++;
          if (isRetry) { rep.recovered++; g.recovered++; }
          failedNow.delete(jid);
          if (mode === 'both') {
            // the message already went out; a status problem is reported with its reason but does not undo it
            try { await statusItem(getSock, run, jid, item, files); rep.statusOk++; }
            catch (e) { if (!e.cancelled) { rep.statusFailed++; (rep.statusErrors ||= {})[jid] = failReason(e); log(`status failed in ${jid}: ${shortErr(e)}`); } }
          }
          return true;
        } catch (e) {
          if (e.cancelled || run.cancelled) return null;
          g.last = failReason(e);
          failedNow.set(jid, { reason: g.last, permanent: !!e.permanent });
          return false;
        }
      };
      // pass 0: everybody, with rests and human gaps
      for (const jid of queue) {
        if (run.cancelled) break;
        const ok = await tryGroup(jid, false);
        if (ok === null) break;
        if (!ok) { const f = failedNow.get(jid); if (!f.permanent) consec++; if (consec >= CFG.AUTOPAUSE_FAILS) { rep.paused = `${consec} groups in a row failed (last: ${f.reason})`; break; } }
        if (restAt && sinceRest >= restAt && !run.cancelled) { rep.rests++; sinceRest = 0; restAt = rnd(P.restEvery[0], P.restEvery[1]); await run.sleep(jitter(P.rest)); }
        else await run.sleep(jitter(P.send));
      }
      // retry rounds for the groups that failed but could still work
      while (!run.cancelled && !rep.paused && round < CFG.GROUP_RETRY_ROUNDS) {
        const again = [...failedNow.entries()].filter(([, f]) => !f.permanent).map(([j]) => j);
        if (!again.length) break;
        round++;
        await run.sleep(CFG.GROUP_RETRY_WAIT[Math.min(round - 1, CFG.GROUP_RETRY_WAIT.length - 1)]);
        if (run.cancelled) break;
        const insp = await inspectGroups(getSock, again);
        const retry = [];
        for (const j of again) {
          const gi = insp.map[j];
          if (gi && (gi.state === 'left' || gi.state === 'locked')) { failedNow.set(j, { reason: gi.state === 'left' ? 'the bot is no longer in this group' : 'group is locked to admins (bot is not admin)', permanent: true }); rep.perGroup[j].last = failedNow.get(j).reason; }
          else retry.push(j);
        }
        for (const jid of retry) {
          if (run.cancelled) break;
          rep.retries++;
          await tryGroup(jid, true);
          await run.sleep(jitter(P.send));
        }
      }
      for (const [jid, f] of failedNow) {
        rep.failed++; st.fail++; st.failed.push({ jid, reason: f.reason });
        rep.perGroup[jid].fail++;
        streak[jid] = (streak[jid] || 0) + 1;
        if (f.permanent || streak[jid] >= CFG.GROUP_FAIL_LIMIT) rep.dead[jid] = f.reason;
      }
      if (rep.paused) { rep.pausedAt = { itemId: item.id, doneGroups: [...done] }; }
      if (st.ok && !item.virtual) {
        const now = Date.now();
        item.lastPostedAt = now; item.postCount = (item.postCount || 0) + 1;
        if (!item.firstPostedAt) item.firstPostedAt = now;
        item.lastPost = { at: now, ok: st.ok, fail: st.fail };
        S.listings.saveSoon();
      }
      if (onProgress) { try { onProgress({ done: i + 1, total: list.length, rep }); } catch { /* ignore */ } }
      if (i < list.length - 1 && !run.cancelled && !rep.paused) await run.sleep(jitter(P.item));
    }
  } finally {
    rep.cancelled = run.cancelled;
    rep.endedAt = Date.now();
    current = null;
    // remember an unfinished (paused) run so "mppost resume" can continue it
    const st = settings();
    if (rep.paused && !rep.cancelled) {
      const idx = list.findIndex((x) => x.id === rep.pausedAt?.itemId);
      st.pending = { source, withStatus: mode !== 'group', mode, groups, ids: list.slice(Math.max(0, idx)).filter((x) => !x.virtual).map((x) => x.id), doneFor: { [rep.pausedAt?.itemId]: rep.pausedAt?.doneGroups || [] }, reason: rep.paused, at: Date.now() };
    } else if (source !== 'resume-skip') st.pending = null;
    S.settings.saveSoon();
    S.msgmap.save();
    S.listings.save();
  }
  return rep;
}

function pendingRun() { return settings().pending || null; }
/** Continue a run that paused itself. */
function resumePost(onDone) {
  const pd = pendingRun();
  if (!pd || !pd.ids?.length) return null;
  const list = pd.ids.map((id) => getItem(id)).filter(Boolean);
  if (!list.length) { settings().pending = null; S.settings.saveSoon(); return null; }
  return launchPost({ getSock: sockGetter(), list, groups: pd.groups, source: pd.source || 'manual', withStatus: pd.withStatus, mode: pd.mode, doneFor: pd.doneFor || {} }, onDone);
}
async function clearPending() { settings().pending = null; await S.settings.save(); }

/** Run in the background so the bot's one-message-at-a-time pipeline is never blocked. */
function launchPost(opts, onDone) {
  if (current) throw Object.assign(new Error('A post is already running'), { busy: true });
  const p = runPost(opts);
  p.then((rep) => onDone?.(null, rep)).catch((e) => onDone?.(e));
  return p;
}

const fmtDur = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
};
const avg = (pr) => (pr[0] + pr[1]) / 2;
const estimateMs = (nItems, nGroups) => {
  const P = pace();
  const sends = nItems * nGroups;
  const rests = P.restEvery[1] ? Math.floor(sends / avg(P.restEvery)) * avg(P.rest) : 0;
  return sends * (avg(P.send) + 1500) + nItems * avg(P.item) + rests;
};

function formatReport(rep, names, title = 'Post finished') {
  const head = rep.cancelled ? '🛑 *Post stopped*' : rep.paused ? '⏸ *Post paused*' : (rep.failed && !rep.sent ? '❌ *' + title + ' — nothing was delivered*' : `✅ *${title}*`);
  const lines = [head];
  const nm = (j) => nameOf(j, names) || j;
  const total = rep.sent + rep.failed;
  lines.push(`Listings: ${rep.items} · Groups: ${rep.groups}${rep.skippedGroups?.length ? ` (+${rep.skippedGroups.length} skipped by you)` : ''} · Speed: ${rep.speed || 'safe'}`);
  lines.push(`Delivered: *${rep.sent}*${total ? `/${total}` : ''}${rep.failed ? ` · Failed: *${rep.failed}*` : ''}${rep.recovered ? ` · Recovered on retry: *${rep.recovered}*` : ''}`);
  if (rep.retries || rep.rests) lines.push(`Retries: ${rep.retries} · Rests taken: ${rep.rests}`);
  if (rep.mode && rep.mode !== 'group') lines.push(`Mode: ${rep.mode === 'status' ? 'group status only' : 'message + group status'}`);
  if (rep.statusOk || rep.statusFailed) lines.push(`Group status posts: ${rep.statusOk} ok${rep.statusFailed ? `, ${rep.statusFailed} failed` : ''}`);
  if (rep.statusErrors && Object.keys(rep.statusErrors).length) {
    lines.push('Status problems:');
    for (const [j, why] of Object.entries(rep.statusErrors).slice(0, 8)) lines.push(`• ${nm(j)}: ${why}`);
  }
  lines.push(`Time: ${fmtDur(rep.endedAt - rep.startedAt)}`);
  const per = Object.entries(rep.perItem || {});
  if (per.length) {
    lines.push('', '📦 *By listing*');
    for (const [id, x] of per.slice(0, 25)) lines.push(`• ${id} — ${x.ok} ok${x.fail ? `, ${x.fail} failed` : ''}`);
    if (per.length > 25) lines.push(`…and ${per.length - 25} more`);
  }
  const bad = Object.entries(rep.perGroup).filter(([, g]) => g.fail);
  if (bad.length) {
    lines.push('', '⚠️ *Groups with problems*');
    for (const [jid, g] of bad.slice(0, 15)) lines.push(`• ${nm(jid)}: ${g.fail}× failed${g.ok ? `, ${g.ok} ok` : ''} — ${g.last}${rep.dead[jid] ? ' → dropped for this run' : ''}`);
    if (bad.length > 15) lines.push(`…and ${bad.length - 15} more (see *mpgroup check*)`);
    lines.push('', 'Fix: *mpgroup check* (shows left/locked) · *mpgroup clean* · *mpgroup skip JID*');
  }
  if (rep.skippedItems.length) lines.push('', `Skipped listings: ${rep.skippedItems.join(', ')}`);
  if (rep.paused) lines.push('', `⏸ Paused automatically: ${rep.paused}.`, 'Check your connection / the groups, then send *mppost resume* (or *mpcancel* to drop it).');
  return lines.join('\n');
}

// ───────────────────────────── smart daily poster ─────────────────────────────
// Once a day, at a random time inside the window (looks human, spreads load), post everything
// that is active. Survives restarts: today's plan is stored; a missed window is reported, not silently lost.
function tzName() {
  try { const t = HOOKS.timezone ? HOOKS.timezone() : require('./timezone').get(); if (t) return t; } catch { /* default */ }
  return 'Africa/Lagos';
}
function tzNow() {
  const tz = tzName();
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  }
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { tz, date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
const fmtDate = (ts) => {
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: tzName(), dateStyle: 'medium', timeStyle: 'short' }).format(ts); } catch { return new Date(ts).toISOString().slice(0, 16).replace('T', ' '); }
};
const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const toMin = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };

function parseWindow(str) {
  const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})\s*(?:-|–|to)\s*(\d{1,2}):(\d{2})$/i);
  if (!m) return null;
  const [a, b, c, d] = m.slice(1).map(Number);
  if (a > 23 || c > 23 || b > 59 || d > 59) return null;
  const from = a * 60 + b, to = c * 60 + d;
  if (to - from < 5) return null;
  return { from: hhmm(from), to: hhmm(to) };
}

function smartState() {
  const st = S.smart.load();
  if (typeof st.enabled !== 'boolean') st.enabled = false;
  if (!st.window || !parseWindow(`${st.window.from}-${st.window.to}`)) st.window = { ...CFG.DEFAULT_WINDOW };
  if (!('reportTo' in st)) st.reportTo = null;
  if (!('plan' in st)) st.plan = null;
  if (!('lastRunDate' in st)) st.lastRunDate = null;
  if (!('lastRun' in st)) st.lastRun = null;
  if (!Number.isFinite(st.attempts)) st.attempts = 0;
  return st;
}
const planMinute = (nowMin, w) => {
  const start = Math.max(toMin(w.from), nowMin + 2);
  return start > toMin(w.to) ? null : rnd(start, toMin(w.to));
};

const ownJid = (sock) => (sock?.user?.id ? bareJid(sock.user.id) : null);
/** Where alerts/reports for the owner go: the chosen report group, else the smart-post target, else your own DM. */
const reportTarget = (sock) => settings().reportTo || smartState().reportTo || ownJid(sock);
async function sendReport(sock, text) {
  const to = reportTarget(sock);
  if (!sock || !to) return false;
  try { await sock.sendMessage(to, { text }, { ui: true }); return true; }
  catch (e) {
    log('report not delivered:', shortErr(e));
    const own = ownJid(sock);
    if (own && own !== to) { try { await sock.sendMessage(own, { text }, { ui: true }); return true; } catch { /* ignore */ } }
    return false;
  }
}
async function setReportTo(jid) { settings().reportTo = jid || null; await S.settings.save(); return settings().reportTo; }
async function notify(text) {
  try {
    await sendReport(liveBot?.sock, text);
  } catch (e) { log('report not delivered:', shortErr(e)); }
}

function smartPick() {
  const all = activeItems();
  if (all.length <= CFG.SMART_MAX_ITEMS) return all;
  return all.sort((a, b) => (a.lastPostedAt || 0) - (b.lastPostedAt || 0)).slice(0, CFG.SMART_MAX_ITEMS);
}

async function smartExecute(reason) {
  const st = smartState();
  try { await expiryTick(); } catch { /* keep going */ }
  const pd = pendingRun();
  const resuming = pd && pd.source === 'smart' && pd.ids?.length;
  const list = resuming ? pd.ids.map((id) => getItem(id)).filter(Boolean) : smartPick();
  const groups = resuming ? pd.groups : [...groupList()];
  if (!list.length || !groups.length) {
    await notify(`🤖 *Smart post skipped* — ${!list.length ? 'no active listings' : 'no groups added'}.`);
    return null;
  }
  const getSock = sockGetter();
  let rep;
  try { rep = await runPost({ getSock, list, groups, source: 'smart', doneFor: resuming ? (pd.doneFor || {}) : {} }); } catch (e) {
    await notify(`🤖 *Smart post could not start* — ${e.busy ? 'another post was running' : shortErr(e)}.`);
    return null;
  }
  const t = tzNow();
  st.lastRun = { at: Date.now(), sent: rep.sent, failed: rep.failed, items: rep.items, groups: rep.groups, cancelled: rep.cancelled, reason };
  if (reason === 'manual' && st.enabled) st.lastRunDate = t.date;       // a manual run counts as today's run
  const retryable = reason === 'scheduled' && !rep.cancelled && (rep.paused || (rep.sent === 0 && rep.failed > 0)) && st.attempts < CFG.SMART_MAX_RETRIES && t.minute + CFG.SMART_RETRY_MIN <= toMin(st.window.to);
  const names = await groupNames(getSock);
  if (retryable) {
    st.attempts++;
    st.lastRunDate = null;
    st.plan = { date: t.date, minute: t.minute + CFG.SMART_RETRY_MIN };
    await notify(`${formatReport(rep, names, 'Smart post failed')}\n\n🔁 Retrying in ${CFG.SMART_RETRY_MIN} min (attempt ${st.attempts}/${CFG.SMART_MAX_RETRIES}).`);
  } else {
    await notify(formatReport(rep, names, 'Smart post finished'));
  }
  await S.smart.save();
  return rep;
}

let smartBusy = false;
async function smartTick() {
  if (smartBusy) return;
  const st = smartState();
  if (!st.enabled || current) return;
  const sock = liveBot?.sock;
  if (!sock || !isOpen(sock)) return;
  smartBusy = true;
  try {
    const t = tzNow();
    if (st.lastRunDate === t.date) return;
    if (!st.plan || st.plan.date !== t.date) {
      st.attempts = 0;
      st.plan = { date: t.date, minute: planMinute(-2, st.window) };      // fresh day: anywhere in the window
      if (t.minute > toMin(st.window.to)) st.plan.minute = null;
      await S.smart.save();
    }
    const toM = toMin(st.window.to);
    if (st.plan.minute === null || t.minute > toM + 30) {
      st.lastRunDate = t.date;
      await S.smart.save();
      await notify(`🤖 *Smart post missed today* — the bot was not running during ${st.window.from}–${st.window.to}. It will try again tomorrow.`);
      return;
    }
    if (t.minute < st.plan.minute) return;
    st.lastRunDate = t.date;                 // claim today's run BEFORE posting so it can never double-fire
    await S.smart.save();
    await smartExecute('scheduled');
  } finally { smartBusy = false; }
}

async function smartEnable(window) {
  const st = smartState();
  if (window) st.window = window;
  st.enabled = true;
  const t = tzNow();
  if (st.lastRunDate !== t.date) {
    st.plan = { date: t.date, minute: planMinute(t.minute, st.window) };
    if (st.plan.minute === null) st.lastRunDate = t.date;        // window already over today: begin tomorrow
  }
  await S.smart.save();
  return st;
}
async function smartDisable() { const st = smartState(); st.enabled = false; await S.smart.save(); return st; }
async function smartSetWindow(window) {
  const st = smartState();
  st.window = window;
  const t = tzNow();
  if (st.enabled && st.lastRunDate !== t.date) {
    st.plan = { date: t.date, minute: planMinute(t.minute, window) };
    if (st.plan.minute === null) st.lastRunDate = t.date;
  }
  await S.smart.save();
  return st;
}
async function smartSetReport(to) { const st = smartState(); st.reportTo = to; await S.smart.save(); return st; }
/** Post now, in the background. Counts as today's run when smart posting is on. */
function smartRunNow() {
  if (current) throw Object.assign(new Error('A post is already running'), { busy: true });
  return smartExecute('manual');
}
function smartStatus() {
  const st = smartState();
  const t = tzNow();
  let next = '—';
  if (st.enabled) {
    if (st.lastRunDate === t.date) next = 'tomorrow';
    else if (st.plan?.date === t.date && st.plan.minute !== null) next = `today ~${hhmm(st.plan.minute)}`;
    else next = t.minute > toMin(st.window.to) ? 'tomorrow' : 'planning…';
  }
  return { enabled: st.enabled, window: st.window, tz: t.tz, next, lastRun: st.lastRun, reportTo: st.reportTo, attached: !!liveBot, items: activeItems().length, groups: groupList().length };
}

// ───────────────────────────── lifecycle ─────────────────────────────
let ticker = null;
let lastPurge = 0;
let lastExpiry = 0;
function startTicker() {
  if (ticker) return;
  ticker = setInterval(() => {
    smartTick().catch((e) => log('smart tick error:', e.message));
    if (Date.now() - lastExpiry > CFG.EXPIRY_CHECK_MS && isOpen(liveBot?.sock)) { lastExpiry = Date.now(); expiryTick().catch((e) => log('expiry error:', e.message)); }
    if (Date.now() - lastPurge > 3600000) { lastPurge = Date.now(); purgeInactive().catch(() => {}); }
  }, 30000);
  ticker.unref?.();
  const first = setTimeout(() => smartTick().catch(() => {}), 20000);
  first.unref?.();
}
/** Call on every (re)connect. Safe to call many times. */
function attach(bot) {
  if (bot) liveBot = bot;
  if (bot?.sock) ensureAlbumListener(bot.sock);
  startTicker();
}

/** Used by the commands when lib/connection.js has not called attach() (still keeps the scheduler alive). */
function attachFallback(sock) {
  if (sock && (!liveBot || liveBot.__fallback)) liveBot = { sock, __fallback: true };
  if (sock) ensureAlbumListener(sock);
  startTicker();
}

module.exports = {
  CFG, configure, hydrate, trackAlbumChild, attachFallback, ID_RE, F, MEDIA_DIR,
  // helpers
  cleanId, normNumber, digits, bareJid, fmtDur, fmtDate, estimateMs, fmtCaption, quotedText,
  // listings
  groupOverview, inviteLinks, items, getItem, activeItems, archiveItem, unarchiveItem, archiveMany, unarchiveMany, createItem, addMedia, removeMedia, updateItem, setInactive, setActive, deleteItem, purgeInactive, readMedia, findItemByMessageId, itemFromQuoted, recordSent,
  // groups
  groupList, addGroups, removeGroups, clearGroups, groupNames, nameOf, resolveGroup, looksLikeTarget,
  // media in / out
  collectMedia, resolveNumber, ensureAlbumListener, deliverItem, sockGetter, isOpen, ownJid,
  // runs
  runPost, launchPost, currentRun, cancelRun, formatReport, resumePost, pendingRun, clearPending,
  // v3: settings, speed, skip, group health, expiry, backup
  reportTarget, sendReport, setReportTo, settings, pace, setSpeed, isSkipped, skipGroups, unskipGroups, inspectGroups, addGroupsChecked, checkGroups, cleanGroups,
  parseDuration, expiresAtOf, expiryLine, setExpiry, setDefaultExpiry, relist, expiryTick, deleteAll, buildBackup, importBackup, collectDocument, notifyOwn,
  // smart
  MODES, normMode, bcMode, setBcMode, parseWindow, smartStatus, smartEnable, smartDisable, smartSetWindow, smartSetReport, smartRunNow, smartTick,
  // lifecycle
  attach, attachBot: attach,
  _t: { classify, trackAlbumChild, albumSiblings, unwrap, mediaNode, tzNow, planMinute, albumStep, S, albums },
};
