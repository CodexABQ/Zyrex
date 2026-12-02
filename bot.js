'use strict';
const path = require('path');
const core = require('./src/core');
core.boot(path.join(__dirname, 'plugins')).catch((e) => { console.error('Fatal:', e); process.exit(1); });
