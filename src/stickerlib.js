'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

function ffmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try { return require('@ffmpeg-installer/ffmpeg').path; } catch { /* not installed */ }
  return 'ffmpeg';                        // whatever the server has
}

function exifFor(pack, author) {
  const json = Buffer.from(JSON.stringify({ 'sticker-pack-id': crypto.randomBytes(16).toString('hex'), 'sticker-pack-name': pack, 'sticker-pack-publisher': author, emojis: [''] }), 'utf8');
  const head = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
  const exif = Buffer.concat([head, json]);
  exif.writeUIntLE(json.length, 14, 4);
  return exif;
}

async function withExif(webp, pack, author) {
  const { Image } = require('node-webpmux');
  const img = new Image();
  await img.load(webp);
  img.exif = exifFor(pack, author);
  return img.save(null);
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBin(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    p.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'ffmpeg is not available on this server' : e.message)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${err.split('\n').slice(-3).join(' ').trim()}`))));
  });
}

async function fromVideo(buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-'));
  const inp = path.join(dir, 'in'), out = path.join(dir, 'out.webp');
  try {
    fs.writeFileSync(inp, buffer);
    const vf = 'scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';
    for (const quality of [60, 40, 25]) {                 // WhatsApp wants animated stickers under ~1 MB
      await runFfmpeg(['-y', '-i', inp, '-t', '6', '-vf', vf, '-loop', '0', '-an', '-vsync', '0', '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(quality), '-preset', 'default', out]);
      const b = fs.readFileSync(out);
      if (b.length <= 1000 * 1024 || quality === 25) return b;
    }
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

async function fromImage(buffer) {
  const sharp = require('sharp');
  return sharp(buffer, { animated: false }).resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 80 }).toBuffer();
}

/** kind: 'image' | 'video' | 'sticker' ; returns a WhatsApp-ready .webp with the pack name/author inside. */
async function make(buffer, kind, mimetype, { pack, author }) {
  let webp;
  if (kind === 'sticker') webp = buffer;
  else if (kind === 'video' || /gif/.test(mimetype || '')) webp = await fromVideo(buffer);
  else webp = await fromImage(buffer);
  return withExif(webp, pack, author);
}

async function toPng(webp) { return require('sharp')(webp).png().toBuffer(); }

module.exports = { make, toPng, exifFor };
