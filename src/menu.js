'use strict';
/** Builds .menu and .help from the metadata every command carries (name, aliases, description, category, permission, usage, examples, group/private). */
const config = require('./config');
const access = require('./access');
const { registry } = require('./loader');
const S = require('./style');

const CATEGORY_INFO = {
  general: 'Everyday basics',
  groups: 'Admin tools, welcome messages, group settings',
  security: 'Sudo users, bans and permissions',
  utilities: 'Calculator, conversions, time',
  automation: 'Reminders, schedules and daily messages',
  files: 'Documents, text extraction, summaries',
  fun: 'Games, trivia, interactive commands',
  search: 'Web search and quick answers',
  chat: 'Quotes, reactions and message tools',
  custom: 'Your own commands, aliases and triggers',
  statistics: 'Usage, uptime and diagnostics',
  sticker: 'Sticker tools',
  download: 'TikTok, Twitter/X and Instagram downloads',
  marketplace: 'Listings, posting and broadcasts',
  owner: 'Owner controls',
};
const ORDER = Object.keys(CATEGORY_INFO);

const fillPrefix = (t) => String(t || '').replace(/\{p\}/g, config.PREFIX);
const tag = (def) => { const p = access.permissionOf(def); return p === 'all' ? '' : ` [${p}]`; };
const where = (def) => (def.group !== false && def.private !== false ? 'groups and private chats' : def.group === false ? 'private chats only' : 'groups only');
const up = (s) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return `${d ? d + 'd ' : ''}${h}h ${m}m`; };

/** The commands this person is allowed to see, grouped by category in menu order. */
function visible(m) {
  const by = {};
  for (const d of registry.list) {
    if (d.hidden || !access.canUse(d, m)) continue;
    (by[d.category] ||= []).push(d);
  }
  for (const list of Object.values(by)) list.sort((a, b) => a.name.localeCompare(b.name));
  const rank = (c) => { const i = ORDER.indexOf(c); return i < 0 ? 99 : i; };
  const cats = Object.keys(by).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return { by, cats };
}

function overview(m) {
  const { by, cats } = visible(m);
  const total = cats.reduce((n, c) => n + by[c].length, 0);
  const p = config.PREFIX;
  const lines = [S.top(config.BOT_NAME), `   ${config.TAGLINE}`, S.sep,
    `  prefix  ${p}   ${S.bullet}   mode  ${config.MODE}`,
    `  up ${up(process.uptime())}   ${S.bullet}   ${total} commands`, S.sep, '', S.head('CATEGORIES')];
  for (const c of cats) lines.push(` ${S.bullet} ${c} (${by[c].length})  ${CATEGORY_INFO[c] || ''}`.trimEnd());
  lines.push('', S.line,
    `  ${p}menu <category>   its commands`,
    `  ${p}menu all          everything`,
    `  ${p}help <command>    usage and examples`);
  return lines.join('\n');
}

function category(name, m) {
  const { by } = visible(m);
  const list = by[name] || [];
  const p = config.PREFIX;
  const lines = [S.head(name.toUpperCase()), CATEGORY_INFO[name] || '', ''].filter((x, i) => i !== 1 || x);
  for (const d of list) {
    lines.push(` ${S.bullet} ${p}${d.name}${tag(d)}${d.group === false ? ' [dm]' : d.private === false ? ' [group]' : ''}`);
    if (d.description) lines.push(`    ${d.description}`);
  }
  lines.push('', S.line, `  ${p}help <command>  usage and examples`);
  return lines.join('\n');
}

function everything(m) {
  const { by, cats } = visible(m);
  const p = config.PREFIX;
  const out = [S.top(config.BOT_NAME), ''];
  for (const c of cats) {
    out.push(S.head(c.toUpperCase()));
    for (const d of by[c]) out.push(` ${S.bullet} ${p}${d.name}${tag(d)}  ${d.description}`.trimEnd());
    out.push('');
  }
  out.push(S.line, `  ${p}help <command>  usage and examples`);
  return out.join('\n');
}

/** The detail card for one command. */
function card(def) {
  const p = config.PREFIX;
  const lines = [S.head(`${p}${def.name}`)];
  if (def.description) lines.push(def.description);
  lines.push('',
    ` ${S.bullet} category   ${def.category}`,
    ` ${S.bullet} access     ${access.permissionOf(def)}${access.permissionOf(def) !== def.permission ? ` (default ${def.permission})` : ''}${access.isDisabled(def) ? '  [disabled]' : ''}`,
    ` ${S.bullet} works in   ${where(def)}`);
  if (def.aliases.length) lines.push(` ${S.bullet} aliases    ${def.aliases.map((a) => p + a).join('  ')}`);
  lines.push(` ${S.bullet} usage      ${fillPrefix(def.usage)}`);
  if (def.examples.length) { lines.push('', 'Examples'); for (const e of def.examples) lines.push(`   ${fillPrefix(e)}`); }
  return lines.join('\n');
}

// ---- searching ----
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function suggest(q, m) {
  q = q.toLowerCase();
  const out = [];
  for (const d of registry.list) {
    if (d.hidden || !access.canUse(d, m)) continue;
    const hit = d.commands.some((c) => c.includes(q) || (q.length > 2 && distance(c, q) <= 2)) || d.description.toLowerCase().includes(q);
    if (hit) out.push(d);
  }
  return out.slice(0, 6);
}
/** Finds a category by (partial) name. */
function findCategory(q, m) {
  q = q.toLowerCase();
  const { cats } = visible(m);
  return cats.find((c) => c === q) || cats.find((c) => c.startsWith(q)) || null;
}

module.exports = { overview, category, everything, card, suggest, findCategory, visible, CATEGORY_INFO, fillPrefix };
