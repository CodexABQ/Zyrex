'use strict';
/**
 * Marketplace commands (v2). Engine: lib/marketplace.js
 *
 * Products   mpsell · mpadd · mpedit · mpowner · mpdelete · mpremove · mprestore · mpview
 * Requests   mprequest
 * Lists      mplist
 * Groups     mpgadd · mpgremove · mpgroup
 * Posting    mppost · mpcancel · mpbroadcast · mpsmart
 *
 * Works from the owner / sudo / mods, in groups and DMs. Works as sticker commands too
 * (.setcmd mpsell etc.) because every command reads the replied-to message.
 * Long jobs (posting, broadcasting) run in the background — the bot stays responsive and
 * *mpcancel* can stop them at any time.
 */

const mp = require('../lib/marketplace');

// ───────────────────────────── helpers ─────────────────────────────
const prefixOf = (m) => { const x = String(m.text || '').match(/^[^\w\s]{1,2}/); return x ? x[0] : '.'; };
/** Everything after the command word, with the admin's line breaks and spacing kept intact. */
const rawArgs = (m, args) => {
  const t = String(m.text || '');
  if (!t.trim()) return (args || []).join(' ').trim();
  return t.replace(/^\s*\S+[ \t]*/, '').trim();
};
const one = (s, n = 40) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return !t ? '(no caption)' : t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const label = (i) => (i.type === 'request' ? 'Request' : 'Product');
const plus = (n) => (n ? `+${n}` : 'not set');

async function say(sock, m, text) {
  return sock.sendMessage(m.chat, { text: String(text) }, m._raw ? { quoted: m._raw } : undefined);
}
async function sayLong(sock, m, text) {
  const chunks = [];
  let cur = '';
  for (const line of String(text).split('\n')) {
    if (cur.length + line.length + 1 > 3500) { chunks.push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + line;
  }
  if (cur) chunks.push(cur);
  for (const c of chunks) await say(sock, m, c);
}

/** Confirmation message, then the ID as a stand-alone message. Both are remembered, so replying to
 *  either one (".mpowner 234…", ".mpedit new caption", ".mppost go", ".mpdelete") targets this item. */
async function sayItem(sock, m, text, item) {
  const ids = [];
  const a = await say(sock, m, text);
  if (a?.key?.id) ids.push(a.key.id);
  try {
    const b = await sock.sendMessage(m.chat, { text: item.id });
    if (b?.key?.id) ids.push(b.key.id);
  } catch { /* the confirmation already went out */ }
  mp.recordSent(item.id, ids);
}

function cmd(names, description, fn) {
  return {
    commands: names,
    description,
    category: 'marketplace',
    permission: 'sudo',
    group: true,
    private: true,
    run: async (sock, m, args) => {
      mp.attachFallback(sock);                            // keeps everything working even without the connection.js hook
      const toks = rawArgs(m, args).split(/\s+/).filter(Boolean);
      const x = {
        sock, m, toks, raw: rawArgs(m, args), p: prefixOf(m),
        getSock: mp.sockGetter(sock),
        say: (t) => say(sock, m, t),
        sayItem: (t, item) => sayItem(sock, m, t, item),
        sayLong: (t) => sayLong(sock, m, t),
      };
      try { await fn(x); } catch (e) {
        console.log(`[marketplace] ${names[0]} error:`, e);
        try { await x.say(`⚠️ ${e.message || e}`); } catch { /* ignore */ }
      }
    },
  };
}

const noMediaText = (got, usage) => {
  if (got.albumUnknown) return "⚠️ I can't see the photos of that album — I only remember albums that arrived while I was online (for 6 hours). Reply to one photo of it, or send the photos again.";
  if (got.failed) return `⚠️ I couldn't download the media (${got.failed} failed — it may have expired). Send it again and retry.`;
  return usage;
};

async function addMediaTo(x, item) {
  const got = await mp.collectMedia(x.m);
  if (!got.files.length) return x.say(noMediaText(got, `Reply to a photo/video (or an album) with *${x.p}${x.cmdName || 'mpadd'}*.`));
  const r = await mp.addMedia(item.id, got.files, got.sourceIds);
  const bits = [];
  if (r.added) bits.push(`${r.added} added`);
  if (r.dup) bits.push(`${r.dup} already saved`);
  if (!r.added && !r.dup) bits.push('nothing added (limit reached)');
  let msg = `✅ *${item.id}* — ${bits.join(', ')} · ${r.total}/${mp.CFG.MAX_MEDIA} media`;
  if (r.full) msg += ' (full)';
  if (got.failed) msg += `\n⚠️ ${got.failed} file(s) could not be downloaded.`;
  return x.sayItem(msg, item);
}

/** Items named in the arguments (IDs), or the one the replied-to message belongs to. */
function pickItems(x) {
  const ids = x.toks.map(mp.cleanId).filter((t) => mp.ID_RE.test(t));
  const found = ids.map((id) => mp.getItem(id)).filter(Boolean);
  const unknown = ids.filter((id) => !mp.getItem(id));
  if (!ids.length && x.m.quoted) {
    const it = mp.itemFromQuoted(x.m.quoted);
    if (it) found.push(it);
  }
  return { found, unknown };
}

/** "... to <JID or invite link>" at the end. */
function splitTarget(toks) {
  const i = toks.length - 2;
  if (i >= 0 && toks[i].toLowerCase() === 'to' && mp.looksLikeTarget(toks[i + 1])) return { rest: toks.slice(0, i), target: toks[i + 1] };
  return { rest: toks, target: null };
}

async function dmOwner(sock, text) {
  try { await mp.sendReport(sock, text); } catch { /* ignore */ }
}

const cap = (arr, n, f) => { const out = arr.slice(0, n).map(f); if (arr.length > n) out.push(`…and ${arr.length - n} more`); return out; };
const gname = (r) => r.name || r.jid;
/** Add many groups at once and say what happened to each. `tokens` = JIDs / invite links, any separator. */
async function addGroupsFlow(x, tokens) {
  const uniq = [...new Set(tokens)];
  const jids = [], invalid = [];
  for (const t of uniq) {
    if (!mp.looksLikeTarget(t)) { invalid.push(`${t.slice(0, 34)} (not a group JID or invite link)`); continue; }
    try { jids.push(await mp.resolveGroup(x.getSock, t)); } catch (e) { invalid.push(`${t.slice(0, 34)} (${String(e.message).slice(0, 50)})`); }
  }
  const r = await mp.addGroupsChecked(x.getSock, jids);
  const lines = [`👥 *Groups — ${uniq.length} checked*`];
  lines.push(`✅ Added: *${r.added.length}*`);
  if (r.already.length) lines.push(`ℹ️ Already added: *${r.already.length}*`);
  if (r.left.length) lines.push(`🚪 Bot not in group (not added): *${r.left.length}*`);
  if (r.locked.length) lines.push(`🔒 Locked to admins (added, skipped when posting unless the bot is admin): *${r.locked.length}*`);
  if (invalid.length) lines.push(`⚠️ Invalid: *${invalid.length}*`);
  if (r.added.length) lines.push('', '✅ *Added*', ...cap(r.added, 30, (g) => `• ${gname(g)}${r.locked.some((l) => l.jid === g.jid) ? ' 🔒' : ''}`));
  if (r.already.length) lines.push('', 'ℹ️ *Already added*', ...cap(r.already, 15, (g) => `• ${gname(g)}`));
  if (r.left.length) lines.push('', '🚪 *Bot is not in these*', ...cap(r.left, 20, (g) => `• ${g.jid}`));
  if (invalid.length) lines.push('', '⚠️ *Invalid*', ...cap(invalid, 15, (b) => `• ${b}`));
  if (r.unverified) lines.push('', "⚠️ Couldn't check membership/locks with WhatsApp right now — groups were added unchecked. Run *" + x.p + 'mpgroup check* later.');
  lines.push('', `Total groups: ${mp.groupList().length}`);
  await x.sayLong(lines.join('\n'));
  return r;
}
const confirmed = (toks) => /^(confirm|yes|y)$/i.test(toks[toks.length - 1] || '');
const expiryTag = (i) => mp.expiryLine(i);

// ───────────────────────────── help ─────────────────────────────
const help = cmd(['mphelp', 'mp', 'mpmenu'], 'Marketplace command list', async (x) => {
  const p = x.p;
  await x.say([
    '🛒 *Marketplace Commands*', '',
    '*Products*',
    `• *${p}mpsell* — reply to media → new product (caption after it is optional)`,
    `• *${p}mpsell ID* — add media to that product`,
    `• *${p}mpadd* — add media to the latest product`,
    `• *${p}mpedit ID caption* — set caption`,
    `• *${p}mpowner ID* — get owner number`,
    `• *${p}mpowner ID 234xxx* — set owner number`,
    `• *${p}mpdelete* — reply to a post OR use ID — deletes for good`,
    `• *${p}mpdelete all|sell|requests|expired confirm* — bulk delete`,
    `• *${p}mpexpire ID 5d* (or *never* / *default*) · *${p}mpexpire default 7d* — expiry (per item or general)`,
    `• *${p}mprelist ID* / *all* — bring expired listings back · *${p}mpposted* — what was posted`,
    `• *${p}mpremove ID* — mark inactive (auto-deleted after ${mp.CFG.INACTIVE_DAYS} days)`,
    `• *${p}mprestore ID* — bring an inactive item back`,
    `• *${p}mparchive ID* (or reply to a post) — move to the archive: kept, but not posted, never expires or auto-deletes`,
    `• *${p}mparchive all|sell|request* — archive every active product / request · *${p}mplist archived* — see the archive`,
    `• *${p}mpunarchive ID* / *all|sell|request* — put back on the posting list · *${p}mpdelete archived confirm* — delete the archive`,
    `• *${p}mpview ID* — view details + media`, '',
    '*Requests*',
    `• *${p}mprequest text* — create request`,
    `• *${p}mprequest* — reply to media/text → request`,
    `• *${p}mprequest ID* — add media to request`, '',
    '*List*',
    `• *${p}mplist* — summary`,
    `• *${p}mplist sell* · *${p}mplist request*`,
    `• *${p}mplist owner* — full list + numbers`, '',
    '*Groups*',
    `• *${p}mpgadd* / *${p}mpgremove* — add/remove the current group (silent)`,
    `• *${p}mpgadd JID JID …* — many at once; tells you added / already / not in group / locked / invalid`,
    `• *${p}mpgroup add JID1 JID2 …* — same, or invite links`,
    `• *${p}mpgroup remove JID|number …* · *list* · *clear confirm*`,
    `• *${p}mpgroup check* — which groups are left/locked · *${p}mpgroup clean* — drop the dead ones`,
    `• *${p}mpgroup skip 3 5* / *unskip* — keep a group but don't post to it`,
    `• *${p}mpgroup all* — every group the bot is in, with JIDs · *${p}mpgroup pick 1 4* — add by number`,
    `• *${p}mpjid* — JID of the group you type it in`, '',
    '_Tip: after mpsell/mprequest the bot drops the ID as its own message — reply to it with mpowner / mpedit / mppost go / mpdelete / mpremove._', '',
    '*Post*',
    `• *${p}mppost* — preview`,
    `• *${p}mppost go* — post all`,
    `• *${p}mppost go ID* — post one item`,
    `• *${p}mppost go to JID/link* — post to one group only`,
    `• *${p}mppost resume* — continue a run that paused itself`,
    `• *${p}mppost cancel* / *${p}mpcancel* — stop a run`,
    `• *${p}mpreport here* — send all alerts/smart reports to this group instead of your DM (*off* to undo)`,
    `• *${p}mpdelmedia ID 2 3* (or *all*) — remove photos/videos from a listing (reply works too)`,
    `• *${p}mpspeed safe|normal|fast* — posting pace (safe = default, slow + irregular, avoids bans)`, '',
    '*Backup*',
    `• *${p}mpbackup* — sends you a backup file · reply to it with *${p}mpimport* to restore (merges)`, '',
    '*Broadcast*',
    `• *${p}mpbroadcast text* — post by your default mode (see *${p}mpbroadcast mode*)`,
    `• *${p}mpbroadcast -g|-b|-s text* — one time: message only · message + group status · group status only`,
    `• *${p}mpbroadcast ID* — broadcast an existing listing`,
    `• reply to media with *${p}mpbroadcast caption*`,
    '• add *to JID/link* to target one group only', '',
    '*Smart daily post*',
    `• *${p}mpsmart on [09:00-12:30]* · *off* · *status* · *now*`,
    `• *${p}mpsmart window HH:MM-HH:MM* · *report here|owner*`, '',
    '_Sticker tip:_',
    '.setcmd mpsell · .setcmd mpadd · .setcmd mpdelete · .setcmd mpgadd · .setcmd mpgremove',
  ].join('\n'));
});

// ───────────────────────────── products ─────────────────────────────
const mpsell = cmd(['mpsell'], 'Reply to media to create a product (or add media to one)', async (x) => {
  const first = mp.cleanId(x.toks[0]);
  if (x.toks.length === 1 && mp.ID_RE.test(first)) {
    const item = mp.getItem(first);
    if (item && item.type === 'sell') { x.cmdName = 'mpsell'; return addMediaTo(x, item); }
  }
  const got = await mp.collectMedia(x.m);
  if (!got.files.length) {
    return x.say(noMediaText(got, `Reply to a photo, video or album with *${x.p}mpsell [caption]*.\nAdd more media later with *${x.p}mpsell ID* or *${x.p}mpadd*.`));
  }
  const caption = x.raw || got.captions.find(Boolean) || '';
  const owner = x.m.quoted ? await mp.resolveNumber(x.sock, x.m.chat, got.senderJid) : '';
  const item = await mp.createItem({ type: 'sell', caption, ownerNumber: owner, files: got.files, sourceIds: got.sourceIds });
  const lines = [`✅ *Product saved:* *${item.id}*`, `🖼 ${item.media.length} media${caption ? ` · 📝 ${one(caption, 50)}` : ' · no caption yet'}`];
  lines.push(owner ? `📞 Owner: ${plus(owner)}` : `📞 Owner not detected — set it: *${x.p}mpowner ${item.id} 234xxxxxxxxxx*`);
  if (!caption) lines.push(`✏️ Add a caption: *${x.p}mpedit ${item.id} your text*`);
  if (got.failed) lines.push(`⚠️ ${got.failed} file(s) could not be downloaded.`);
  lines.push(`↩️ Reply to the ID below with *${x.p}mpowner 234…* · *${x.p}mpedit caption* · *${x.p}mppost go* · *${x.p}mpdelete*`);
  await x.sayItem(lines.join('\n'), item);
});

const mpadd = cmd(['mpadd'], 'Add replied media to the latest product', async (x) => {
  const sells = mp.activeItems('sell');
  if (!sells.length) return x.say(`No active product yet — create one with *${x.p}mpsell*.`);
  x.cmdName = 'mpadd';
  return addMediaTo(x, sells[sells.length - 1]);
});

const mprequest = cmd(['mprequest'], 'Create a buyer request (text and/or media)', async (x) => {
  const first = mp.cleanId(x.toks[0]);
  if (x.toks.length === 1 && mp.ID_RE.test(first)) {
    const item = mp.getItem(first);
    if (item && item.type === 'request') { x.cmdName = 'mprequest'; return addMediaTo(x, item); }
  }
  const got = await mp.collectMedia(x.m);
  const text = x.raw || mp.quotedText(x.m) || got.captions.find(Boolean) || '';
  if (!text && !got.files.length) {
    return x.say(noMediaText(got, `*${x.p}mprequest what you need* — or reply to a message/photo with *${x.p}mprequest*.\nAdd media to one: *${x.p}mprequest ID* (reply to the media).`));
  }
  const owner = x.m.quoted ? await mp.resolveNumber(x.sock, x.m.chat, got.senderJid || x.m.quoted.key?.participant) : '';
  const item = await mp.createItem({ type: 'request', caption: text, ownerNumber: owner, files: got.files, sourceIds: got.sourceIds });
  await x.sayItem([`✅ *Request saved:* *${item.id}*`, `📝 ${one(text, 60)}${item.media.length ? ` · 🖼 ${item.media.length}` : ''}`, owner ? `📞 ${plus(owner)}` : '', `↩️ Reply to the ID below with *${x.p}mpowner 234…* · *${x.p}mpedit caption* · *${x.p}mppost go* · *${x.p}mpdelete*`].filter(Boolean).join('\n'), item);
});

const mpedit = cmd(['mpedit'], 'Set a listing caption', async (x) => {
  const mm = x.raw.match(/^#?([A-Za-z0-9]{5})(?:\s+([\s\S]+))?$/);
  let item = mm ? mp.getItem(mm[1]) : null;
  let caption = mm?.[2] || '';
  let viaReply = false;
  if (!item && x.m.quoted) { item = mp.itemFromQuoted(x.m.quoted); if (item) { viaReply = true; caption = x.raw; } }
  if (!item) return x.say(`Usage: *${x.p}mpedit ID new caption*\n(or reply to the product's ID message with *${x.p}mpedit new caption*)`);
  if (!caption && x.m.quoted && !viaReply) caption = mp.quotedText(x.m);
  if (!caption.trim()) return x.say(`*${item.id}* current caption:\n${item.caption || '_(none)_'}\n\nChange it: *${x.p}mpedit ${item.id} new caption*`);
  await mp.updateItem(item.id, { caption: caption.trim() });
  await x.say(`✅ Caption updated for *${item.id}*:\n${one(caption, 120)}`);
});

const mpowner = cmd(['mpowner'], 'Get or set the owner number of a listing', async (x) => {
  let { found } = pickItems(x);
  let item = found[0];
  let rest = x.toks;
  if (x.toks.length && mp.ID_RE.test(mp.cleanId(x.toks[0]))) rest = x.toks.slice(1);
  if (!item) return x.say(`Usage: *${x.p}mpowner ID* to see · *${x.p}mpowner ID 234xxxxxxxxxx* to set.`);
  if (!rest.length) {
    return x.say(item.ownerNumber ? `📞 *${item.id}* owner: ${plus(item.ownerNumber)}\nwa.me/${item.ownerNumber}` : `📞 *${item.id}* has no owner number yet.\nSet it: *${x.p}mpowner ${item.id} 234xxxxxxxxxx*`);
  }
  const num = mp.normNumber(rest.join(' '));
  if (!num) return x.say('⚠️ That does not look like a phone number. Use international format, e.g. 2348012345678.');
  await mp.updateItem(item.id, { ownerNumber: num });
  await x.say(`✅ *${item.id}* owner set to ${plus(num)}`);
});

const BULK = { all: 'all', sell: 'sell', sells: 'sell', product: 'sell', products: 'sell', request: 'request', requests: 'request', expired: 'expired', inactive: 'inactive', archived: 'archived', archive: 'archived' };
const mpdelete = cmd(['mpdelete'], 'Permanently delete listings (reply to a post, or use IDs)', async (x) => {
  const kind = BULK[(x.toks[0] || '').toLowerCase()];
  if (kind && !x.m.quoted || kind && x.toks.length > 1 && /^(confirm|yes|y)$/i.test(x.toks[1])) {
    const all = Object.values(mp.items());
    const n = all.filter({ all: (i) => i.status !== 'archived', sell: (i) => i.type === 'sell' && i.status !== 'archived', request: (i) => i.type === 'request' && i.status !== 'archived', expired: (i) => i.status === 'expired', inactive: (i) => i.status === 'inactive', archived: (i) => i.status === 'archived' }[kind]).length;
    if (!n) return x.say(`Nothing to delete (${kind === 'all' ? 'no listings' : kind}).`);
    const word = { all: 'listings (archived ones are kept)', sell: 'products (archived ones are kept)', request: 'requests (archived ones are kept)', expired: 'expired listings', inactive: 'inactive listings', archived: 'archived listings' }[kind];
    if (!confirmed(x.toks)) return x.say(`⚠️ This permanently deletes *${n}* ${word} with their media.\nSend *${x.p}mpdelete ${x.toks[0].toLowerCase()} confirm* to do it.`);
    const ids = await mp.deleteAll(kind);
    return x.say(`🗑 Deleted *${ids.length}* ${word}.`);
  }
  const { found, unknown } = pickItems(x);
  if (!found.length) return x.say(unknown.length ? `⚠️ Not found: ${unknown.join(', ')}` : `Reply to a post (or the original media) with *${x.p}mpdelete*, or use *${x.p}mpdelete ID*.`);
  const done = [];
  for (const it of found) if (await mp.deleteItem(it.id)) done.push(it.id);
  await x.say(`🗑️ Deleted ${done.join(', ')} (with media)${unknown.length ? `\n⚠️ Not found: ${unknown.join(', ')}` : ''}`);
});

const mpremove = cmd(['mpremove'], 'Mark listings inactive', async (x) => {
  const { found, unknown } = pickItems(x);
  if (!found.length) return x.say(unknown.length ? `⚠️ Not found: ${unknown.join(', ')}` : `Usage: *${x.p}mpremove ID* (or reply to its post).`);
  for (const it of found) await mp.setInactive(it.id);
  await x.say(`⏸ Marked inactive: ${found.map((i) => i.id).join(', ')}\nThey won't be posted, and are deleted for good after ${mp.CFG.INACTIVE_DAYS} days. Undo: *${x.p}mprestore ID*${unknown.length ? `\n⚠️ Not found: ${unknown.join(', ')}` : ''}`);
});

const mprestore = cmd(['mprestore'], 'Bring an inactive listing back', async (x) => {
  const { found, unknown } = pickItems(x);
  if (!found.length) return x.say(unknown.length ? `⚠️ Not found: ${unknown.join(', ')}` : `Usage: *${x.p}mprestore ID*`);
  for (const it of found) { if (it.status === 'archived') await mp.unarchiveItem(it.id); else await mp.setActive(it.id); }
  await x.say(`✅ Active again: ${found.map((i) => i.id).join(', ')}${unknown.length ? `\n⚠️ Not found: ${unknown.join(', ')}` : ''}`);
});

const mparchive = cmd(['mparchive', 'mparc'], 'Move listings to the archive (kept, but never posted)', async (x) => {
  const first = (x.toks[0] || '').toLowerCase();
  const kind = { all: 'all', sell: 'sell', sells: 'sell', product: 'sell', products: 'sell', request: 'request', requests: 'request' }[first];
  if (kind && !x.m.quoted || kind && x.toks.length === 1) {
    const ids = await mp.archiveMany(kind);
    if (!ids.length) return x.say('Nothing active to archive.');
    return x.say(`📦 Archived *${ids.length}* ${kind === 'all' ? 'listing' : kind === 'sell' ? 'product' : 'request'}${ids.length === 1 ? '' : 's'}. They stay saved but are not posted.\nBack: *${x.p}mpunarchive all* · see: *${x.p}mplist archived*`);
  }
  if (first === 'list') return x.say(`Use *${x.p}mplist archived*.`);
  const { found, unknown } = pickItems(x);
  if (!found.length) return x.say(unknown.length ? `⚠️ Not found: ${unknown.join(', ')}` : `Usage: *${x.p}mparchive ID* (or reply to its post) · *${x.p}mparchive all|sell|request*`);
  const done = [], was = [];
  for (const it of found) { if (it.status === 'archived') was.push(it.id); else { await mp.archiveItem(it.id); done.push(it.id); } }
  const out = [];
  if (done.length) out.push(`📦 Archived: ${done.join(', ')}\nKept as they are — not posted, no expiry, never auto-deleted. Back: *${x.p}mpunarchive ${done[0]}*`);
  if (was.length) out.push(`ℹ️ Already archived: ${was.join(', ')}`);
  if (unknown.length) out.push(`⚠️ Not found: ${unknown.join(', ')}`);
  await x.say(out.join('\n'));
});

const mpunarchive = cmd(['mpunarchive', 'mpunarc'], 'Bring archived listings back to the posting list', async (x) => {
  const first = (x.toks[0] || '').toLowerCase();
  const kind = { all: 'all', sell: 'sell', sells: 'sell', product: 'sell', products: 'sell', request: 'request', requests: 'request' }[first];
  if (kind && !x.m.quoted || kind && x.toks.length === 1) {
    const ids = await mp.unarchiveMany(kind);
    if (!ids.length) return x.say('📦 Nothing archived to bring back.');
    return x.say(`✅ Back on the posting list: *${ids.length}* listing${ids.length === 1 ? '' : 's'}.\nTheir expiry clock starts again at their next post.`);
  }
  const { found, unknown } = pickItems(x);
  if (!found.length) return x.say(unknown.length ? `⚠️ Not found: ${unknown.join(', ')}` : `Usage: *${x.p}mpunarchive ID* (or reply to its post) · *${x.p}mpunarchive all|sell|request*`);
  const done = [], not = [];
  for (const it of found) { if (await mp.unarchiveItem(it.id)) done.push(it.id); else not.push(it.id); }
  const out = [];
  if (done.length) out.push(`✅ Back on the posting list: ${done.join(', ')}\nExpiry restarts at its next post.`);
  if (not.length) out.push(`ℹ️ Not archived: ${not.join(', ')}`);
  if (unknown.length) out.push(`⚠️ Not found: ${unknown.join(', ')}`);
  await x.say(out.join('\n'));
});

const mpview = cmd(['mpview'], 'View a listing with its media', async (x) => {
  const item = pickItems(x).found[0];
  if (!item) return x.say(`Usage: *${x.p}mpview ID*`);
  const lines = [
    `*${item.id}* · ${label(item)} · ${item.status === 'inactive' ? '⏸ inactive' : item.status === 'expired' ? '⌛ expired' : item.status === 'archived' ? '📦 archived' : '✅ active'}`,
    `📝 ${item.caption ? item.caption : '_(no caption)_'}`,
    `📞 Owner: ${plus(item.ownerNumber)}${item.ownerNumber ? ` (wa.me/${item.ownerNumber})` : ''}`,
    `🖼 ${(item.media || []).length} media · posted ${item.postCount || 0}×${item.lastPostedAt ? ` (last ${mp.fmtDate(item.lastPostedAt)})` : ''}`,
    `📅 Created ${mp.fmtDate(item.createdAt)}${item.firstPostedAt ? ` · first posted ${mp.fmtDate(item.firstPostedAt)}` : ''}`,
    expiryTag(item),
  ];
  if (item.lastPost) lines.push(`📤 Last post: ${item.lastPost.ok} group${item.lastPost.ok === 1 ? '' : 's'} ok${item.lastPost.fail ? `, ${item.lastPost.fail} failed` : ''} (${mp.fmtDate(item.lastPost.at)})`);
  if (item.status === 'inactive' && item.inactiveAt) lines.push(`🗑 Deleted for good on ${mp.fmtDate(item.inactiveAt + mp.CFG.INACTIVE_DAYS * 86400000)}`);
  await x.say(lines.join('\n'));
  const { files, missing } = await mp.readMedia(item);
  if (files.length) await mp.deliverItem(x.getSock, null, x.m.chat, item, files);
  if (missing) await x.say(`⚠️ ${missing} media file(s) are missing on disk.`);
});

// ───────────────────────────── lists ─────────────────────────────
const mplist = cmd(['mplist'], 'List products / requests / owners', async (x) => {
  const sub = (x.toks[0] || '').toLowerCase();
  const all = Object.values(mp.items()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const act = (t) => all.filter((i) => i.status !== 'inactive' && i.status !== 'expired' && i.status !== 'archived' && (!t || i.type === t));
  const arch = (t) => all.filter((i) => i.status === 'archived' && (!t || i.type === t));
  const exp = () => all.filter((i) => i.status === 'expired');
  const off = (t) => all.filter((i) => i.status === 'inactive' && (!t || i.type === t));
  const row = (i, withOwner) => `${i.status === 'inactive' ? '⏸ ' : ''}*${i.id}* ${one(i.caption, 34)} · 🖼${(i.media || []).length}${i.postCount ? ` · ${i.postCount}×` : ''}${i.firstPostedAt && i.status === 'active' && mp.expiresAtOf(i) ? ` · ⏳${mp.expiryLine(i).replace(/^⏳ expires in /, '').replace(' (own setting)', '*')}` : ''}${withOwner ? ` · ${i.ownerNumber ? plus(i.ownerNumber) : '⚠️ no owner'}` : ''}`;

  if (!sub) {
    const st = mp.smartStatus();
    return x.say([
      '🛒 *Marketplace*',
      `Products: *${act('sell').length}* active${off('sell').length ? ` · ${off('sell').length} inactive` : ''}`,
      `Requests: *${act('request').length}* active${off('request').length ? ` · ${off('request').length} inactive` : ''}`,
      ...(exp().length ? [`⌛ Expired: *${exp().length}* (relist: *${x.p}mprelist all*)`] : []),
      ...(arch().length ? [`📦 Archived: *${arch().length}* (not posted · see *${x.p}mplist archived*)`] : []),
      `Groups: *${mp.groupList().length}*${mp.settings().skip.length ? ` (${mp.settings().skip.length} skipped)` : ''} · Speed: *${mp.settings().speed}* · Default expiry: *${mp.settings().expiryDays ? mp.settings().expiryDays + 'd' : 'never'}*`,
      `Smart post: ${st.enabled ? `ON (${st.window.from}–${st.window.to}, next ${st.next})` : 'OFF'}`,
      '', `Details: *${x.p}mplist sell* · *${x.p}mplist request* · *${x.p}mplist owner* · *${x.p}mplist expired* · *${x.p}mplist archived*`,
    ].join('\n').replace(/\n\n\n/g, '\n\n').replace(/\n\n(Groups:)/, '\n$1'));
  }
  if (sub === 'sell' || sub === 'request') {
    const a = act(sub), o = off(sub);
    const ar = arch(sub);
    if (!a.length && !o.length && !ar.length) return x.say(`No ${sub === 'sell' ? 'products' : 'requests'} yet.`);
    const out = [`🛒 *${sub === 'sell' ? 'Products' : 'Requests'}* (${a.length} active)`, ...a.map((i) => row(i))];
    if (o.length) out.push('', `⏸ *Inactive* (${o.length})`, ...o.map((i) => row(i)));
    if (ar.length) out.push('', `📦 *Archived* (${ar.length}) — not posted`, ...ar.map((i) => row(i)));
    return x.sayLong(out.join('\n'));
  }
  if (sub === 'expired') {
    const e = exp();
    if (!e.length) return x.say('No expired listings.');
    return x.sayLong([`⌛ *Expired* (${e.length}) — *${x.p}mprelist ID* or *${x.p}mprelist all*`, ...e.map((i) => `*${i.id}* ${one(i.caption, 30)} · ${expiryTag(i).replace('⌛ ', '')}`)].join('\n'));
  }
  if (sub === 'archived' || sub === 'archive') {
    const a = arch();
    if (!a.length) return x.say(`📦 Nothing archived. Archive with *${x.p}mparchive ID* (or reply to a post).`);
    return x.sayLong([`📦 *Archived* (${a.length}) — kept, never posted, never expire`, ...a.map((i) => `${i.type === 'request' ? '🔎' : '🛍'} ${row(i)}`), '', `Bring back: *${x.p}mpunarchive ID* or *all* · delete them: *${x.p}mpdelete archived confirm*`].join('\n'));
  }
  if (sub === 'owner' || sub === 'owners') {
    const a = act();
    if (!a.length) return x.say('Nothing listed yet.');
    const out = [`📞 *All active listings + owners* (${a.length})`, ...a.map((i) => `${i.type === 'request' ? '🔎' : '🛍'} ${row(i, true)}`)];
    return x.sayLong(out.join('\n'));
  }
  return x.say(`Usage: *${x.p}mplist* · *${x.p}mplist sell* · *${x.p}mplist request* · *${x.p}mplist owner* · *${x.p}mplist expired* · *${x.p}mplist archived*`);
});

// ───────────────────────────── groups ─────────────────────────────
const mpgadd = cmd(['mpgadd'], 'Add the current group, or many groups by JID', async (x) => {
  const toks = x.raw.split(/[\s,;]+/).filter(Boolean);
  if (toks.length) return addGroupsFlow(x, toks);
  if (!x.m.isGroup) return x.say(`Use this inside the group you want to add — or *${x.p}mpgadd JID JID …* (any number).`);
  const had = mp.groupList().includes(x.m.chat);
  const r = await mp.addGroupsChecked(x.getSock, [x.m.chat]);
  let name = r.added[0]?.name || mp.nameOf(x.m.chat, null);
  await dmOwner(x.sock, `${had ? 'ℹ️ Already in the marketplace list' : '✅ Marketplace group added'}: ${name || x.m.chat}${r.locked.length ? '\n🔒 Locked to admins — it will be skipped when posting unless the bot is admin.' : ''}\nTotal groups: ${mp.groupList().length}`);
});

const mpgremove = cmd(['mpgremove'], 'Remove the current group (silent)', async (x) => {
  if (!x.m.isGroup) return x.say(`Use this inside the group you want to remove — or *${x.p}mpgroup remove JID*.`);
  const removed = await mp.removeGroups([x.m.chat]);
  const name = mp.nameOf(x.m.chat, null);
  await dmOwner(x.sock, `${removed.length ? '🗑 Marketplace group removed' : 'ℹ️ That group was not in the list'}: ${name || x.m.chat}\nTotal groups: ${mp.groupList().length}`);
});

const mpgroup = cmd(['mpgroup', 'mpgroups'], 'Manage marketplace groups by JID', async (x) => {
  const sub = (x.toks[0] || '').toLowerCase();
  const rest = x.raw.split(/[\s,;]+/).filter(Boolean).slice(1);
  const byNumberOrJid = async (tokens) => {
    const list = mp.groupList();
    const jids = [], bad = [];
    for (const t of tokens) {
      if (/^\d{1,3}$/.test(t)) { const j = list[Number(t) - 1]; if (j) jids.push(j); else bad.push(`#${t} (no such number)`); continue; }
      try { jids.push(await mp.resolveGroup(x.getSock, t)); } catch (e) { bad.push(`${t.slice(0, 30)} (${String(e.message).slice(0, 50)})`); }
    }
    return { jids, bad };
  };
  if (sub === 'add') {
    if (!rest.length) return x.say(`Usage: *${x.p}mpgroup add JID1 JID2 …* (JIDs end in @g.us; invite links work too)`);
    return addGroupsFlow(x, rest);
  }
  if (sub === 'remove' || sub === 'rm' || sub === 'del') {
    if (!rest.length) return x.say(`Usage: *${x.p}mpgroup remove JID* (or the number from *${x.p}mpgroup list*)`);
    const { jids, bad } = await byNumberOrJid(rest);
    const removed = await mp.removeGroups(jids);
    return x.say([`🗑 Removed: *${removed.length}*`, jids.length - removed.length ? `ℹ️ Not in the list: ${jids.length - removed.length}` : '', bad.length ? `⚠️ Skipped:\n${bad.map((b) => `• ${b}`).join('\n')}` : '', `Total groups: ${mp.groupList().length}`].filter(Boolean).join('\n'));
  }
  if (sub === 'skip' || sub === 'unskip') {
    if (!rest.length) return x.say(`Usage: *${x.p}mpgroup ${sub} 3 5* (numbers from *${x.p}mpgroup list*) or JIDs${sub === 'unskip' ? ' · or *unskip all*' : ''}`);
    let done;
    if (sub === 'unskip' && rest[0].toLowerCase() === 'all') done = await mp.unskipGroups('all');
    else { const { jids, bad } = await byNumberOrJid(rest); done = await (sub === 'skip' ? mp.skipGroups(jids) : mp.unskipGroups(jids)); if (bad.length) await x.say(`⚠️ Skipped input:\n${bad.map((b) => `• ${b}`).join('\n')}`); }
    const names = await mp.groupNames(x.getSock);
    return x.say([`${sub === 'skip' ? '⏭ Now skipped' : '▶️ Posting again to'}: *${done.length}*`, ...cap(done, 20, (j) => `• ${mp.nameOf(j, names) || j}`), '', `Skipped groups stay in your list but get no posts. Currently skipped: ${mp.settings().skip.length}`].join('\n'));
  }
  if (sub === 'check' || sub === 'clean') {
    if (!mp.groupList().length) return x.say('No groups yet.');
    await x.say('🔎 Checking every group with WhatsApp…');
    const r = await mp.checkGroups(x.getSock);
    if (r.error) return x.say(`⚠️ Couldn't check right now (${r.error}). Nothing was changed.`);
    const by = (st) => r.rows.filter((g) => g.state === st);
    const left = by('left'), locked = by('locked'), ok = by('ok');
    if (sub === 'clean') {
      const gone = await mp.cleanGroups(r.rows, false);
      return x.say([`🧹 Removed *${gone.length}* group${gone.length === 1 ? '' : 's'} the bot is no longer in.`, ...cap(left, 20, (g) => `• ${gname(g)}`), locked.length ? `\n🔒 ${locked.length} locked group${locked.length === 1 ? '' : 's'} kept — skip them with *${x.p}mpgroup skip N*` : '', `Total groups: ${mp.groupList().length}`].filter(Boolean).join('\n'));
    }
    const idx = (g) => mp.groupList().indexOf(g.jid) + 1;
    const out = [`🔎 *Group check* — ${r.rows.length} groups`, `✅ Healthy: *${ok.length}* · 🔒 Locked: *${locked.length}* · 🚪 Bot not in: *${left.length}*${r.rows.some((g) => g.skipped) ? ` · ⏭ Skipped: ${r.rows.filter((g) => g.skipped).length}` : ''}`];
    if (left.length) out.push('', '🚪 *Bot is no longer in (will always fail)*', ...cap(left, 25, (g) => `${idx(g)}. ${gname(g)}`), `→ *${x.p}mpgroup clean* removes them`);
    if (locked.length) out.push('', '🔒 *Locked to admins (bot not admin)*', ...cap(locked, 25, (g) => `${idx(g)}. ${gname(g)}${g.skipped ? ' ⏭' : ''}`), `→ *${x.p}mpgroup skip N* to leave them out`);
    return x.sayLong(out.join('\n'));
  }
  if (sub === 'list' || sub === 'ls' || !sub) {
    const list = mp.groupList();
    if (!list.length) return x.say(`No groups yet. Use *${x.p}mpgadd* inside a group, or *${x.p}mpgadd JID JID …*.`);
    const names = await mp.groupNames(x.getSock);
    const out = [`👥 *Marketplace groups* (${list.length})`];
    const ov = await mp.groupOverview(x.getSock).catch(() => ({ rows: [] }));
    const info = new Map(ov.rows.map((g) => [g.jid, g]));
    const state = (j) => { const g = info.get(j); return g ? ` · ${g.locked ? (g.admin ? 'locked (bot admin)' : "locked (bot can't post)") : 'open'} · ${g.size} members` : ''; };
    list.forEach((j, i) => out.push(`${i + 1}. ${mp.nameOf(j, names) || '(unknown name)'}${names && !names[j] ? ' ⚠️ bot not in it' : ''}${mp.isSkipped(j) ? ' ⏭ skipped' : ''}${state(j)}\n    ${j}`));
    return x.sayLong(out.join('\n'));
  }
  if (sub === 'all' || sub === 'pick') {
    const ov = await mp.groupOverview(x.getSock);
    if (ov.error) return x.say(`⚠️ Couldn't read the group list from WhatsApp right now (${ov.error}). Try again in a moment.`);
    const all = ov.rows;
    if (!all.length) return x.say('The bot is not in any groups.');
    if (sub === 'pick') {
      if (!rest.length) return x.say(`Usage: *${x.p}mpgroup pick 1 4 7* — numbers from *${x.p}mpgroup all*`);
      const picked = [], bad = [];
      for (const t of rest) { const g = /^\d{1,4}$/.test(t) ? all[Number(t) - 1] : null; if (g) picked.push(g.jid); else bad.push(t.slice(0, 20)); }
      if (bad.length) await x.say(`⚠️ Not a valid number: ${bad.join(', ')}`);
      return picked.length ? addGroupsFlow(x, picked) : undefined;
    }
    // filters: added | new | open | locked   ·   links
    const words = rest.map((w) => w.toLowerCase());
    const wantLinks = words.some((w) => /^links?$/.test(w));
    const flt = words.find((w) => ['added', 'new', 'open', 'locked', 'blocked'].includes(w));
    const keep = { added: (g) => g.inMp, new: (g) => !g.inMp, open: (g) => !g.locked, locked: (g) => g.locked, blocked: (g) => !g.canPost }[flt] || (() => true);
    const num = new Map(all.map((g, i) => [g.jid, i + 1]));          // numbers never change with the filter
    const shown = all.filter(keep);
    if (!shown.length) return x.say(`No groups match "${flt}".`);
    let links = {};
    if (wantLinks) {
      const adminRows = shown.filter((g) => g.admin);
      const cap = 60;
      if (adminRows.length > cap) await x.say(`🔗 Reading links for the first ${cap} of ${adminRows.length} groups where the bot is admin — narrow it with *${x.p}mpgroup all new links* / *added links* / *open links* for the rest.`);
      else await x.say(`🔗 Reading invite links for ${adminRows.length} group${adminRows.length === 1 ? '' : 's'} where the bot is admin…`);
      links = await mp.inviteLinks(x.getSock, adminRows.slice(0, cap));
    }
    const tag = (g) => [g.locked ? (g.admin ? 'locked (bot is admin, can post)' : "locked (bot can't post)") : 'open', g.size ? `${g.size} members` : null, g.admin ? 'bot admin' : null, g.skipped ? 'skipped' : null, g.community ? 'community' : null].filter(Boolean).join(' · ');
    const rowOf = (g) => [`${num.get(g.jid)}. ${g.name}`, `    ${tag(g)}`, `    ${g.jid}`, ...(wantLinks ? [`    ${links[g.jid] ? 'link: ' + links[g.jid] : g.admin ? 'link: could not read' : 'link: none (bot is not admin)'}`] : [])].join('\n');
    const inMp = shown.filter((g) => g.inMp), notIn = shown.filter((g) => !g.inMp);
    const out = [`📋 *Groups the bot is in* (${all.length}) — in marketplace: *${all.filter((g) => g.inMp).length}* · not in it: *${all.filter((g) => !g.inMp).length}* · locked: *${all.filter((g) => g.locked).length}* (can't post in ${all.filter((g) => !g.canPost).length})${flt ? ` · showing: ${flt}` : ''}`];
    if (inMp.length) out.push('', `✅ *IN the marketplace* (${inMp.length})`, ...inMp.map(rowOf));
    if (notIn.length) out.push('', `➕ *NOT in the marketplace* (${notIn.length})`, ...notIn.map(rowOf));
    out.push('', `Add: *${x.p}mpgroup pick 1 4 7* (the numbers above) · *${x.p}mpgadd JID JID …*`, `Filter: *${x.p}mpgroup all new|added|open|locked* · add *links* to also get invite links (needs bot admin)`);
    return x.sayLong(out.join('\n'));
  }
  if (sub === 'clear') {
    const n = mp.groupList().length;
    if (!n) return x.say('No groups to clear.');
    if (!confirmed(x.toks)) return x.say(`⚠️ This removes all *${n}* marketplace group${n === 1 ? '' : 's'}.\nSend *${x.p}mpgroup clear confirm* to do it.`);
    const c = await mp.clearGroups();
    await mp.unskipGroups('all');
    return x.say(`🧹 Cleared ${c} group${c === 1 ? '' : 's'}.`);
  }
  return x.say(`Usage: *${x.p}mpgroup add|remove|list|check|clean|skip|unskip|all|pick|clear*`);
});

// ───────────────────────────── posting ─────────────────────────────
function startRun(x, { list, groups, withStatus, mode, title, intro }) {
  const names = [];
  const est = mp.estimateMs(list.length, groups.length);
  x.say(`${intro}\n⏱ about ${mp.fmtDur(est)} · send *${x.p}mpcancel* to stop.`).catch(() => {});
  mp.launchPost({
    getSock: x.getSock, list, groups, withStatus, mode, source: title === 'Broadcast finished' ? 'broadcast' : 'manual',
    onProgress: ({ done, total }) => {
      if (total >= 6 && done < total && done % 5 === 0) x.say(`⏳ ${done}/${total} listings done…`).catch(() => {});
    },
  }, async (err, rep) => {
    try {
      if (err) return await x.say(`⚠️ ${err.message}`);
      names.push(await mp.groupNames(x.getSock));
      await x.sayLong(mp.formatReport(rep, names[0], title));
      if (rep.paused) await dmOwner(x.sock, `⏸ Post paused: ${rep.paused}\nResume: *${x.p}mppost resume*`);
    } catch (e) { console.log('[marketplace] report failed:', e.message); }
  });
}

const mpjid = cmd(['mpjid', 'gjid'], 'Show the JID of this group', async (x) => {
  if (!x.m.isGroup) return x.say(`Use *${x.p}mpjid* inside a group — or *${x.p}mpgroup all* to see every group the bot is in.`);
  let name = '';
  try { name = (await x.getSock().groupMetadata(x.m.chat)).subject || ''; } catch { /* ignore */ }
  await x.say(`${name ? `*${name}*\n` : ''}${x.m.chat}`);
});

const mppost = cmd(['mppost'], 'Preview or post listings to the marketplace groups', async (x) => {
  const sub = (x.toks[0] || '').toLowerCase();
  if (sub === 'cancel' || sub === 'stop') {
    return x.say(mp.cancelRun() ? '🛑 Stopping after the message being sent…' : 'Nothing is running.');
  }
  const groups0 = mp.groupList();
  if (sub === 'resume') {
    const pd = mp.pendingRun();
    if (!pd) return x.say('Nothing paused to resume.');
    if (mp.currentRun()) return x.say(`⏳ A post is already running. Stop it with *${x.p}mpcancel*.`);
    const names = [];
    x.say(`▶️ Resuming: ${pd.ids.length} listing${pd.ids.length === 1 ? '' : 's'} left · *${x.p}mpcancel* stops it.`).catch(() => {});
    const p = mp.resumePost(async (err, rep) => {
      try {
        if (err) return await x.say(`⚠️ ${err.message}`);
        names.push(await mp.groupNames(x.getSock));
        await x.sayLong(mp.formatReport(rep, names[0], 'Post finished'));
        if (rep.paused) await dmOwner(x.sock, `⏸ Post paused again: ${rep.paused}\nResume: *${x.p}mppost resume*`);
      } catch (e) { console.log('[marketplace] report failed:', e.message); }
    });
    if (!p) return x.say('Nothing left to resume.');
    return;
  }
  if (sub === 'go') {
    const { rest, target } = splitTarget(x.toks.slice(1));
    const idTok = rest[0] ? mp.cleanId(rest[0]) : null;
    let list;
    if (idTok) {
      const it = mp.getItem(idTok);
      if (!it) return x.say(`⚠️ No listing with ID *${idTok}*.`);
      if (it.status === 'inactive') return x.say(`⚠️ *${it.id}* is inactive — bring it back with *${x.p}mprestore ${it.id}*.`);
      if (it.status === 'expired') return x.say(`⌛ *${it.id}* has expired — bring it back with *${x.p}mprelist ${it.id}*.`);
      if (it.status === 'archived') return x.say(`📦 *${it.id}* is archived — bring it back with *${x.p}mpunarchive ${it.id}* first.`);
      list = [it];
    } else {
      const viaReply = x.m.quoted ? mp.itemFromQuoted(x.m.quoted) : null;
      if (viaReply) {
        if (viaReply.status === 'inactive') return x.say(`⚠️ *${viaReply.id}* is inactive — bring it back with *${x.p}mprestore ${viaReply.id}*.`);
        if (viaReply.status === 'expired') return x.say(`⌛ *${viaReply.id}* has expired — bring it back with *${x.p}mprelist ${viaReply.id}*.`);
        if (viaReply.status === 'archived') return x.say(`📦 *${viaReply.id}* is archived — bring it back with *${x.p}mpunarchive ${viaReply.id}* first.`);
        list = [viaReply];
      } else list = mp.activeItems();
    }
    if (!list.length) return x.say(`Nothing to post yet — add listings with *${x.p}mpsell* / *${x.p}mprequest*.`);
    const groups = target ? [await mp.resolveGroup(x.getSock, target)] : [...groups0];
    if (!groups.length) return x.say(`No groups yet — use *${x.p}mpgadd* in a group, or *${x.p}mpgroup add JID*.`);
    if (mp.currentRun()) return x.say(`⏳ A post is already running. Stop it with *${x.p}mpcancel*.`);
    return startRun(x, { list, groups, withStatus: false, title: 'Post finished', intro: `📤 Posting *${list.length}* listing${list.length === 1 ? '' : 's'} to *${groups.length}* group${groups.length === 1 ? '' : 's'}…` });
  }
  // preview
  const list = mp.activeItems();
  const lines = ['📦 *Post preview*',
    `Groups: *${groups0.length}* · Listings: *${list.length}* (${list.filter((i) => i.type === 'sell').length} products, ${list.filter((i) => i.type === 'request').length} requests)`,
    `Estimated time: ~${mp.fmtDur(mp.estimateMs(list.length, groups0.length))} · speed *${mp.settings().speed}*${mp.settings().skip.length ? ` · ${mp.settings().skip.length} group(s) skipped` : ''}`, ''];
  list.slice(0, 25).forEach((i, n) => lines.push(`${n + 1}. *${i.id}* ${one(i.caption, 34)} · ${(i.media || []).length > 1 ? `📚 album of ${i.media.length}` : (i.media || []).length ? '🖼 1' : 'text'}`));
  if (list.length > 25) lines.push(`…and ${list.length - 25} more`);
  const nArch = Object.values(mp.items()).filter((i) => i.status === 'archived').length;
  if (nArch) lines.push(`📦 ${nArch} archived (not included)`);
  if (!groups0.length) lines.push('', `⚠️ No groups yet — *${x.p}mpgadd* in a group, or *${x.p}mpgroup add JID*.`);
  else if (list.length) lines.push('', `▶️ *${x.p}mppost go* — post all · *${x.p}mppost go ID* — one item · *${x.p}mppost go to JID* — one group`);
  if (mp.currentRun()) lines.push('', '⏳ A run is in progress right now.');
  if (mp.pendingRun()) lines.push('', `⏸ A paused run is waiting — *${x.p}mppost resume* (${mp.pendingRun().ids.length} listing(s) left).`);
  await x.sayLong(lines.join('\n'));
});

const mpcancel = cmd(['mpcancel'], 'Stop a running post / broadcast', async (x) => {
  if (mp.cancelRun()) return x.say('🛑 Stopping after the message being sent…');
  if (mp.pendingRun()) { await mp.clearPending(); return x.say('🛑 The paused run was dropped.'); }
  await x.say('Nothing is running.');
});

const MODE_TEXT = { group: 'message only (no group status)', both: 'message + group status', status: 'group status only (no message)' };
const MODE_ALIAS = { g: 'group', group: 'group', msg: 'group', message: 'group', chat: 'group', b: 'both', both: 'both', all: 'both', s: 'status', status: 'status', st: 'status' };

const mpbroadcast = cmd(['mpbroadcast', 'mpbc'], 'One-off message and/or group status to the marketplace groups', async (x) => {
  let text = x.raw;
  let target = null;
  // "mpbroadcast mode [group|both|status]" shows / sets the default
  const mm = text.match(/^mode(?:\s+(\S+))?\s*$/i);
  if (mm) {
    if (!mm[1]) return x.say(`📣 Broadcast mode: *${mp.bcMode()}* — ${MODE_TEXT[mp.bcMode()]}\n\nChange it: *${x.p}mpbroadcast mode group* · *both* · *status*\nOne time only: add *-g* (message only), *-b* (both) or *-s* (status only) in front, e.g. *${x.p}mpbroadcast -s Hello*`);
    const set = MODE_ALIAS[mm[1].toLowerCase()];
    if (!set) return x.say(`Use *group*, *both* or *status*.`);
    await mp.setBcMode(set);
    return x.say(`✅ Broadcast mode is now *${set}* — ${MODE_TEXT[set]}.`);
  }
  // one-time flag: -g / -b / -s (also --group, --both, --status) at the start
  let mode = mp.bcMode();
  const fm = text.match(/^--?(group|both|status|g|b|s)\b\s*/i);
  if (fm) { mode = MODE_ALIAS[fm[1].toLowerCase()]; text = text.slice(fm[0].length); x.raw = text; }
  const tm = x.raw.match(/(?:^|\s)to\s+(\S+)\s*$/i);
  if (tm && mp.looksLikeTarget(tm[1])) { target = tm[1]; text = x.raw.slice(0, tm.index).trim(); }

  const got = await mp.collectMedia(x.m);
  let item = null;
  const quotedItem = !text && !got.files.length && x.m.quoted ? mp.itemFromQuoted(x.m.quoted) : null;
  if (quotedItem) {
    if (quotedItem.status === 'inactive') return x.say(`⚠️ *${quotedItem.id}* is inactive — *${x.p}mprestore ${quotedItem.id}* first.`);
    if (quotedItem.status === 'expired') return x.say(`⌛ *${quotedItem.id}* has expired — *${x.p}mprelist ${quotedItem.id}* first.`);
    item = quotedItem;
  } else if (got.files.length) {
    item = { virtual: true, id: 'BROADCAST', type: 'broadcast', caption: text || got.captions.find(Boolean) || '', _files: got.files, media: [] };
  } else {
    const idTok = mp.cleanId(text);
    const existing = mp.ID_RE.test(idTok) ? mp.getItem(idTok) : null;
    if (existing) {
      if (existing.status === 'inactive') return x.say(`⚠️ *${existing.id}* is inactive — *${x.p}mprestore ${existing.id}* first.`);
      if (existing.status === 'expired') return x.say(`⌛ *${existing.id}* has expired — *${x.p}mprelist ${existing.id}* first.`);
      item = existing;
    } else {
      const t = text || mp.quotedText(x.m);
      if (!t) return x.say(noMediaText(got, `*${x.p}mpbroadcast your message* · *${x.p}mpbroadcast ID* · or reply to media with *${x.p}mpbroadcast caption*\nAdd *to JID/link* to send to one group only.`));
      item = { virtual: true, id: 'BROADCAST', type: 'broadcast', caption: t, _files: [], media: [] };
    }
  }
  const groups = target ? [await mp.resolveGroup(x.getSock, target)] : [...mp.groupList()];
  if (!groups.length) return x.say(`No groups yet — *${x.p}mpgadd* in a group, or *${x.p}mpgroup add JID*.`);
  if (mp.currentRun()) return x.say(`⏳ A post is already running. Stop it with *${x.p}mpcancel*.`);
  startRun(x, { list: [item], groups, mode, title: 'Broadcast finished', intro: `📣 Broadcasting to *${groups.length}* group${groups.length === 1 ? '' : 's'} (${MODE_TEXT[mode]})…` });
});

// ───────────────────────────── smart daily post ─────────────────────────────
const mpsmart = cmd(['mpsmart'], 'Automatic daily post at a random time in a window', async (x) => {
  const sub = (x.toks[0] || 'status').toLowerCase();
  const arg = x.toks.slice(1).join(' ');
  const show = () => {
    const s = mp.smartStatus();
    const lines = [
      `🤖 *Smart daily post* — ${s.enabled ? '✅ ON' : '⏸ OFF'}`,
      `Window: *${s.window.from}–${s.window.to}* (${s.tz})`,
      `Next run: ${s.next}`,
      s.lastRun ? `Last run: ${mp.fmtDate(s.lastRun.at)} — sent ${s.lastRun.sent}${s.lastRun.failed ? `, failed ${s.lastRun.failed}` : ''}${s.lastRun.cancelled ? ' (stopped)' : ''}` : 'Last run: —',
      `Active listings: ${s.items} · Groups: ${s.groups}`,
      `Reports go to: ${s.reportTo ? (s.reportTo === x.m.chat ? 'this chat' : s.reportTo) : 'your own chat'}`,
    ];
    if (!s.attached) lines.push('', '⚠️ Not hooked into the connection yet — add the one `require("./marketplace").attach(bot)` line to lib/connection.js (see install notes), otherwise it cannot run on its own.');
    lines.push('', `*${x.p}mpsmart on|off|now|window 09:00-12:30|report here|owner*`);
    return lines.join('\n');
  };
  if (sub === 'status') return x.say(show());
  if (sub === 'on') {
    let w = null;
    if (arg) { w = mp.parseWindow(arg); if (!w) return x.say('⚠️ Window format: *09:00-12:30* (24h, at least 5 minutes, same day).'); }
    await mp.smartEnable(w);
    return x.say(`${show()}\n\nIt posts everything active, once a day, at a random time inside the window.`);
  }
  if (sub === 'off') { await mp.smartDisable(); return x.say('⏸ Smart daily post turned OFF.'); }
  if (sub === 'window') {
    const w = mp.parseWindow(arg);
    if (!w) return x.say('Usage: *mpsmart window 09:00-12:30* (24h, same day, at least 5 minutes).');
    await mp.smartSetWindow(w);
    return x.say(show());
  }
  if (sub === 'report') {
    const a = arg.toLowerCase();
    if (a === 'here') { await mp.smartSetReport(x.m.chat); return x.say('✅ Smart-post reports will be sent to this chat.'); }
    if (a === 'owner' || a === 'me') { await mp.smartSetReport(null); return x.say('✅ Smart-post reports will go to your own chat.'); }
    return x.say('Usage: *mpsmart report here* or *mpsmart report owner*');
  }
  if (sub === 'now' || sub === 'run') {
    if (!mp.smartStatus().attached) return x.say('⚠️ Smart posting needs the connection hook first — see the install notes (one line in lib/connection.js).');
    if (mp.currentRun()) return x.say(`⏳ A post is already running. Stop it with *${x.p}mpcancel*.`);
    const p = mp.smartRunNow();
    p.catch((e) => console.log('[marketplace] smart now:', e.message));
    return x.say('🤖 Smart post started now — the report will arrive in your chat when it finishes. *' + x.p + 'mpcancel* stops it.');
  }
  return x.say(show());
});


// ───────────────────────────── expiry, history, speed, backup ─────────────────────────────
const mpposted = cmd(['mpposted'], 'What has been posted (per listing)', async (x) => {
  const { found } = pickItems(x);
  const all = Object.values(mp.items()).filter((i) => i.status !== 'inactive');
  const list = found.length ? found : all.filter((i) => i.postCount).sort((a, b) => (b.lastPostedAt || 0) - (a.lastPostedAt || 0));
  const never = all.filter((i) => !i.postCount && i.status === 'active');
  if (!list.length && !never.length) return x.say('Nothing listed yet.');
  const out = ['📤 *Posted listings*'];
  for (const i of list.slice(0, 40)) {
    out.push(`*${i.id}* ${one(i.caption, 30)}`, `   ${i.postCount || 0}× · last ${i.lastPostedAt ? mp.fmtDate(i.lastPostedAt) : '—'}${i.lastPost ? ` (${i.lastPost.ok} ok${i.lastPost.fail ? `, ${i.lastPost.fail} failed` : ''})` : ''} · ${expiryTag(i)}`);
  }
  if (list.length > 40) out.push(`…and ${list.length - 40} more`);
  if (!found.length && never.length) out.push('', `🆕 *Never posted* (${never.length}): ${never.slice(0, 30).map((i) => i.id).join(', ')}${never.length > 30 ? '…' : ''}`);
  await x.sayLong(out.join('\n'));
});

const mpexpire = cmd(['mpexpire', 'mpexpiry'], 'Expiry per listing or general (default 7 days after first post)', async (x) => {
  const st = mp.settings();
  const usage = [
    '⏳ *Expiry*',
    `General default: *${st.expiryDays ? st.expiryDays + ' days' : 'never'}* after a listing is first posted.`,
    `• *${x.p}mpexpire ID 3d* — this listing only (also: 12h, 2w, *never*, *default*)`,
    `• reply to a listing with *${x.p}mpexpire 3d*`,
    `• *${x.p}mpexpire default 7d* (or *off*) — the general setting`,
    `• *${x.p}mpexpire all 5d* — give every active listing its own 5 days`,
    `Expired listings are not deleted: relist with *${x.p}mprelist*. They are deleted ${mp.CFG.EXPIRED_DELETE_DAYS} days after expiring.`,
  ];
  if (!x.toks.length) {
    const soon = mp.activeItems().map((i) => ({ i, at: mp.expiresAtOf(i) })).filter((r) => r.at).sort((a, b) => a.at - b.at).slice(0, 10);
    if (soon.length) usage.push('', '*Next to expire*', ...soon.map(({ i }) => `• ${i.id} ${one(i.caption, 26)} — ${expiryTag(i).replace('⏳ ', '')}`));
    return x.sayLong(usage.join('\n'));
  }
  const first = x.toks[0].toLowerCase();
  if (first === 'default' || first === 'general') {
    if (!x.toks[1]) return x.say(usage.join('\n'));
    try { const d = await mp.setDefaultExpiry(x.toks[1]); return x.say(`✅ General expiry: *${d ? d + ' days' : 'never'}* after first post.${d ? '' : ''}`); } catch (e) { return x.say(`⚠️ ${e.message}`); }
  }
  if (first === 'all') {
    if (!x.toks[1]) return x.say(usage.join('\n'));
    let n = 0;
    try { for (const i of mp.activeItems()) { await mp.setExpiry(i.id, x.toks[1]); n++; } } catch (e) { return x.say(`⚠️ ${e.message}`); }
    return x.say(`✅ Expiry *${x.toks[1]}* set on ${n} listing${n === 1 ? '' : 's'}.`);
  }
  let item = mp.getItem(mp.cleanId(x.toks[0]));
  let spec = x.toks.slice(1).join(' ');
  if (!item && x.m.quoted) { item = mp.itemFromQuoted(x.m.quoted); spec = x.toks.join(' '); }
  if (!item) return x.say(usage.join('\n'));
  if (!spec) return x.say(`*${item.id}* — ${expiryTag(item)}\nChange: *${x.p}mpexpire ${item.id} 3d|never|default*`);
  try { await mp.setExpiry(item.id, spec); } catch (e) { return x.say(`⚠️ ${e.message}`); }
  await x.say(`✅ *${item.id}* — ${expiryTag(mp.getItem(item.id))}`);
});

const mprelist = cmd(['mprelist', 'mprenew'], 'Bring expired listings back', async (x) => {
  const first = (x.toks[0] || '').toLowerCase();
  let ids;
  if (first === 'all') ids = 'all';
  else {
    const { found, unknown } = pickItems(x);
    if (!found.length) {
      const exp = Object.values(mp.items()).filter((i) => i.status === 'expired');
      return x.say(unknown.length ? `⚠️ Not found: ${unknown.join(', ')}` : exp.length ? `⌛ ${exp.length} expired: ${exp.slice(0, 30).map((i) => i.id).join(', ')}\nRelist: *${x.p}mprelist ID* or *${x.p}mprelist all*` : 'No expired listings.');
    }
    ids = found.map((i) => i.id);
  }
  const back = await mp.relist(ids);
  if (!back.length) return x.say('Nothing to relist — those are not expired.');
  await x.say(`♻️ Relisted *${back.length}*: ${back.slice(0, 40).join(', ')}${back.length > 40 ? '…' : ''}\nTheir clock restarts at their next post (${mp.settings().expiryDays ? mp.settings().expiryDays + ' days by default' : 'no general expiry'}).`);
});

const mpspeed = cmd(['mpspeed'], 'Posting pace: safe / normal / fast', async (x) => {
  const t = (x.toks[0] || '').toLowerCase();
  const info = {
    safe: 'safe — 8–20s between groups, 30–90s between listings, a 1–3 min rest every 8–10 sends. Best against bans.',
    normal: 'normal — 5–12s between groups, 15–40s between listings, a short rest every 12–15 sends.',
    fast: 'fast — 2.5–5.5s between groups, no rests. Higher ban risk.',
  };
  if (!t) return x.say([`⚡ Speed: *${mp.settings().speed}*`, '', ...Object.values(info).map((l) => `• ${l}`), '', `Change: *${x.p}mpspeed safe|normal|fast*`].join('\n'));
  if (!(t in info)) return x.say(`Use *${x.p}mpspeed safe|normal|fast*`);
  await mp.setSpeed(t);
  await x.say(`⚡ Speed set to *${info[t]}*`);
});

const mpbackup = cmd(['mpbackup'], 'Send a backup file of listings, groups and settings', async (x) => {
  const data = Buffer.from(JSON.stringify(mp.buildBackup(), null, 1), 'utf8');
  const d = new Date().toISOString().slice(0, 10);
  const n = Object.keys(mp.items()).length;
  await x.sock.sendMessage(x.m.chat, { document: data, mimetype: 'application/json', fileName: `marketplace-backup-${d}.json`, caption: `🗄 ${n} listing${n === 1 ? '' : 's'} · ${mp.groupList().length} groups · settings\nRestore: reply to this file with *${x.p}mpimport*\n(Photos/videos are not inside the file — keep the media folder or the database if you need them.)` }, x.m._raw ? { quoted: x.m._raw } : undefined);
});

const mpimport = cmd(['mpimport', 'mprestorebackup'], 'Restore from a backup file (reply to it)', async (x) => {
  const buf = await mp.collectDocument(x.m);
  if (!buf) return x.say(`Reply to a backup file with *${x.p}mpimport*.`);
  let obj;
  try { obj = JSON.parse(buf.toString('utf8')); } catch { return x.say('⚠️ That file is not a valid backup.'); }
  const r = await mp.importBackup(obj);
  await x.say(`✅ Backup imported: *${r.items}* listing${r.items === 1 ? '' : 's'}, *${r.groups}* group${r.groups === 1 ? '' : 's'} added${r.skipped ? ` · ${r.skipped} already existed (kept)` : ''}.\nListings whose photos are gone will be skipped when posting.`);
});

const mpreport = cmd(['mpreport', 'mpalerts'], 'Choose where alerts and smart-post reports are sent', async (x) => {
  const t = (x.toks[0] || '').toLowerCase();
  const cur = mp.settings().reportTo;
  const where = async (j) => (j ? `${mp.nameOf(j, await mp.groupNames(x.getSock).catch(() => null)) || j}` : 'your own DM (message yourself)');
  if (!t) return x.say([`📬 Alerts & smart-post reports go to: *${await where(mp.settings().reportTo || null)}*`, '', `• *${x.p}mpreport here* — use this group (send it inside the group)`, `• *${x.p}mpreport JID* — use a group by JID`, `• *${x.p}mpreport off* — back to your own DM`, `• *${x.p}mpreport test* — send a test alert`].join('\n'));
  if (t === 'off' || t === 'dm') { await mp.setReportTo(null); return x.say('📬 Alerts now go to your own DM again.'); }
  if (t === 'test') { const ok = await mp.sendReport(x.sock, '🔔 Test alert from the marketplace.'); return x.say(ok ? `✅ Sent to ${await where(cur || null)}.` : '⚠️ Could not deliver the test alert.'); }
  let jid = null;
  if (t === 'here') { if (!x.m.isGroup) return x.say(`Send *${x.p}mpreport here* inside the group you want, or use *${x.p}mpreport JID*.`); jid = x.m.chat; }
  else if (mp.looksLikeTarget(x.toks[0])) { try { jid = await mp.resolveGroup(x.getSock, x.toks[0]); } catch (e) { return x.say(`⚠️ ${e.message}`); } }
  else return x.say(`Use *${x.p}mpreport here*, *${x.p}mpreport JID* or *${x.p}mpreport off*.`);
  await mp.setReportTo(jid);
  const ok = await mp.sendReport(x.sock, '🔔 This chat now receives marketplace alerts and smart-post reports.');
  await x.say(`📬 Alerts & smart-post reports → *${await where(jid)}*${ok ? '' : '\n⚠️ But I could not send there — is the bot still in that group?'}`);
});

const mpdelmedia = cmd(['mpdelmedia', 'mpremovemedia', 'mprmmedia'], 'Remove photos/videos from a listing', async (x) => {
  const mm = x.raw.match(/^#?([A-Za-z0-9]{5})(?:\s+([\s\S]*))?$/);
  let item = mm ? mp.getItem(mm[1]) : null;
  let rest = item ? (mm[2] || '') : x.raw;
  if (!item && x.m.quoted) item = mp.itemFromQuoted(x.m.quoted);
  if (!item) return x.say(`Usage: *${x.p}mpdelmedia ID 2 3* (numbers) or *${x.p}mpdelmedia ID all*\nOr reply to the product's ID message with *${x.p}mpdelmedia 2*.\nSee the numbers with *${x.p}mpdelmedia ID*.`);
  const media = item.media || [];
  const toks = rest.split(/[\s,]+/).filter(Boolean);
  if (!media.length) return x.say(`*${item.id}* has no media.`);
  if (!toks.length) return x.say([`🖼 *${item.id}* has ${media.length} file${media.length === 1 ? '' : 's'}:`, ...media.map((m, i) => `${i + 1}. ${m.kind}`), '', `Remove: *${x.p}mpdelmedia ${item.id} 2 3* · everything: *${x.p}mpdelmedia ${item.id} all*`].join('\n'));
  const all = toks.length === 1 && toks[0].toLowerCase() === 'all';
  const nums = all ? 'all' : toks.map((t) => Number(t)).filter((n) => Number.isInteger(n));
  if (!all && (!nums.length || nums.length !== toks.length)) return x.say(`Use numbers from 1 to ${media.length}, or *all*.`);
  const r = await mp.removeMedia(item.id, nums);
  if (!r.removed) return x.say(`Nothing removed — *${item.id}* has ${media.length} file${media.length === 1 ? '' : 's'} (numbers 1–${media.length}).`);
  await x.say(`🗑 Removed *${r.removed}* file${r.removed === 1 ? '' : 's'} from *${item.id}* · ${r.left} left${r.left ? '' : ' (it will post as text only)'}${r.ignored ? `\n⚠️ ${r.ignored} number(s) did not exist.` : ''}\nAdd more any time with *${x.p}mpadd*.`);
});

module.exports = [help, mpsell, mpadd, mprequest, mpedit, mpowner, mpdelete, mpremove, mprestore, mpview, mplist, mpgadd, mpgremove, mpgroup, mpjid, mppost, mpcancel, mpbroadcast, mpsmart, mpposted, mpexpire, mprelist, mpspeed, mpbackup, mpimport, mpreport, mpdelmedia, mparchive, mpunarchive];
