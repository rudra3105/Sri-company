'use strict';
// Vercel entry point, for TESTING the whole system on Vercel.
// Vercel has no permanent disk, so this keeps the database in /tmp and loads sample data on a cold start.
// Anything entered can disappear when Vercel recycles the function, and separate function instances do not share data.
// For real use, run server.js on a VPS (see DEPLOY.md).
const path = require('node:path');
const fs = require('node:fs');

let app = null, lastCycle = 0, failure = null;

function boot() {
  process.env.WMS_TEST_SITE = '1';
  process.env.TRUST_PROXY = '1';
  const pw = process.env.ADMIN_PASSWORD;
  if (!pw || pw.length < 12) throw new Error('Set the ADMIN_PASSWORD environment variable in Vercel (12 or more characters), then redeploy.');
  const { createApp } = require('../server');
  const demo = require('../lib/demo');
  const { tx } = require('../lib/db');
  const dbFile = path.join(process.env.WMS_TMP || '/tmp', 'sri-wms', 'wms.db');
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  require('../lib/auth').useSignedSessions(pw);
  const a = createApp({ dbFile, sweepEveryMs: 0 });
  const dataDir = path.join(__dirname, '..', 'import-data'), real = require('../lib/realdata').available(dataDir);
  tx(a.db, () => {
    demo.seedAdmin(a.db, { username: process.env.ADMIN_USER || 'admin', password: pw });
    demo.seedLayout(a.db, { items: false });
    if (!real) demo.seedCatalog(a.db);
    if (process.env.WEB_AUTO_APPROVE !== '0') demo.setSetting(a.db, 'web_auto_approve', '1');
    for (const [k, v] of Object.entries(require('../lib/db').MODES.automatic)) demo.setSetting(a.db, k, v);
  });
  if (real) { require('../lib/realdata').load(a.db, dataDir); tx(a.db, () => demo.seedTestStock(a.db)); }
  return a;
}

module.exports = async (req, res) => {
  try {
    if (!app && !failure) app = boot();
  } catch (e) { failure = e; console.error('Start-up failed:', e); }
  if (failure) {
    res.statusCode = 503; res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('The test site could not start.\n\n' + failure.message + '\n\nNode ' + process.version + '\n' + String(failure.stack || '').split('\n').slice(1, 6).join('\n'));
  }
  try {
    // No timers on Vercel, so run the background jobs (autopilot, reminders) at most every 20 seconds when someone is using it.
    if (Date.now() - lastCycle > 20000 && String(req.url).startsWith('/api/')) {
      lastCycle = Date.now();
      try { app.tick(); await app.autopilot(); } catch (e) { console.error('Background cycle failed:', e.message); }
    }
    app.server.emit('request', req, res);
  } catch (e) {
    console.error('Request failed:', e);
    if (!res.headersSent) { res.statusCode = 500; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); }
    res.end('Request failed: ' + e.message);
  }
};
