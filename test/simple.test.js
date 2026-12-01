'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const { one, all } = require('../lib/db');

let app, base, admin, cust, sugar, jeera;
async function call(method, p, body, token) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
test.before(async () => {
  app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + app.server.address().port;
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  admin = (await ok('POST', '/api/login', { username: 'boss', password: 'correct-horse-1' })).token;
  cust = (await ok('POST', '/api/customers', { name: 'HOTEL SAI', phone: '9000000001' }, admin)).id;
  const mk = async (sku, name, price) => { const id = (await ok('POST', '/api/items', { sku, name, container_type: 'steel', unit: 'kg' }, admin)).id; await ok('PATCH', '/api/items/' + id, { sale_price: price }, admin); return id; };
  sugar = await mk('GSUG', 'SUGAR GRAIN', 54); jeera = await mk('GJEE', 'JEERA', 325);
});
test.after(() => { app.server.closeAllConnections(); app.server.close(); });

test('a typed order can be repeated and then changed until packing starts', async () => {
  assert.deepEqual((await ok('GET', `/api/customers/${cust}/last-order`, null, admin)).lines, []);
  const o = await ok('POST', '/api/orders', { customer_id: cust, note: 'Phone order', lines: [{ item_id: sugar, req_qty: 20 }, { item_id: jeera, req_qty: 5 }] }, admin);
  const last = await ok('GET', `/api/customers/${cust}/last-order`, null, admin);
  assert.deepEqual(last.lines.map(l => [l.sku, l.qty]), [['GSUG', 20], ['JEERA'.length ? 'GJEE' : '', 5]]);
  await ok('PATCH', '/api/orders/' + o.id, { lines: [{ item_id: sugar, qty: 30 }], delivery_date: '2099-01-01' }, admin);
  const ls = all(app.db, 'SELECT item_id,req_qty FROM so_lines WHERE so_id=?', o.id);
  assert.deepEqual(ls.map(l => [l.item_id, l.req_qty]), [[sugar, 30]]); assert.equal(one(app.db, 'SELECT delivery_date d FROM so WHERE id=?', o.id).d, '2099-01-01');
  assert.equal((await call('PATCH', '/api/orders/' + o.id, { lines: [] }, admin)).status, 400);
  assert.equal((await call('PATCH', '/api/orders/' + o.id, { lines: [{ item_id: sugar, qty: 1 }, { item_id: sugar, qty: 2 }] }, admin)).status, 400);
  app.db.prepare(`UPDATE so SET status='dispatched' WHERE id=?`).run(o.id);
  assert.equal((await call('PATCH', '/api/orders/' + o.id, { lines: [{ item_id: sugar, qty: 1 }] }, admin)).status, 409);
});

test('the today screen counts each step and lists only what needs a person', async () => {
  await ok('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: jeera, req_qty: 2 }] }, admin);
  const t = await ok('GET', '/api/today', null, admin);
  assert.ok(t.steps.orders.open >= 1 && t.steps.orders.today >= 1); assert.equal(t.steps.deliver.no_position, 1);
  assert.ok(t.attention.some(a => a.view === 'route' && a.count === 1));
  assert.equal(t.attention.some(a => a.view === 'set_prices'), false);
});

test('every order shows where it stands and one next step, from placed to paid', async () => {
  const o = await ok('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: jeera, req_qty: 3 }] }, admin);
  let d = await ok('GET', '/api/orders/' + o.id, null, admin);
  assert.equal(d.steps.length, 6); assert.ok(['placed', 'reserved'].includes(d.stage)); assert.ok(d.next);
  const list = await ok('GET', '/api/orders?stage=open', null, admin); assert.ok(list.find(x => x.id === o.id).value > 0);
  const b = await ok('POST', `/api/orders/${o.id}/bill`, null, admin);
  assert.ok(b.id); assert.equal(b.issued, false);
  d = await ok('GET', '/api/orders/' + o.id, null, admin); assert.equal(d.stage, 'invoice_draft'); assert.equal(d.next.act, 'invoice');
  assert.equal((await ok('POST', `/api/orders/${o.id}/bill`, null, admin)).existing, true);
  const c = await ok('GET', '/api/orders/counts', null, admin); assert.ok(c.all >= 3 && c.paid === 0);
  assert.equal((await ok('GET', '/api/orders?stage=paid', null, admin)).length, 0);
  assert.equal((await ok('GET', '/api/orders?q=' + encodeURIComponent('HOTEL'), null, admin)).length >= 3, true);
  const r2 = await call('POST', `/api/orders/${o.id}/dispatch-bill`, null, admin);
  assert.ok(r2.status === 409 || r2.status === 200);
});
