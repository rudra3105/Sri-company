'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const demo = require('../lib/demo');
const { run_import } = require('../lib/importer');
const B = require('../lib/billing');
const { one } = require('../lib/db');

test('customer-type price lists: imported, used for billing and the website, items without a price stay off the website', async () => {
  const app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port, db = app.db, ctx = { db, now: Date.now(), user_id: null };
  try {
    demo.seedAdmin(db, { password: 'VercelTest@2026' }); demo.seedLayout(db, { items: false });
    const ok = (kind, rows) => { const r = run_import(ctx, kind, rows, false); assert.deepEqual(r.errors, [], kind); return r; };
    ok('items', [{ sku: 'PNK', name: 'GC PANKO BREAD CRUMBS 1KG', unit: 'pcs', category: 'FOOD/BAKERY', hsn: '19059090', gst_rate: '5', sale_price: '145' }, { sku: 'NOP', name: 'NO PRICE ITEM', unit: 'pcs', category: 'FOOD/MISC', hsn: '19059090', gst_rate: '5' }]);
    ok('customers', [{ name: 'Club A', phone: '9000000001', gstin: '36ABDFP6539M1ZO', cust_type: 'a19', city: 'Hyderabad' }, { name: 'Shop B', phone: '9000000002', state_code: '37' }]);
    assert.equal(ok('price_list', [{ cust_type: 'A19', sku: 'PNK', price: '180' }]).created, 1);
    ok('price_list', [{ cust_type: 'A19', sku: 'PNK', price: '175' }]);
    const a = one(db, `SELECT * FROM customers WHERE name='Club A'`), b = one(db, `SELECT * FROM customers WHERE name='Shop B'`), it = one(db, `SELECT * FROM items WHERE sku='PNK'`);
    assert.equal(a.cust_type, 'A19'); assert.equal(b.state_code, '37');
    assert.equal(B.priceFor(db, a.id, it).rate, 175); assert.match(B.priceFor(db, a.id, it).source, /price list A19/);
    assert.equal(B.priceFor(db, b.id, it).rate, 145);
    const wrong = run_import(ctx, 'price_list', [{ cust_type: 'A19', sku: 'ZZZ', price: '1' }], true); assert.equal(wrong.ok, false);
    demo.setSetting(db, 'web_auto_approve', '1');
    const r = await fetch(base + '/api/shop/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Club A', phone: '9000000009', address: 'Gachibowli Hyderabad 500032', password: 'Buyer@12345' }) }).then(x => x.json());
    const cat = await fetch(base + '/api/shop/catalog', { headers: { Authorization: 'Bearer ' + r.token } }).then(x => x.json());
    assert.deepEqual(cat.items.map(i => i.name), ['GC Panko Bread Crumbs 1KG']);
  } finally { app.server.closeAllConnections(); app.server.close(); }
});
