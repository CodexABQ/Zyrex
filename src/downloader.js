'use strict';
/**
 * Public-video downloaders: TikTok, Twitter/X, Instagram.
 * Free services only, no keys. Each site has a chain of providers: if the first is down, the next is tried.
 * A provider returns { title, author, items: [{ type: 'video'|'image'|'audio', url }], audio? }.
 */
const MAX_BYTES = 90 * 1024 * 1024;          // refuse anything bigger (panel memory / WhatsApp limits)
const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0';

// ───────────────────────────── helpers ─────────────────────────────
async function http(url, { ms = 15000, headers = {}, method = 'GET', body, redirect = 'follow' } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { method, body, redirect, signal: ctl.signal, headers: { 'user-agent': UA, ...headers } });
    return r;
  } finally { clearTimeout(t); }
}
async function json(url, opts) {
  const r = await http(url, { ...opts, headers: { accept: 'application/json', ...(opts && opts.headers) } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
const clean = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const urlsIn = (text) => (String(text || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || []).map((u) => u.replace(/[.,;!?]+$/, ''));

/** Which site a link belongs to (or null). */
function detect(url) {
  let h;
  try { h = new URL(url).hostname.toLowerCase().replace(/^(www|m|mobile|vm|vt|web)\./, ''); } catch { return null; }
  if (/(^|\.)tiktok\.com$/.test(h)) return 'tiktok';
  if (/^(twitter|x|fxtwitter|vxtwitter|fixupx|mobile\.twitter)\.com$/.test(h)) return 'twitter';
  if (/(^|\.)instagram\.com$/.test(h) || h === 'instagr.am' || h === 'ig.me') return 'instagram';
  return null;
}
/** First supported link inside some text. */
function findLink(text) {
  for (const u of urlsIn(text)) { const site = detect(u); if (site) return { url: u, site }; }
  return null;
}

// ───────────────────────────── TikTok ─────────────────────────────
async function tiktokTikwm(url) {
  const j = await json(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`);
  if (!j || j.code !== 0 || !j.data) throw new Error(j && j.msg ? j.msg : 'no data');
  const d = j.data;
  const items = [];
  if (Array.isArray(d.images) && d.images.length) d.images.forEach((u) => items.push({ type: 'image', url: u }));
  else if (d.hdplay || d.play) items.push({ type: 'video', url: d.hdplay || d.play, fallback: d.play });
  if (!items.length) throw new Error('no media');
  return { title: clean(d.title), author: clean(d.author && (d.author.nickname || d.author.unique_id), 60), items, audio: d.music ? { type: 'audio', url: d.music } : null };
}
async function tiktokLovetik(url) {
  const r = await http('https://lovetik.com/api/ajax/search', { method: 'POST', body: new URLSearchParams({ query: url }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  if (!j || j.status !== 'ok') throw new Error('no data');
  const links = (j.links || []).filter((l) => l.a && /mp4|no watermark/i.test(`${l.t || ''} ${l.s || ''}`));
  const pick = links[0] || (j.links || []).find((l) => l.a);
  if (!pick) throw new Error('no media');
  return { title: clean(j.desc), author: clean(j.author), items: [{ type: 'video', url: pick.a }], audio: null };
}

// ───────────────────────────── Twitter / X ─────────────────────────────
const tweetRef = (url) => { const m = String(url).match(/(?:twitter|x|fxtwitter|vxtwitter|fixupx)\.com\/(?:i\/(?:web\/)?)?([A-Za-z0-9_]+)\/status(?:es)?\/(\d+)/i); return m ? { user: m[1], id: m[2] } : null; };
async function twitterVx(url) {
  const ref = tweetRef(url);
  if (!ref) throw new Error('not a tweet link');
  const j = await json(`https://api.vxtwitter.com/${ref.user}/status/${ref.id}`);
  const items = (j.media_extended || []).map((m) => ({ type: m.type === 'image' ? 'image' : 'video', url: m.url })).filter((m) => m.url);
  if (!items.length) throw new Error('no media in this tweet');
  return { title: clean(j.text), author: clean(j.user_name || j.user_screen_name, 60), items };
}
async function twitterFx(url) {
  const ref = tweetRef(url);
  if (!ref) throw new Error('not a tweet link');
  const j = await json(`https://api.fxtwitter.com/${ref.user}/status/${ref.id}`);
  const t = j && j.tweet;
  const all = (t && t.media && (t.media.all || [...(t.media.videos || []), ...(t.media.photos || [])])) || [];
  const items = all.map((m) => ({ type: m.type === 'photo' || m.type === 'image' ? 'image' : 'video', url: m.url })).filter((m) => m.url);
  if (!items.length) throw new Error('no media in this tweet');
  return { title: clean(t.text), author: clean(t.author && t.author.name, 60), items };
}

// ───────────────────────────── Instagram ─────────────────────────────
const igRef = (url) => { const m = String(url).match(/instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i); return m ? { kind: m[1].toLowerCase() === 'reels' ? 'reel' : m[1].toLowerCase(), code: m[2] } : null; };
const unescapeJson = (s) => { try { return JSON.parse(`"${s}"`); } catch { return s.replace(/\\u0026/g, '&').replace(/\\\//g, '/'); } };
/** Public embed page: carries the media address for public posts and reels (works without login while Instagram allows it). */
async function instagramEmbed(url) {
  const ref = igRef(url);
  if (!ref) throw new Error('not a post or reel link');
  const r = await http(`https://www.instagram.com/${ref.kind}/${ref.code}/embed/captioned/`, { headers: { accept: 'text/html' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const html = await r.text();
  const grab = (key) => [...html.matchAll(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`, 'g'))].map((m) => unescapeJson(m[1])).filter((u) => /^https?:/.test(u));
  const videos = [...new Set(grab('video_url'))];
  const images = [...new Set(grab('display_url'))];
  const items = videos.length ? videos.map((u) => ({ type: 'video', url: u })) : images.slice(0, 10).map((u) => ({ type: 'image', url: u }));
  if (!items.length) throw new Error('no media in the page');
  const cap = html.match(/class="Caption"[^>]*>([\s\S]*?)<\/div>/i);
  return { title: cap ? clean(cap[1].replace(/<[^>]+>/g, ' ')) : '', author: '', items };
}
/** Walk any JSON answer and collect media links (community downloader APIs all use different shapes). */
function mediaFromJson(node, out = []) {
  if (!node) return out;
  if (typeof node === 'string') {
    if (/^https?:\/\//.test(node)) {
      if (/\.mp4(\?|$)|video|\/o1\/v\//i.test(node) && !/\.(jpe?g|webp|png)(\?|$)/i.test(node)) out.push({ type: 'video', url: node });
      else if (/\.(jpe?g|webp|png)(\?|$)|cdninstagram|fbcdn/i.test(node)) out.push({ type: 'image', url: node });
    }
    return out;
  }
  if (Array.isArray(node)) { node.forEach((n) => mediaFromJson(n, out)); return out; }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) { if (/thumb|avatar|profile|cover|preview/i.test(k)) continue; mediaFromJson(v, out); }
  }
  return out;
}
function bestMedia(list) {
  const seen = new Set();
  const uniq = list.filter((m) => (seen.has(m.url) ? false : seen.add(m.url)));
  const vids = uniq.filter((m) => m.type === 'video');
  return vids.length ? vids : uniq.slice(0, 10);
}
const igApi = (base) => async (url) => {
  const j = await json(`${base}${encodeURIComponent(url)}`, { ms: 25000 });
  const items = bestMedia(mediaFromJson(j));
  if (!items.length) throw new Error('no media');
  return { title: '', author: '', items };
};

const PROVIDERS = {
  tiktok: [['tikwm', tiktokTikwm], ['lovetik', tiktokLovetik]],
  twitter: [['vxtwitter', twitterVx], ['fxtwitter', twitterFx]],
  instagram: [['instagram embed', instagramEmbed], ['siputzx', igApi('https://api.siputzx.my.id/api/d/igdl?url=')], ['vreden', igApi('https://api.vreden.my.id/api/igdl?url=')]],
};

/** Ask the chain of providers for a link. Returns { site, via, ...result } or throws one readable error. */
async function resolve(url, site = detect(url)) {
  if (!site) throw new Error('That link is not TikTok, Twitter/X or Instagram.');
  const why = [];
  for (const [name, fn] of PROVIDERS[site]) {
    try {
      const r = await fn(url);
      if (r && r.items && r.items.length) return { site, via: name, ...r };
    } catch (e) { why.push(`${name}: ${clean(e && e.message, 60)}`); }
  }
  const err = new Error(`Could not get that ${site} media (${why.join('; ') || 'no answer'}).`);
  err.reasons = why;
  throw err;
}

/** Download a media address into memory, refusing anything over the size cap. */
async function fetchBuffer(url, { max = MAX_BYTES, ms = 90000, referer } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': UA, ...(referer ? { referer } : {}) } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const len = Number(r.headers.get('content-length') || 0);
    if (len && len > max) { const e = new Error('too big'); e.tooBig = len; throw e; }
    const chunks = []; let n = 0;
    for await (const c of r.body) { n += c.length; if (n > max) { const e = new Error('too big'); e.tooBig = n; throw e; } chunks.push(c); }
    return { buffer: Buffer.concat(chunks), mime: (r.headers.get('content-type') || '').split(';')[0] };
  } finally { clearTimeout(t); }
}

module.exports = { detect, findLink, urlsIn, resolve, fetchBuffer, tweetRef, igRef, mediaFromJson, bestMedia, PROVIDERS, MAX_BYTES };
