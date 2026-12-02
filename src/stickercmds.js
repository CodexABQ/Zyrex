'use strict';
/** Stickers bound to commands (".setcmd"): sending the sticker runs the command. */
const fs = require('fs');
const path = require('path');
const config = require('./config');

const FILE = path.join(config.DB_DIR, 'stickercmds.json');
let map = {};
try { map = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { map = {}; }
const save = () => { fs.mkdirSync(config.DB_DIR, { recursive: true }); const t = `${FILE}.tmp`; fs.writeFileSync(t, JSON.stringify(map, null, 1)); fs.renameSync(t, FILE); };

module.exports = {
  get: (sha) => map[sha] || null,
  set: (sha, command) => { map[sha] = command; save(); },
  del: (sha) => { const had = sha in map; delete map[sha]; if (had) save(); return had; },
  delByCommand: (command) => { let n = 0; for (const k of Object.keys(map)) if (map[k].split(/\s+/)[0] === command) { delete map[k]; n++; } if (n) save(); return n; },
  all: () => ({ ...map }),
};
