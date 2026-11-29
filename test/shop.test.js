'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const { one, all, run } = require('../lib/db');

let app, base, admin;
async function call(method, p, body, token) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
let flour, sugar;

test.before(async () => {
  app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port;
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  admin = (await ok('POST', '/api/login', { username: 'boss', password: 'correct-horse-1' })).token;
  await ok('PUT', '/api/settings', { company_name: 'Sri Company', company_gstin: '36ADPPA3070J1ZK', company_address: 'Begum Bazar', company_pincode: '500012' }, admin);
  const mk = async (sku, name, cat, price, gst) => { const id = (await ok('POST', '/api/items', { sku, name, container_type: 'steel', unit: 'kg' }, admin)).id; await ok('PATCH', '/api/items/' + id, { category: cat, sale_price: price, gst_rate: gst, hsn: '11010000', unit_qty: 25 }, admin); return id; };
  flour = await mk('FL', 'MAIDA', 'FOOD/BAKERY', 40, 0); sugar = await mk('SG', 'BROWN SUGAR', 'FOOD/BAKERY', 60, 5);
});
test.after(() => { app.server.closeAllConnections(); app.server.close(); });

test('anyone can browse the catalogue, but prices are hidden until an approved sign-in', async () => {
  const c = await ok('GET', '/api/shop/catalog');
  assert.equal(c.total, 2); assert.equal(c.categories[0].name, 'Bakery'); assert.equal(c.items[0].price, undefined); assert.equal(c.items[0].cost_price, undefined);
  assert.equal(JSON.stringify(c).includes('cost'), false);
  assert.equal((await ok('GET', '/api/shop/catalog?q=sugar')).total, 1);
  assert.equal((await ok('GET', '/api/shop/info')).enabled, true);
});

let tok, cid;
test('sign-up waits for approval; the person cannot order or see prices until a manager approves', async () => {
  assert.equal((await call('POST', '/api/shop/register', { name: 'A', phone: '123' })).status, 400);
  const r = await ok('POST', '/api/shop/register', { name: 'Ravi Kumar', business: 'Ravi Bakery', phone: '98765 43210', address: 'Shop 4, Begum Bazar, Hyderabad', city: 'Hyderabad', pincode: '500012', password: 'password123' });
  tok = r.token; assert.equal(r.user.approved, false);
  assert.equal((await call('POST', '/api/shop/register', { name: 'Ravi', phone: '9876543210', password: 'password123' })).status, 409);
  assert.equal((await ok('GET', '/api/shop/catalog', null, tok)).items[0].price, undefined);
  const o = await call('POST', '/api/shop/orders', { lines: [{ item_id: flour, qty: 5 }], delivery_date: day(1), address: 'Shop 4, Begum Bazar' }, tok);
  assert.equal(o.status, 403);
  const list = await ok('GET', '/api/web-users', null, admin); assert.equal(list[0].status, 'pending');
  assert.equal((await ok('GET', '/api/billing/summary', null, admin)).web_pending, 1);
  assert.equal((await call('GET', '/api/web-users', null, tok)).status, 401);
  cid = (await ok('POST', `/api/web-users/${list[0].id}/approve`, {}, admin)).customer_id;
  assert.equal(one(app.db, 'SELECT name FROM customers WHERE id=?', cid).name, 'Ravi Bakery');
  assert.equal((await ok('GET', '/api/shop/me', null, tok)).approved, true);
});

test('an approved customer sees their prices and the wrong password or a blocked account cannot sign in', async () => {
  const items = (await ok('GET', '/api/shop/catalog', null, tok)).items;
  assert.equal(items.find(i => i.id === sugar).price, 60); assert.equal(items.find(i => i.id === sugar).gst, 5);
  assert.equal((await call('POST', '/api/shop/login', { phone: '9876543210', password: 'nope-nope-1' })).status, 401);
  assert.equal((await ok('POST', '/api/shop/login', { phone: '9876543210', password: 'password123' })).user.name, 'Ravi Kumar');
});

let orderId;
test('a website order is cash on delivery, lands in the staff order list, and turns into a COD invoice', async () => {
  assert.equal((await call('POST', '/api/shop/orders', { lines: [{ item_id: flour, qty: 50 }], delivery_date: day(0), address: 'Shop 4, Begum Bazar' }, tok)).status, 400, 'same-day delivery is outside the lead time');
  const o = await ok('POST', '/api/shop/orders', { lines: [{ item_id: flour, qty: 50 }, { item_id: sugar, qty: 30 }], delivery_date: day(1), slot: 'morning', address: 'Shop 4, Begum Bazar, Hyderabad', note: 'Call on arrival' }, tok);
  orderId = o.id; assert.match(o.number, /^SO-/); assert.equal(o.est_total, 50 * 40 + 30 * 60 * 1.05);
  const so = one(app.db, 'SELECT * FROM so WHERE id=?', orderId);
  assert.equal(so.source, 'web'); assert.equal(so.payment_method, 'cod'); assert.equal(so.customer_id, cid); assert.equal(so.delivery_slot, 'morning');
  assert.deepEqual(all(app.db, 'SELECT qty,req_qty FROM so_lines WHERE so_id=? ORDER BY id', orderId).map(l => [l.qty, l.req_qty]), [[2, 50], [2, 30]], 'kg become 25 kg containers, the exact kg is kept');
  const staff = await ok('GET', '/api/orders', null, admin); assert.equal(staff.find(x => x.id === orderId).source, 'web');
  assert.equal((await ok('GET', '/api/billing/summary', null, admin)).web_new, 1);
  const inv = await ok('POST', `/api/orders/${orderId}/invoice`, {}, admin);
  const d = await ok('GET', '/api/invoices/' + inv.id, null, admin);
  assert.equal(d.pay_mode, 'cod'); assert.deepEqual(d.lines.map(l => l.qty), [50, 30], 'the invoice uses the exact kilograms ordered');
  const r = await ok('POST', `/api/invoices/${inv.id}/issue`, {}, admin);
  const issued = await ok('GET', '/api/invoices/' + inv.id, null, admin); assert.equal(issued.due_date, issued.date, 'COD is due on delivery day');
  const mine = await ok('GET', '/api/shop/orders/' + orderId, null, tok); assert.equal(mine.invoice.number, r.number); assert.equal(mine.payment, 'Cash on delivery');
});

test('customers only see their own orders, can cancel before dispatch, and cannot cancel after', async () => {
  const other = (await ok('POST', '/api/shop/register', { name: 'Other Person', phone: '9123456789', address: 'Somewhere in Hyderabad', password: 'password123' })).token;
  const oid = one(app.db, 'SELECT id FROM web_users WHERE phone=?', '9123456789').id;
  await ok('POST', `/api/web-users/${oid}/approve`, {}, admin);
  assert.equal((await call('GET', '/api/shop/orders/' + orderId, null, other)).status, 404);
  assert.equal((await ok('GET', '/api/shop/orders', null, other)).length, 0);
  const o2 = await ok('POST', '/api/shop/orders', { lines: [{ item_id: sugar, qty: 2 }], delivery_date: day(2), address: 'Somewhere in Hyderabad' }, other);
  await ok('POST', `/api/shop/orders/${o2.id}/cancel`, {}, other);
  assert.equal(one(app.db, 'SELECT status FROM so WHERE id=?', o2.id).status, 'cancelled');
  run(app.db, `UPDATE so SET status='dispatched' WHERE id=?`, orderId);
  assert.equal((await call('POST', `/api/shop/orders/${orderId}/cancel`, {}, tok)).status, 409);
  assert.equal((await ok('GET', '/api/shop/orders/' + orderId, null, tok)).stage, 'dispatched');
});

test('minimum order, paused ordering, password change and blocking', async () => {
  await ok('PUT', '/api/settings', { web_min_order: '5000' }, admin);
  const low = await call('POST', '/api/shop/orders', { lines: [{ item_id: sugar, qty: 1 }], delivery_date: day(1), address: 'Shop 4, Begum Bazar' }, tok);
  assert.equal(low.status, 400); assert.match(low.data.error, /minimum order/i);
  await ok('PUT', '/api/settings', { web_min_order: '0', web_enabled: '0' }, admin);
  assert.equal((await call('POST', '/api/shop/orders', { lines: [{ item_id: sugar, qty: 100 }], delivery_date: day(1), address: 'Shop 4, Begum Bazar' }, tok)).status, 503);
  await ok('PUT', '/api/settings', { web_enabled: '1' }, admin);
  assert.equal((await call('POST', '/api/shop/password', { old: 'wrong-wrong', password: 'newpassword1' }, tok)).status, 401);
  await ok('POST', '/api/shop/password', { old: 'password123', password: 'newpassword1' }, tok);
  const uid = one(app.db, 'SELECT id FROM web_users WHERE phone=?', '9876543210').id;
  await ok('POST', `/api/web-users/${uid}/block`, {}, admin);
  assert.equal((await call('GET', '/api/shop/me', null, tok)).status, 401);
  assert.equal((await call('POST', '/api/shop/login', { phone: '9876543210', password: 'newpassword1' })).status, 401);
  await ok('POST', `/api/web-users/${uid}/unblock`, {}, admin);
  assert.equal((await ok('POST', '/api/shop/login', { phone: '9876543210', password: 'newpassword1' })).user.approved, true);
});

test('item photos: only real images are accepted and they are served from /media', async () => {
  const png = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG'), Buffer.alloc(40)]).toString('base64');
  assert.equal((await call('POST', `/api/items/${flour}/image`, { data: 'data:image/png;base64,AAAA' }, admin)).status, 400);
  assert.equal((await call('POST', `/api/items/${flour}/image`, { data: 'data:text/html;base64,AAAA' }, admin)).status, 400);
  const r = await ok('POST', `/api/items/${flour}/image`, { data: png }, admin);
  const res = await fetch(base + '/media/items/' + r.image); assert.equal(res.status, 200); assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal((await fetch(base + '/media/../server.js')).status, 404);
  assert.equal((await ok('GET', '/api/shop/catalog?ids=' + flour)).items[0].image, '/media/items/' + r.image);
  await ok('POST', `/api/items/${flour}/image`, { data: null }, admin);
  assert.equal((await fetch(base + '/media/items/' + r.image)).status, 404);
});

test('the shop page and its files are served', async () => {
  for (const p of ['/shop', '/shop/', '/shop/shop.js', '/shop/shop.css', '/logo.png']) assert.equal((await fetch(base + p)).status, 200, p);
});
