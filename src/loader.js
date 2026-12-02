'use strict';
/**
 * Plugins are plain files in plugins/.  A plugin exports one command, an array of commands, or
 * { commands: [...], hooks: {...} }.   Command:
 *   { commands: ['ping','p'],            first is the name, the rest are aliases
 *     description, category, permission: 'all'|'sudo'|'owner',
 *     usage: '{p}ping', examples: ['{p}ping'],           {p} = the current prefix
 *     group: true, private: true,                         where it works
 *     run: async (sock, m, args) => {} }
 * Hook (runs for every message, never blocks commands):  { hook: async (sock, m) => {} }
 * One broken plugin never stops the others from loading.
 */
const fs = require('fs');
const path = require('path');

const registry = { commands: new Map(), list: [], hooks: [], onOpen: [], after: [] };

function register(def, file) {
  if (!def) return;
  if (typeof def.hook === 'function') { registry.hooks.push(def.hook); return; }
  if (typeof def.onOpen === 'function') { registry.onOpen.push(def.onOpen); return; }
  if (typeof def.afterLoad === 'function') { registry.after.push(def.afterLoad); return; }
  if (!Array.isArray(def.commands) || !def.commands.length || typeof def.run !== 'function') return;
  const d = { permission: 'all', group: true, private: true, category: 'general', ...def, file };
  d.commands = d.commands.map((c) => String(c).toLowerCase());
  d.name = d.commands[0];                                   // the main name; the rest are aliases
  d.aliases = d.commands.slice(1);
  d.category = String(d.category || 'general').toLowerCase();
  d.description = String(d.description || '');
  d.usage = d.usage || `{p}${d.name}`;                      // {p} becomes the current prefix when shown
  d.examples = Array.isArray(d.examples) ? d.examples : [];
  if (!['all', 'admin', 'sudo', 'owner'].includes(d.permission)) d.permission = 'owner';   // a typo must never open a command up
  registry.list.push(d);
  for (const n of d.commands) {
    const old = registry.commands.get(n);
    if (old && old.file !== file) console.log(`[plugins] "${n}" in ${file} replaces the one from ${old.file}`);
    registry.commands.set(n, d);
  }
}

/** A command by name or alias. */
const find = (name) => registry.commands.get(String(name || '').toLowerCase()) || null;

function load(dir) {
  registry.commands.clear(); registry.list.length = 0; registry.hooks.length = 0; registry.onOpen.length = 0; registry.after.length = 0;
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort() : [];
  let ok = 0;
  for (const f of files) {
    const file = path.join(dir, f);
    try {
      delete require.cache[require.resolve(file)];
      const mod = require(file);
      const items = Array.isArray(mod) ? mod : [mod];
      for (const it of items) {
        if (it && it.commands && it.hooks) { register({ ...it, commands: it.commands }, f); }
        else register(it, f);
      }
      ok++;
    } catch (e) { console.log(`[plugins] ${f} failed to load: ${e.message}`); }
  }
  for (const f of registry.after) { try { f(); } catch (e) { console.log(`[plugins] afterLoad failed: ${e.message}`); } }
  console.log(`[plugins] ${registry.list.length} commands from ${ok}/${files.length} files`);
  return registry;
}

/** Removes a command (used when a custom command is deleted). */
function unregister(name) {
  const d = registry.commands.get(String(name).toLowerCase());
  if (!d) return false;
  for (const n of d.commands) if (registry.commands.get(n) === d) registry.commands.delete(n);
  const i = registry.list.indexOf(d);
  if (i >= 0) registry.list.splice(i, 1);
  return true;
}

module.exports = { registry, load, find, register, unregister };
