'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const { one, all, run } = require('../lib/db');

let app, base, admin, cust, flour, sugar;
async function call(method, p, body, token) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };

test.before(async () => {
  app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port;
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  admin = (await ok('POST', '/api/login', { username: 'boss', password: 'correct-horse-1' })).token;
  cust = (await ok('POST', '/api/customers', { name: 'Hotel Sai' }, admin)).id;
  const mk = async (sku, name, price) => { const id = (await ok('POST', '/api/items', { sku, name, container_type: 'steel', unit: 'kg' }, admin)).id; if (price) await ok('PATCH', '/api/items/' + id, { sale_price: price }, admin); return id; };
  flour = await mk('FL', 'MAIDA FINE', 40); sugar = await mk('SG', 'BROWN SUGAR', 60); await mk('NP', 'NO PRICE ITEM', 0);
});
test.after(() => { app.server.closeAllConnections(); app.server.close(); });

test('sheet rows are matched by SKU, then by name, and duplicates are added together', async () => {
  const r = await ok('POST', '/api/orders/match', { customer_id: cust, rows: [
    { SKU: 'fl', Qty: '10' }, { 'Item Name': 'brown sugar', Quantity: '25' }, { sku: 'FL', qty: '5' }, { SKU: 'ZZ', Qty: '1' }, { SKU: 'SG', Qty: 'abc' }, { SKU: 'NP', Qty: '2' }, { SKU: '', Qty: '' }
  ] }, admin);
  const by = k => r.lines.find(l => l.item_id === k);
  assert.equal(by(flour).qty, 15); assert.equal(by(flour).rate, 40); assert.equal(by(flour).status, 'ok');
  assert.equal(r.lines.find(l => l.status === 'noitem').sku, 'ZZ');
  assert.ok(r.lines.some(l => l.status === 'badqty'));
  assert.equal(r.lines.find(l => l.sku === 'NP').status, 'noprice');
  assert.equal(r.matched, 3); assert.equal(r.problems, 2); assert.equal(r.no_price, 1);
  assert.equal(r.total, 15 * 40 + 25 * 60);
});

test('an empty sheet or a sheet without usable columns is refused', async () => {
  assert.equal((await call('POST', '/api/orders/match', { customer_id: cust, rows: [] }, admin)).status, 400);
  assert.equal((await call('POST', '/api/orders/match', { customer_id: cust, rows: [{ foo: 'x' }] }, admin)).status, 400);
});

test('an order made from a sheet keeps the exact quantity for the invoice', async () => {
  const o = await ok('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: flour, req_qty: 15 }, { item_id: sugar, req_qty: 25.5 }] }, admin);
  const ls = all(app.db, 'SELECT item_id,qty,req_qty FROM so_lines WHERE so_id=? ORDER BY id', o.id);
  assert.deepEqual(ls.map(l => l.req_qty), [15, 25.5]); assert.deepEqual(ls.map(l => l.qty), [15, 26]);
  assert.equal((await call('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: flour, req_qty: 0 }] }, admin)).status, 400);
  assert.equal((await call('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: flour, req_qty: 1 }, { item_id: flour, req_qty: 2 }] }, admin)).status, 400);
});
