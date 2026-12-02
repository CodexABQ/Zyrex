'use strict';
/** Documents: read PDF / Word / text files, summaries, keywords and file info. Engine: src/docs.js (all local, AI optional). */
const config = require('../src/config');
const S = require('../src/style');
const core = require('../src/core');
const media = require('../src/media');
const docs = require('../src/docs');
const llm = require('../src/llm');

const P = () => config.PREFIX;
const cmd = (def) => ({ category: 'files', permission: 'all', group: true, private: true, ...def });
const rawArgs = (m, args) => { const t = String(m.text || ''); return t.trim() ? t.replace(/^\s*\S+[ \t]*/, '').trim() : (args || []).join(' ').trim(); };
const n = (x) => Number(x).toLocaleString('en-US');
const kb = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

const busy = new Map();                        // one document job per person at a time
async function limited(m, fn) {
  const who = m.sender;
  if (busy.has(who)) return m.reply('One moment, I am still working on your last file.');
  busy.set(who, 1);
  try { return await fn(); } finally { busy.delete(who); }
}

/** Where the text comes from: a document (sent or replied to), a replied text message, or text typed after the command. */
async function source(sock, m, inline) {
  const found = media.findNode(m);
  if (found && found.kind === 'document') {
    if (Number(found.node.fileLength || 0) > docs.MAX_BYTES) return { error: 'That file is bigger than 20 MB.' };
    let buf;
    try { buf = await media.download(await core.baileys(), found); } catch { return { error: 'I could not download that file. Send it again.' }; }
    const r = await docs.extract(buf, { mimetype: found.node.mimetype, fileName: found.node.fileName });
    return r.ok ? { ...r, name: found.node.fileName || 'document', size: buf.length } : { error: r.error };
  }
  if (found && ['image', 'sticker', 'video', 'audio'].includes(found.kind)) return { error: 'That is a picture, video or audio file. I read documents (PDF, Word, text files); reading text from pictures is not supported.' };
  const text = inline || (m.quoted && (m.quoted.text || m.quoted.caption)) || '';
  if (text.trim().length) return { ok: true, kind: 'text', text: text.trim(), name: inline ? 'your text' : 'that message', size: Buffer.byteLength(text) };
  return { none: true };
}
const HOW = (c) => `Reply to a document (PDF, Word or text file) with ${P()}${c}, or send the file with ${P()}${c} as its caption.`;
const head = (src) => `${src.name}${src.pages ? `, ${src.pages} page${src.pages === 1 ? '' : 's'}` : ''}`;

module.exports = [
  cmd({
    commands: ['extract', 'readdoc', 'totext'], description: 'Read the text out of a PDF, Word or text file',
    usage: '{p}extract  (reply to a document)', examples: ['{p}extract'],
    run: async (sock, m) => limited(m, async () => {
      const src = await source(sock, m, '');
      if (src.none) return m.reply(HOW('extract'));
      if (src.error) return m.reply(src.error);
      const st = docs.stats(src.text);
      if (src.text.length <= 3500) return m.reply(`${S.head('TEXT')}  ${head(src)}\n\n${src.text}`);
      await m.reply(`${S.head('TEXT')}  ${head(src)}\n${n(st.words)} words. It is long, so I am sending it as a file.\n\n${src.text.slice(0, 500).trim()}...`);
      await sock.sendMessage(m.chat, { document: Buffer.from(src.text, 'utf8'), mimetype: 'text/plain', fileName: `${String(src.name).replace(/\.[^.]+$/, '') || 'extracted'}.txt` }, { quoted: m._raw });
    }),
  }),

  cmd({
    commands: ['summarize', 'summary', 'tldr'], description: 'Summarise a document or a long message',
    usage: '{p}summarize [short|medium|long]  (reply to a document or message, or add text after it)', examples: ['{p}summarize', '{p}summarize long', '{p}summarize short <paste text>'],
    run: async (sock, m, args) => limited(m, async () => {
      let mode = 'medium';
      let rest = rawArgs(m, args);
      const first = (rest.split(/\s+/)[0] || '').toLowerCase();
      if (docs.SIZES[first]) { mode = first; rest = rest.replace(/^\S+\s*/, ''); }
      const src = await source(sock, m, rest);
      if (src.none) return m.reply(`${HOW('summarize')}\nOr paste text: ${P()}summarize <text>\nSize: ${P()}summarize short | medium | long`);
      if (src.error) return m.reply(src.error);
      const st = docs.stats(src.text);
      if (st.words < 60) return m.reply('That is already short. There is not much to summarise.');
      let points = null, ai = false;
      if (llm.available()) {
        try {
          const out = await llm.chat([
            { role: 'system', content: 'You summarise documents accurately and plainly. Never invent facts that are not in the text.' },
            { role: 'user', content: `Summarise the text below in ${docs.SIZES[mode]} short bullet points, one per line, each starting with "- ". Use the same language as the text.\n\n${src.text.slice(0, 12000)}` },
          ], { maxTokens: 500 });
          const lines = out.split('\n').map((l) => l.replace(/^[\s*•-]+/, '').trim()).filter(Boolean);
          if (lines.length) { points = lines.slice(0, docs.SIZES[mode] + 2); ai = true; }
        } catch { /* fall back to the local summary */ }
      }
      if (!points) points = docs.summarizeLocal(src.text, docs.SIZES[mode]);
      if (!points.length) return m.reply('I could not find enough sentences to summarise.');
      await m.reply([`${S.head('SUMMARY')}  ${head(src)}`, `${n(st.words)} words, about ${st.minutes} min to read${ai ? '  (AI summary)' : ''}`, '', ...points.map((p) => `${S.bullet} ${p}`)].join('\n'));
    }),
  }),

  cmd({
    commands: ['keywords', 'topics'], description: 'The most used words in a document or message',
    usage: '{p}keywords  (reply to a document or message)', examples: ['{p}keywords'],
    run: async (sock, m, args) => limited(m, async () => {
      const src = await source(sock, m, rawArgs(m, args));
      if (src.none) return m.reply(HOW('keywords'));
      if (src.error) return m.reply(src.error);
      const k = docs.keywords(src.text, 10);
      if (!k.length) return m.reply('I could not find any keywords.');
      await m.reply([`${S.head('KEYWORDS')}  ${head(src)}`, ...k.map((x, i) => `${i + 1}. ${x.word}  (${x.count})`)].join('\n'));
    }),
  }),

  cmd({
    commands: ['docinfo', 'fileinfo'], description: 'Type, size, pages and word count of a document',
    usage: '{p}docinfo  (reply to a document)', examples: ['{p}docinfo'],
    run: async (sock, m) => limited(m, async () => {
      const found = media.findNode(m);
      if (!found || found.kind !== 'document') return m.reply(HOW('docinfo'));
      const src = await source(sock, m, '');
      const lines = [S.head('FILE'), ` ${S.bullet} name   ${found.node.fileName || 'unknown'}`, ` ${S.bullet} type   ${found.node.mimetype || 'unknown'}`, ` ${S.bullet} size   ${kb(Number(found.node.fileLength || src.size || 0))}`];
      if (src.error) lines.push(` ${S.bullet} text   ${src.error}`);
      else { const st = docs.stats(src.text); if (src.pages) lines.push(` ${S.bullet} pages  ${src.pages}`); lines.push(` ${S.bullet} words  ${n(st.words)}`, ` ${S.bullet} characters  ${n(st.chars)}`, ` ${S.bullet} reading time  about ${st.minutes} min`); }
      await m.reply(lines.join('\n'));
    }),
  }),

  cmd({
    commands: ['txt', 'savetxt'], description: 'Turn a message into a .txt file',
    usage: '{p}txt  (reply to a message, or add text after it)', examples: ['{p}txt', '{p}txt Shopping list: milk, eggs'],
    run: async (sock, m, args) => {
      const text = rawArgs(m, args) || (m.quoted && (m.quoted.text || m.quoted.caption)) || '';
      if (!text.trim()) return m.reply(`Reply to a message with ${P()}txt, or type: ${P()}txt <text>`);
      await sock.sendMessage(m.chat, { document: Buffer.from(text, 'utf8'), mimetype: 'text/plain', fileName: 'note.txt' }, { quoted: m._raw });
    },
  }),
];
