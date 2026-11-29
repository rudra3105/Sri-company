'use strict';
// Creates the first admin and, with --demo, a 4-godown layout, a few items, readers and sample customers.
// Add --catalog to also load a sample catalogue with rates and stock, for trying the website and billing.
const path = require('node:path');
const { open, tx } = require('./lib/db');
const demo = require('./lib/demo');

const wantDemo = process.argv.includes('--demo'), wantCatalog = process.argv.includes('--catalog');
const file = process.env.WMS_DB || path.join(__dirname, 'data', 'wms.db');
require('node:fs').mkdirSync(path.dirname(file), { recursive: true });
const db = open(file);
let keys = null;
tx(db, () => {
  const a = demo.seedAdmin(db, { username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_PASSWORD });
  if (a) {
    console.log(`Admin created. Username: ${a.username}  Password: ${a.password}`);
    if (a.generated) console.log('This password is shown only once. Change it after signing in.');
  } else console.log('Users already exist; admin not changed.');
  if (wantDemo || wantCatalog) {
    keys = demo.seedLayout(db, { items: !wantCatalog });
    if (!keys) console.log('Demo data already present; skipped.');
  }
  if (wantCatalog) console.log(demo.seedCatalog(db) ? 'Sample catalogue loaded.' : 'Sample catalogue already present; skipped.');
});
if (keys && keys.length) { console.log('\nReader API keys (shown once; hardware readers send them in the X-Reader-Key header):'); console.log(keys.join('\n')); }
db.close();
