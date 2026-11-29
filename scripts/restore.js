'use strict';
/* Restore the database from a backup file.  Stop the server first.
   Usage: npm run restore -- data/backups/wms-2026-11-27.db */
const fs = require('node:fs');
const path = require('node:path');
const src = process.argv[2];
const dest = process.env.WMS_DB || path.join(__dirname, '..', 'data', 'wms.db');
if (!src || !fs.existsSync(src)) { console.error('Give the backup file to restore, for example:\n  npm run restore -- data/backups/wms-2026-11-27.db'); process.exit(1); }
if (fs.existsSync(dest)) { const keep = dest + '.before-restore-' + Date.now(); fs.copyFileSync(dest, keep); console.log('Current database kept as', keep); }
for (const ext of ['-wal', '-shm']) fs.rmSync(dest + ext, { force: true });
fs.copyFileSync(src, dest);
console.log('Restored', src, 'to', dest, '\nStart the server again with: npm start');
