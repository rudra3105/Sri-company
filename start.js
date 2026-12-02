'use strict';
// One-command start for a real host (Render, Railway, Fly, a VPS, Docker).
// On the first start it creates the admin and loads the client data from import-data/. After that it only starts the server.
// Keep the database on a permanent disk: set WMS_DB=/data/wms.db and mount a disk at /data.
const path = require('node:path');
const fs = require('node:fs');
const pw = process.env.ADMIN_PASSWORD;
const file = process.env.WMS_DB || path.join(__dirname, 'data', 'wms.db');
process.env.WMS_DB = file;
const { createApp } = require('./server');
const demo = require('./lib/demo');
const { tx } = require('./lib/db');
const app = createApp();
const { db } = app;
const first = !db.prepare('SELECT 1 x FROM users LIMIT 1').get();
if (first) {
  if (!pw || pw.length < 12) { console.error('Set ADMIN_PASSWORD (12 or more characters) before the first start.'); process.exit(1); }
  tx(db, () => {
    demo.seedAdmin(db, { username: process.env.ADMIN_USER || 'admin', password: pw });
    demo.seedLayout(db, { items: false });
    if (process.env.WEB_AUTO_APPROVE !== '0') demo.setSetting(db, 'web_auto_approve', '1');
    for (const [k, v] of Object.entries(require('./lib/db').MODES.automatic)) demo.setSetting(db, k, v);
  });
  const dir = path.join(__dirname, 'import-data'), real = require('./lib/realdata');
  if (real.available(dir)) {
    real.load(db, dir); console.log('Client data loaded.');
    if (process.env.TEST_STOCK !== '0') { tx(db, () => demo.seedTestStock(db)); console.log('Test stock added (set TEST_STOCK=0 to skip).'); }
  } else tx(db, () => demo.seedCatalog(db));
  console.log('First start done. Sign in as ' + (process.env.ADMIN_USER || 'admin') + '.');
}
const port = Number(process.env.PORT) || 3000;
process.env.TRUST_PROXY = process.env.TRUST_PROXY || '1';
app.server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Sri WMS running on port ${port}, database ${file}`));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => app.server.close(() => process.exit(0)));
