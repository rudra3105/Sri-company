'use strict';
/* Loads Sri Company's own item, customer and price-list CSV files (made by scripts/convert_client_files.py) into a database. */
const fs = require('node:fs');
const path = require('node:path');
const { parseCsv } = require('./csv');
const { run_import } = require('./importer');

function available(dir) { return ['items.csv', 'customers.csv', 'price_list.csv'].every(f => fs.existsSync(path.join(dir, f))); }
function load(db, dir, now = Date.now()) {
  const out = {};
  for (const [kind, file] of [['items', 'items.csv'], ['customers', 'customers.csv'], ['price_list', 'price_list.csv'], ['customer_locations', 'locations.csv']]) {
    if (!fs.existsSync(path.join(dir, file))) continue;
    const rows = parseCsv(fs.readFileSync(path.join(dir, file), 'utf8'));
    const r = run_import({ db, now, user_id: null }, kind, rows, false);
    if (!r.ok) throw new Error(`${file}: ${r.errors.slice(0, 5).map(e => 'row ' + e.row + ' ' + e.message).join('; ')}`);
    out[kind] = { rows: rows.length, created: r.created, skipped: r.skipped };
  }
  return out;
}
module.exports = { available, load };
