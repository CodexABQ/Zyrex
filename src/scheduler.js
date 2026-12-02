'use strict';
/**
 * The clock behind reminders, scheduled messages, scheduled commands and the daily features.
 * Jobs live in database/scheduler.json, so everything survives restarts and updates.
 *
 *   job  { id, kind, chat, text, byJid, next, rule|null, tz, runs, fails, paused, system }
 *   kind 'remind' | 'message' | 'task'   (made by the user)     'motivate' | 'briefing' | 'birthday'  (daily features)
 *
 * A one-time job is removed after it is delivered (retried for a few minutes if sending fails).
 * A repeating job moves to its next slot BEFORE it runs, so a crash can never make it fire in a loop,
 * and slots missed while the bot was off are skipped rather than sent in a burst.
 */
const config = require('./config');
const store = require('./store');
const T = require('./timeparse');

const st = store.open('scheduler.json', { jobs: [], cfg: {} });
const log = (...a) => console.log('[scheduler]', ...a);

const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TICK_MS = 10000;
const executors = {};
let getSock = () => null;
let timer = null;
let running = false;

const tz = () => (T.validTz(config.TIMEZONE) ? config.TIMEZONE : 'UTC');
const ready = (sock) => !!sock && !!sock.user && !(sock.ws && sock.ws.isOpen === false);

function newId() {
  for (;;) {
    let id = '';
    for (let i = 0; i < 4; i++) id += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
    if (!st.data.jobs.some((j) => j.id === id)) return id;
  }
}

/** kinds: what the executor does.  maxLateMs: how late a repeating job may still run after downtime. */
function register(kind, run, { maxLateMs = 3600000 } = {}) { executors[kind] = { run, maxLateMs }; }

function add({ id, kind, chat = null, text = '', byJid = null, first, rule = null, system = false }) {
  const job = { id: id || newId(), kind, chat, text, byJid, next: first, rule, tz: tz(), created: Date.now(), runs: 0, fails: 0, paused: false, system };
  st.data.jobs.push(job);
  st.save();
  return job;
}
const get = (id) => st.data.jobs.find((j) => j.id === String(id || '').toUpperCase()) || null;
function remove(id) { const i = st.data.jobs.findIndex((j) => j.id === String(id || '').toUpperCase()); if (i < 0) return false; st.data.jobs.splice(i, 1); st.save(); return true; }
const list = (kinds) => st.data.jobs.filter((j) => !kinds || kinds.includes(j.kind)).sort((a, b) => a.next - b.next);
const save = () => st.save();

async function runJob(job, now) {
  const exec = executors[job.kind];
  if (!exec) return;
  const sock = getSock();
  if (!ready(sock)) return;                                         // offline: it stays due and goes out when the bot is back
  const zone = job.tz || tz();
  const scheduledFor = job.next;
  const late = now - scheduledFor;
  const stale = job.rule && late > exec.maxLateMs;
  if (job.rule) job.next = T.advance(job.rule, scheduledFor, now, zone);   // move on first
  job.runs++;
  if (stale) { log(`skipped ${job.kind} ${job.id}: ${T.fmtRel(late)} late`); save(); return; }
  try {
    await exec.run(job, { sock, now, late, scheduledFor, tz: zone });
    if (!job.rule) remove(job.id);
  } catch (e) {
    job.fails = (job.fails || 0) + 1;
    log(`${job.kind} ${job.id} failed (${job.fails}):`, e.message);
    if (!job.rule) { if (job.fails >= 5) { remove(job.id); log(`dropped ${job.id} after 5 failures`); } else job.next = now + 60000; }
  }
  save();
}

/** Runs everything that is due. Exported so tests can drive the clock. */
async function tick(now = Date.now()) {
  if (running) return;
  running = true;
  try {
    const due = st.data.jobs.filter((j) => !j.paused && j.next <= now).sort((a, b) => a.next - b.next);
    for (const job of due) { if (st.data.jobs.includes(job)) await runJob(job, now); }
  } finally { running = false; }
}

function start(bot) {
  if (bot) getSock = () => bot.sock;
  if (timer) return;
  timer = setInterval(() => tick().catch((e) => log('tick error:', e.message)), TICK_MS);
  if (timer.unref) timer.unref();
  const first = setTimeout(() => tick().catch(() => {}), 3000);       // deliver what came due while the bot was offline
  if (first.unref) first.unref();
}
function stop() { if (timer) clearInterval(timer); timer = null; }
function configure({ sock } = {}) { if (sock) getSock = typeof sock === 'function' ? sock : () => sock; }

module.exports = { add, get, remove, list, save, register, tick, start, stop, configure, state: () => st.data, tz, ready, executors, TICK_MS };
