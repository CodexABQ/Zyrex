'use strict';
/** Reading documents (PDF, Word, text files) and summarising text. Everything runs locally; AI is only an optional extra. */
const path = require('path');

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_CHARS = 400000;
const TEXT_EXT = new Set(['txt', 'md', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'log', 'ini', 'yml', 'yaml', 'js', 'ts', 'py', 'java', 'c', 'cpp', 'h', 'css', 'sql', 'php', 'sh', 'rtf', 'srt', 'env']);

function kindOf(buf, { mimetype = '', fileName = '' } = {}) {
  const ext = path.extname(String(fileName)).slice(1).toLowerCase();
  const head = buf.subarray(0, 5).toString('latin1');
  if (head.startsWith('%PDF') || mimetype === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (ext === 'docx' || /wordprocessingml/.test(mimetype)) return 'docx';
  if (head.startsWith('PK') && /\.(xlsx|pptx)$/i.test(fileName)) return 'office';
  if (ext === 'doc' || mimetype === 'application/msword') return 'doc';
  if (/^(application\/vnd\.ms-excel|application\/vnd\.openxmlformats-officedocument\.(spreadsheet|presentation))/.test(mimetype) || ['xls', 'xlsx', 'ppt', 'pptx'].includes(ext)) return 'office';
  if (mimetype.startsWith('text/') || mimetype === 'application/json' || mimetype === 'application/xml' || TEXT_EXT.has(ext)) return 'text';
  return 'unknown';
}
const clean = (t) => String(t).replace(/\r\n?/g, '\n').replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** -> { ok, kind, text, pages? } or { ok: false, error } */
async function extract(buf, meta = {}) {
  if (!buf || !buf.length) return { ok: false, error: 'The file is empty.' };
  if (buf.length > MAX_BYTES) return { ok: false, error: 'That file is bigger than 20 MB.' };
  const kind = kindOf(buf, meta);
  try {
    if (kind === 'pdf') {
      let PDFParse;
      try { ({ PDFParse } = require('pdf-parse')); } catch { return { ok: false, error: 'PDF reading is not available on this server (it needs Node 20.16 or newer).' }; }
      const parser = new PDFParse({ data: new Uint8Array(buf) });
      try {
        const r = await parser.getText();
        const text = clean(r.text || '');
        if (!text) return { ok: false, error: 'This PDF has no text I can read. It is probably a scan (pictures of pages), and reading text from pictures is not supported.' };
        return { ok: true, kind, text: text.slice(0, MAX_CHARS), pages: r.total };
      } finally { await parser.destroy().catch(() => {}); }
    }
    if (kind === 'docx') {
      const mammoth = require('mammoth');
      const r = await mammoth.extractRawText({ buffer: buf });
      const text = clean(r.value || '');
      if (!text) return { ok: false, error: 'That document has no text in it.' };
      return { ok: true, kind, text: text.slice(0, MAX_CHARS) };
    }
    if (kind === 'text') {
      let text = buf.toString('utf8').replace(/^\uFEFF/, '');
      if ((text.match(/\uFFFD/g) || []).length > text.length * 0.02) return { ok: false, error: 'That does not look like a text file.' };
      if (/\.html?$/i.test(meta.fileName || '') || /html/.test(meta.mimetype || '')) text = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
      text = clean(text);
      if (!text) return { ok: false, error: 'That file is empty.' };
      return { ok: true, kind, text: text.slice(0, MAX_CHARS) };
    }
    if (kind === 'doc') return { ok: false, error: 'Old .doc files are not supported. Save it as .docx or PDF and send that.' };
    if (kind === 'office') return { ok: false, error: 'Spreadsheets and slides are not supported yet. Export them as PDF and send that.' };
    return { ok: false, error: 'I can read PDF, Word (.docx) and text files (.txt, .md, .csv, .json, code...).' };
  } catch (e) {
    return { ok: false, error: /password|encrypt/i.test(e.message) ? 'That file is password protected.' : `I could not read that file (${String(e.message).slice(0, 80)}).` };
  }
}

// ───────────── analysis ─────────────
const STOP = new Set('a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its itself just me more most my no nor not now of off on once only or other our out over own same she should so some such than that the their theirs them then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yes may might shall must one two use used using like get got make made many much per via etc however therefore thus within without among across upon often really another every'.split(' '));
const words = (t) => (String(t).toLowerCase().match(/[a-z][a-z'-]{2,}/g) || []).filter((w) => !STOP.has(w));

function sentences(text) {
  return String(text).replace(/\n{2,}/g, '\n\n').split(/(?<=[.!?])\s+(?=[A-Z0-9"“(\[])|\n{2,}|\n(?=[-•*]\s|\d+[.)]\s)/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s.length >= 25 && s.length <= 450 && /[a-z]/i.test(s));
}
function freq(text) {
  const f = new Map();
  for (const w of words(text)) f.set(w, (f.get(w) || 0) + 1);
  return f;
}
/** Top sentences, kept in the order they appear. */
function summarizeLocal(text, n = 5) {
  const all = sentences(text);
  if (all.length <= n) return all;
  const f = freq(text);
  const max = Math.max(1, ...f.values());
  const scored = all.map((s, i) => {
    const ws = words(s);
    const score = ws.length ? ws.reduce((a, w) => a + (f.get(w) || 0) / max, 0) / Math.pow(ws.length, 0.6) : 0;
    return { s, i, score: score * (i < 2 ? 1.25 : 1) * (s.length < 50 ? 0.7 : 1) };
  }).sort((a, b) => b.score - a.score);
  const chosen = [];
  for (const c of scored) {
    if (chosen.length >= n) break;
    const cw = new Set(words(c.s));
    if (chosen.some((x) => { const xw = words(x.s); const common = xw.filter((w) => cw.has(w)).length; return common / Math.max(1, Math.min(xw.length, cw.size)) > 0.7; })) continue;   // skip near-duplicates
    chosen.push(c);
  }
  return chosen.sort((a, b) => a.i - b.i).map((c) => c.s);
}
function keywords(text, k = 10) { return [...freq(text).entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, k).map(([w, n]) => ({ word: w, count: n })); }
function stats(text) {
  const w = (String(text).match(/\S+/g) || []).length;
  return { words: w, chars: text.length, sentences: sentences(text).length, minutes: Math.max(1, Math.round(w / 200)) };
}
const SIZES = { short: 3, medium: 6, long: 10 };

module.exports = { extract, kindOf, summarizeLocal, keywords, stats, sentences, SIZES, MAX_BYTES };
