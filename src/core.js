'use strict';
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const config = require('./config');
const identity = require('./identity');
const message = require('./message');
const { registry, load } = require('./loader');
const access = require('./access');
const stats = require('./stats');
const groups = require('./groups');
const custom = require('./custom');

const log = (...a) => console.log('[bot]', ...a);
const events = new EventEmitter();
const bot = { sock: null, config, events, registry, startedAt: Date.now(), baileys: null };

const seen = new Map();           // incoming ids, so a re-delivered message is handled once
const mine = new Set();           // ids of messages we sent ourselves (never treat them as commands)
const sentCache = new Map();      // recent outgoing messages, for WhatsApp's retry requests
const remember = (map, id, val) => { map.set(id, val); if (map.size > 1500) map.delete(map.keys().next().value); };

async function baileys() {
  if (!bot.baileys) bot.baileys = await import('@whiskeysockets/baileys');
  return bot.baileys;
}

// ───────────────────────────── command dispatch ─────────────────────────────
async function handle(sock, raw) {
  const key = raw.key;
  if (!key || !key.remoteJid || key.remoteJid === 'status@broadcast' || /@newsletter$/.test(key.remoteJid)) return;
  if (!raw.message) return;
  if (key.id && mine.has(key.id)) return;
  if (key.id) { if (seen.has(key.id)) return; remember(seen, key.id, 1); }
  identity.learnFromKey(key);

  const m = message.build(sock, raw);
  if (m.mtype === 'protocolMessage' || m.mtype === 'reactionMessage') return;

  m.owner = await identity.isOwner(sock, key, m.sender);
  m.sudo = m.owner || config.OWNER.includes(identity.numberOf(m.sender)) || access.isSudo(m.sender);
  stats.message(m);
  // commands run by the scheduler (raw._scheduled) answer without quoting the fake message they were started from
  m.reply = (text, opts) => sock.sendMessage(m.chat, typeof text === 'string' ? { text } : text, raw._scheduled ? { ui: true, ...(opts || {}) } : { quoted: raw, ...(opts || {}) });
  m.say = (text) => sock.sendMessage(m.chat, { text: String(text) }, { ui: true });

  for (const h of registry.hooks) { try { await h(sock, m); } catch (e) { log('hook error:', e.message); } }

  if (access.isBanned(m.sender) && !m.sudo) return;                      // banned users are ignored completely

  const prefix = config.PREFIX;
  // a sticker that was bound with .setcmd runs its command
  if (m.mtype === 'stickerMessage') {
    const bound = require('./stickercmds').get(require('./media').shaOf(m.content.stickerMessage));
    if (bound) m.text = `${prefix}${bound}`;
  }
  const body = String(m.text || '');
  if (!body.startsWith(prefix)) return;
  const afterPrefix = body.slice(prefix.length);
  let name = (afterPrefix.match(/^\s*(\S+)/) || [])[1];
  if (!name) return;
  let rest = afterPrefix.replace(/^\s*\S+[ \t]*/, '');
  let def = registry.commands.get(name.toLowerCase());
  if (!def) {                                                            // maybe an alias made with .alias
    const al = custom.aliasFor(name);
    if (al) { name = al.command; rest = `${al.args ? `${al.args} ` : ''}${rest}`; def = registry.commands.get(name); }
  }
  if (!def) return;

  if (config.MODE === 'private' && !m.sudo) return;                       // private mode: owner/sudo only
  if (m.isGroup && !m.sudo && access.permissionOf(def) === 'admin') await groups.prime(sock, m);
  if (!access.check(def, m).ok) return;                                   // permission, overrides and disabled commands (silent)
  if (m.isGroup && def.group === false) return void (await m.reply('This command only works in a private chat.').catch(() => {}));
  if (!m.isGroup && def.private === false) return void (await m.reply('This command only works in groups.').catch(() => {}));

  // commands see the text as "<prefix><name> <rest>" with the admin's line breaks intact
  m.text = `${prefix}${name} ${rest}`.trimEnd();
  const args = rest.split(/\s+/).filter(Boolean);
  log(`${m.isGroup ? 'group' : 'dm'} · ${name} · from ${identity.numberOf(m.sender) || m.sender}`);
  const t0 = Date.now();
  let failure = null;
  try { await def.run(sock, m, args); }
  catch (e) { failure = e; log(`${name} failed:`, e.stack || e.message); try { await m.reply(`⚠️ ${e.message || 'Something went wrong'}`); } catch { /* ignore */ } }
  stats.command(def.name, Date.now() - t0, !failure, failure && failure.message);
}

// ───────────────────────────── connection ─────────────────────────────
let backoff = 0;
let starting = false;
let pairAsked = false;

async function start() {
  if (starting) return;
  starting = true;
  try {
    const B = await baileys();
    const makeWASocket = B.default || B.makeWASocket;
    const { useMultiFileAuthState, makeCacheableSignalKeyStore, Browsers, DisconnectReason } = B;
    const pino = require('pino');
    const logger = pino({ level: process.env.LOG_LEVEL || 'silent' });

    fs.mkdirSync(config.SESSION_DIR, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(config.SESSION_DIR);
    const wa = await require('./waversion').resolve();
    const version = wa.version;
    log(`WhatsApp version ${version.join('.')} (from ${wa.from})`);
    if (wa.tried && wa.tried.length) log(`could not read the live version: ${wa.tried.join(' | ')}`);

    const sock = makeWASocket({
      version,
      logger,
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
      browser: Browsers.ubuntu('Chrome'),
      printQRInTerminal: false,
      markOnlineOnConnect: config.ALWAYS_ONLINE,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      shouldSyncHistoryMessage: () => false,
      getMessage: async (key) => sentCache.get(key.id),
    });
    bot.sock = sock;

    // remember what we send (for retries) and never react to our own sends
    const send = sock.sendMessage.bind(sock);
    sock.sendMessage = async (jid, content, opts) => {
      if (opts && (opts.ui || opts.quoted) && content && !content.forward) content = require('./ui').apply(content);
      const res = await send(jid, content, opts);
      if (res?.key?.id) { mine.add(res.key.id); if (mine.size > 3000) mine.delete(mine.values().next().value); if (res.message) remember(sentCache, res.key.id, res.message); }
      return res;
    };

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (u) => {
      const { connection, lastDisconnect, qr } = u;
      if (qr && !config.PAIR_NUMBER) { try { require('qrcode-terminal').generate(qr, { small: true }); log('Scan this QR in WhatsApp → Linked devices (or set PAIR_NUMBER to use a pairing code).'); } catch { log('QR:', qr); } }
      if ((qr || connection === 'connecting') && !sock.authState.creds.registered && config.PAIR_NUMBER && !pairAsked) {
        pairAsked = true;
        setTimeout(async () => {
          try {
            const code = await sock.requestPairingCode(config.PAIR_NUMBER);
            const pretty = String(code).match(/.{1,4}/g)?.join('-') || code;
            console.log('\n==============================================');
            console.log(` PAIRING CODE for +${config.PAIR_NUMBER}:   ${pretty}`);
            console.log(' WhatsApp → Settings → Linked devices → Link with phone number');
            console.log('==============================================\n');
          } catch (e) { pairAsked = false; log('Could not get a pairing code:', e.message); }
        }, 2500);
      }
      if (connection === 'open') {
        backoff = 0; pairAsked = false;
        log(`connected as ${identity.digits(sock.user?.id)}${sock.user?.lid ? ` (lid ${identity.digits(sock.user.lid)})` : ''} · prefix "${config.PREFIX}" · mode ${config.MODE}`);
        for (const f of registry.onOpen) { try { await f(sock, bot); } catch (e) { log('onOpen error:', e.message); } }
        events.emit('open', sock);
        const me = `${identity.digits(sock.user?.id)}@s.whatsapp.net`;
        if (!bot.announced) { bot.announced = true; try { await sock.sendMessage(me, { text: `${config.BOT_NAME} is online.\nPrefix: ${config.PREFIX}  |  Mode: ${config.MODE}\nSend ${config.PREFIX}menu` }, { ui: true }); } catch { /* ignore */ } }
      }
      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        log(`connection closed (${code || 'unknown'}) ${lastDisconnect?.error?.message || ''}`);
        if (code === 405 || code === 403) log(`WhatsApp refused the connection. It used version ${version.join('.')} (${wa.from}). If this repeats, put WA_VERSION=<newer> in config.env, or the server IP may be blocked by WhatsApp.`);
        if (!sock.authState.creds.registered) pairAsked = false;       // not linked yet: the next attempt prints a fresh code
        starting = false;
        if (code === DisconnectReason.loggedOut) {
          log('This session was logged out from the phone. Clearing it — restart the bot and link again.');
          try { fs.rmSync(config.SESSION_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
          process.exit(1);
        }
        const wait = code === DisconnectReason.restartRequired ? 500 : Math.min(60000, 2000 * 2 ** Math.min(backoff++, 5));
        setTimeout(() => start().catch((e) => log('restart failed:', e.message)), wait);
      }
    });

    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const raw of messages) handle(sock, raw).catch((e) => log('handler error:', e.stack || e.message));
    });
  } finally { starting = false; }
}

function boot(pluginDir) {
  process.on('unhandledRejection', (e) => log('unhandled rejection:', e && (e.stack || e.message || e)));
  process.on('uncaughtException', (e) => log('uncaught exception:', e && (e.stack || e.message || e)));
  load(pluginDir);
  return start();
}

module.exports = { bot, boot, start, handle, events, registry, baileys, reload: (dir) => load(dir) };
