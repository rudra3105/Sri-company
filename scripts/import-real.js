#!/usr/bin/env node
'use strict';
/* usage: node scripts/import-real.js [folder with items.csv, customers.csv, price_list.csv] [database file]
   Loads Sri Company's real items, customers and price lists into the database (default data/wms.db). */
const path = require('node:path');
const { open } = require('../lib/db');
const R = require('../lib/realdata');
const dir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'import-data'));
const file = path.resolve(process.argv[3] || path.join(__dirname, '..', 'data', 'wms.db'));
if (!R.available(dir)) { console.error('Folder must contain items.csv, customers.csv and price_list.csv:', dir); process.exit(1); }
const db = open(file);
const t = Date.now(); const r = R.load(db, dir);
console.log(JSON.stringify(r, null, 1), `\nDone in ${Date.now() - t} ms into ${file}`);
