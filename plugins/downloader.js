'use strict';
/** Download public videos and photos from TikTok, Twitter/X and Instagram. */
const config = require('../src/config');
const S = require('../src/style');
const dl = require('../src/downloader');

const P = () => config.PREFIX;
const cmd = (def) => ({ category: 'download', permission: 'all', group: true, private: true, ...def });
const rawArgs = (m, args) => { const t = String(m.text || ''); return t.trim() ? t.replace(/^\s*\S+[ \t]*/, '').trim() : (args || []).join(' ').trim(); };
const mb = (n) => `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB`;
const cut = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trim()}…` : t; };

// a small pause per person, and at most two downloads at once (panel memory is limited)
const last = new Map();
let busy = 0;
function cooling(m, ms = 6000) {
  const k = m.sender, now = Date.now();
  if (now - (last.get(k) || 0) < ms) return true;
  last.set(k, now);
  if (last.size > 500) for (const [x, t] of last) if (now - t > 60000) last.delete(x);
  return false;
}

const SITE_NAME = { tiktok: 'TikTok', twitter: 'Twitter/X', instagram: 'Instagram' };

async function run(sock, m, args, want) {
  const text = rawArgs(m, args);
  const quotedText = m.quoted ? `${m.quoted.text || ''} ${m.quoted.caption || ''}` : '';
  const link = dl.findLink(text) || dl.findLink(quotedText);
  if (!link || (want && link.site !== want)) {
    const label = want ? SITE_NAME[want] : 'TikTok, Twitter/X or Instagram';
    return m.reply(`Send ${want === 'instagram' ? 'an' : 'a'} ${label} link: ${P()}${want || 'dl'} <link>\nYou can also reply to a message that has the link.`);
  }
  if (cooling(m)) return m.reply('One moment, then send it again.');
  if (busy >= 2) return m.reply('Two downloads are already running. Try again in a minute.');
  busy++;
  try {
    const audioOnly = /\b(audio|mp3|music|sound)\b/i.test(text) && link.site === 'tiktok';
    m.reply(`Getting your ${SITE_NAME[link.site]} ${audioOnly ? 'audio' : 'download'}…`).catch(() => {});
    let r;
    try { r = await dl.resolve(link.url, link.site); }
    catch (e) {
      const hint = link.site === 'instagram' ? '\nInstagram is the most fussy: private accounts and some posts cannot be fetched.' : '\nThe post may be private or removed.';
      return m.reply(`${e.message}${hint}`);
    }
    const quoted = m._raw ? { quoted: m._raw } : undefined;
    const caption = [r.author, cut(r.title, 160)].filter(Boolean).join('\n');
    const list = audioOnly ? (r.audio ? [r.audio] : []) : r.items;
    if (!list.length) return m.reply('This post has no audio I can get.');
    let sent = 0;
    const problems = [];
    for (let i = 0; i < Math.min(list.length, 10); i++) {
      const it = list[i];
      const cap = i === 0 ? caption : '';
      try {
        let got;
        try { got = await dl.fetchBuffer(it.url, { referer: link.url }); }
        catch (e) { if (it.fallback && !e.tooBig) got = await dl.fetchBuffer(it.fallback, { referer: link.url }); else throw e; }
        const isVideo = it.type === 'video' && (!got.mime || /video|octet|mp4/i.test(got.mime));
        if (it.type === 'audio') await sock.sendMessage(m.chat, { audio: got.buffer, mimetype: 'audio/mpeg' }, quoted);
        else if (isVideo) await sock.sendMessage(m.chat, { video: got.buffer, mimetype: 'video/mp4', caption: cap }, quoted);
        else await sock.sendMessage(m.chat, { image: got.buffer, caption: cap }, quoted);
        sent++;
      } catch (e) {
        if (e.tooBig) problems.push(`File ${i + 1} is ${mb(e.tooBig)} - too big for me to send. Direct link: ${it.url}`);
        else problems.push(`File ${i + 1} failed (${cut(e.message, 50)}).`);
      }
    }
    if (list.length > 10) problems.push(`Only the first 10 of ${list.length} files were sent.`);
    if (problems.length) await m.reply(problems.join('\n'));
    if (!sent && !problems.length) await m.reply('Nothing could be sent.');
  } finally { busy--; }
}

module.exports = [
  cmd({
    commands: ['tiktok', 'tt'], description: 'Download a TikTok video (no watermark)',
    usage: '{p}tiktok <link> [audio]', examples: ['{p}tiktok https://vm.tiktok.com/xxxx', '{p}tiktok <link> audio'],
    run: (sock, m, args) => run(sock, m, args, 'tiktok'),
  }),
  cmd({
    commands: ['twitter', 'tw', 'x', 'xdl'], description: 'Download a video or photos from a tweet',
    usage: '{p}twitter <link>', examples: ['{p}twitter https://x.com/user/status/123'],
    run: (sock, m, args) => run(sock, m, args, 'twitter'),
  }),
  cmd({
    commands: ['instagram', 'ig', 'insta'], description: 'Download an Instagram reel, video or photos',
    usage: '{p}instagram <link>', examples: ['{p}instagram https://www.instagram.com/reel/xxxx'],
    run: (sock, m, args) => run(sock, m, args, 'instagram'),
  }),
  cmd({
    commands: ['dl', 'download', 'getvideo'], description: 'Download from TikTok, Twitter/X or Instagram (finds the site itself)',
    usage: '{p}dl <link>', examples: ['{p}dl <any TikTok, X or Instagram link>', 'reply to a message with a link: {p}dl'],
    run: (sock, m, args) => run(sock, m, args, null),
  }),
];
