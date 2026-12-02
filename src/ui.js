'use strict';
/**
 * The bot's own messages (replies, alerts) use plain ASCII tags instead of emojis.
 * Posted listings are never touched: only messages sent as a reply (quoted) or marked { ui: true }.
 */
const TAGS = [
  [/[✅✔✓]️?/gu, '[+]'],            // check marks
  [/[❌✘✖]️?/gu, '[x]'],            // crosses
  [/⚠️?/gu, '[!]'],                          // warning
  [/ℹ️?/gu, '[i]'],                          // info
  [/\u{1F6D1}/gu, '[stop]'],
  [/[⏸⏳⌛]️?/gu, '[..]'],           // pause / waiting / expired
];
// Real emojis are dropped (with the space after them). Decorative symbols such as ♛ ♡ ☆ ✧ ❥ ➳ ꧁ ༺ stay.
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2B50}\u{2B55}\u{2B1B}\u{2B1C}\u{23E9}-\u{23FA}\u{231A}\u{231B}\u{2614}\u{2615}\u{26A1}\u{267B}\u{2728}\u{2753}-\u{2757}\u{2795}-\u{2797}\u{2611}\u{2744}\u{2763}\u{2764}\u{200D}\u{FE0F}\u{20E3}]+[ \t]?/gu;

function clean(text) {
  let t = String(text);
  for (const [re, tag] of TAGS) t = t.replace(re, tag);
  t = t.replace(EMOJI, '');
  t = t.replace(/^([ \t]*)[•\u25AA\u25CF] /gm, '$1➳ ');     // list bullets use the bot's bullet
  return t.replace(/[ \t]+$/gm, '');
}
function apply(content) {
  if (!content || typeof content !== 'object') return content;
  const out = { ...content };
  const onlyText = out.text !== undefined && !out.image && !out.video && !out.document && !out.audio && !out.sticker;
  if (onlyText && typeof out.text === 'string') out.text = clean(out.text);
  if (typeof out.caption === 'string' && (out.document)) out.caption = clean(out.caption);
  return out;
}
module.exports = { clean, apply };
