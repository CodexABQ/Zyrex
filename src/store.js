'use strict';
/** Small JSON files in database/ with atomic, debounced saves. One call per file: open('name.json', defaults). */
const fs = require('fs');
const path = require('path');
const config = require('./config');

const open = new Map();

function openStore(name, defaults) {
  const file = path.join(config.DB_DIR, name);
  if (open.has(file)) return open.get(file);
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { data = null; }
  if (!data || typeof data !== 'object') data = JSON.parse(JSON.stringify(defaults || {}));
  for (const [k, v] of Object.entries(defaults || {})) if (!(k in data)) data[k] = JSON.parse(JSON.stringify(v));
  let timer = null;
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    try {
      fs.mkdirSync(config.DB_DIR, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
      fs.renameSync(tmp, file);
    } catch (e) { console.log(`[store] could not save ${name}: ${e.message}`); }
  };
  const store = {
    file, data, flush,
    save(delay = 400) { if (!timer) { timer = setTimeout(flush, delay); if (timer.unref) timer.unref(); } },
  };
  open.set(file, store);
  return store;
}
// make sure nothing is lost when the bot restarts (.update / .restart call process.exit)
process.on('exit', () => { for (const s of open.values()) { try { s.flush(); } catch { /* ignore */ } } });

module.exports = { open: openStore };
