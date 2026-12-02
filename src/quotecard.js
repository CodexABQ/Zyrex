'use strict';
/** Draws a quote card (PNG) from a message. Uses sharp and the DejaVu font that ships in assets/fonts, so it looks the same on any host. */
const path = require('path');
const ui = require('./ui');
const config = require('./config');

const FONT = path.join(__dirname, '..', 'assets', 'fonts', 'DejaVuSans.ttf');
const BOLD = path.join(__dirname, '..', 'assets', 'fonts', 'DejaVuSans-Bold.ttf');
const THEMES = {
  dark: { bg: '#0f172a', fg: '#e2e8f0', accent: '#38bdf8', dim: '#64748b' },
  light: { bg: '#f8fafc', fg: '#0f172a', accent: '#0369a1', dim: '#94a3b8' },
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const LABELS = { imageMessage: '[photo]', videoMessage: '[video]', audioMessage: '[voice message]', stickerMessage: '[sticker]', documentMessage: '[document]', contactMessage: '[contact]', locationMessage: '[location]', pollCreationMessage: '[poll]' };
const placeholder = (mtype) => LABELS[mtype] || '[message]';

async function render({ name, text, theme = 'dark' }) {
  const sharp = require('sharp');
  const t = THEMES[theme] || THEMES.dark;
  const W = 820, PAD = 48, inner = W - PAD * 2;
  const body = ui.clean(String(text || '')).replace(/\s+\n/g, '\n').trim().slice(0, 600) || '...';
  const img = (markup, font, fontfile) => sharp({ text: { text: markup, font, fontfile, rgba: true, width: inner, wrap: 'word-char', spacing: 6 } }).png().toBuffer({ resolveWithObject: true });
  const [n, b, f] = await Promise.all([
    img(`<span foreground="${t.accent}">${esc(ui.clean(name).slice(0, 40) || 'someone')}</span>`, 'DejaVu Sans Bold 26', BOLD),
    img(`<span foreground="${t.fg}">${esc(body)}</span>`, 'DejaVu Sans 32', FONT),
    img(`<span foreground="${t.dim}">${esc(config.BOT_NAME)}</span>`, 'DejaVu Sans 20', FONT),
  ]);
  const gap1 = 26, gap2 = 30;
  const H = PAD + n.info.height + gap1 + b.info.height + gap2 + f.info.height + PAD;
  const bgSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" rx="44" fill="${t.bg}"/><rect x="${PAD - 22}" y="${PAD + 4}" width="6" height="${n.info.height + gap1 + b.info.height - 4}" rx="3" fill="${t.accent}"/></svg>`);
  const topBody = PAD + n.info.height + gap1;
  return sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([
      { input: bgSvg, top: 0, left: 0 },
      { input: n.data, top: PAD, left: PAD },
      { input: b.data, top: topBody, left: PAD },
      { input: f.data, top: topBody + b.info.height + gap2, left: W - PAD - f.info.width },
    ]).png().toBuffer();
}

// remember display names we have seen, so a card can say "Ada" instead of a number
const names = new Map();
const key = (jid) => String(jid || '').replace(/[:@].*$/, '');
function learn(m) {
  if (!m.pushName || !m.sender || m.key.fromMe) return;
  const k = key(m.sender);
  if (!names.has(k) && names.size >= 2000) names.delete(names.keys().next().value);
  names.set(k, m.pushName);
}
const nameOf = (jid, fallback) => names.get(key(jid)) || fallback;

module.exports = { render, learn, nameOf, placeholder, THEMES };
