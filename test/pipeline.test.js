'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const demo = require('../lib/demo');
const E = require('../lib/engine');
const PK = require('../lib/picking');
const { run, all, one } = require('../lib/db');

let app, base, admin, ramesh, suresh, cust, item, cheap;
async function call(method, p, body, token) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const ctx = () => ({ db: app.db, now: Date.now(), user_id: null });
function stock(itemId, n, tag) {
  const g = one(app.db, 'SELECT id FROM godowns ORDER BY id LIMIT 1'), l = one(app.db, 'SELECT id FROM locations WHERE godown_id=? ORDER BY id LIMIT 1', g.id), now = new Date().toISOString();
  for (let i = 0; i < n; i++) run(app.db, `INSERT INTO containers(code,item_id,container_type,batch_no,expiry,qty,status,tag_verified,godown_id,location_id,loc_confirmed,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, `${tag}-${i}`, itemId, 'steel', 'B1', '2027-12-31', 1, 'in_stock', 1, g.id, l.id, 1, now, now);
}
const pack = (so, status) => { for (const c of all(app.db, 'SELECT id FROM containers WHERE order_id=?', so)) E.setC(ctx(), c.id, { status }); E.refreshOrder(ctx(), so); };
const order = async (qty, token = admin) => (await ok('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: item, req_qty: qty }] }, token));

test.before(async () => {
  app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + app.server.address().port;
  demo.seedLayout(app.db, { items: false });
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  admin = (await ok('POST', '/api/login', { username: 'boss', password: 'correct-horse-1' })).token;
  await ok('POST', '/api/users', { username: 'ramesh', password: 'picker-pass-1234', role: 'operator', picker: 1 }, admin);
  ramesh = (await ok('POST', '/api/login', { username: 'ramesh', password: 'picker-pass-1234' })).token;
  cust = (await ok('POST', '/api/customers', { name: 'HOTEL SAI', phone: '9000000001' }, admin)).id;
  item = (await ok('POST', '/api/items', { sku: 'GSUG', name: 'SUGAR', container_type: 'steel', unit: 'kg' }, admin)).id;
  await ok('PATCH', '/api/items/' + item, { sale_price: 54 }, admin);
  cheap = (await ok('POST', '/api/items', { sku: 'GNOP', name: 'NO PRICE ITEM', container_type: 'steel', unit: 'kg' }, admin)).id;
  await ok('PUT', '/api/settings', { auto_dispatch: 1 }, admin);
  stock(item, 12, 'S'); stock(cheap, 2, 'N');
});
test.after(() => { app.server.closeAllConnections(); app.server.close(); });

test('a new order gets its draft invoice and a picker with a running countdown by itself', async () => {
  const o = await order(2);
  const d = await ok('GET', '/api/orders/' + o.id, null, admin);
  assert.equal(d.invoice.status, 'draft'); assert.equal(d.stage, 'picking'); assert.equal(d.steps.length, 8);
  assert.equal(d.pick.status, 'picking'); assert.equal(d.pick.picker, 'ramesh'); assert.ok(d.pick.allowed_sec >= 120 && d.pick.due_at);
  const m = await ok('GET', '/api/my-pick', null, ramesh);
  assert.equal(m.current.so_id, o.id); assert.equal(m.current.picks.length, 2); assert.ok(m.current.left_sec > 0); assert.equal(m.stats.level.n, 1);
  const g = await call('POST', `/api/orders/${o.id}/gate-pass`, {}, admin); assert.equal(g.status, 409);
});

test('packing finishes the task on time, earns XP, and leaves the invoice for the admin to approve', async () => {
  for (const t of await ok('GET', '/api/pick-tasks?status=open', null, admin)) pack(t.so_id, 'packed');
  const o = await order(2);
  const before = one(app.db, `SELECT pick_xp x FROM users WHERE username='ramesh'`).x;
  pack(o.id, 'packed');
  const t = (await ok('GET', '/api/pick-tasks?status=done', null, admin)).find(x => x.so_id === o.id);
  assert.equal(t.status, 'done'); assert.equal(t.on_time, 1); assert.ok(t.xp_delta >= 10);
  assert.equal(one(app.db, `SELECT pick_xp x FROM users WHERE username='ramesh'`).x, before + t.xp_delta);
  const d = await ok('GET', '/api/orders/' + o.id, null, admin);
  assert.equal(d.stage, 'review'); assert.equal(d.next.act, 'approve');
  assert.equal((await ok('GET', '/api/orders?stage=review', null, admin)).some(x => x.id === o.id), true);
});

test('approve, dispatch check against the invoice, automatic gate pass, delivered, paid', async () => {
  const o = await order(3);
  pack(o.id, 'packed');
  const a = await ok('POST', `/api/orders/${o.id}/approve`, {}, admin); assert.ok(a.number);
  let d = await ok('GET', '/api/orders/' + o.id, null, admin); assert.equal(d.stage, 'ready');
  assert.equal((await call('POST', `/api/orders/${o.id}/gate-pass`, {}, admin)).status, 409);
  pack(o.id, 'verified');
  await ok('GET', '/api/orders', null, admin);
  d = await ok('GET', '/api/orders/' + o.id, null, admin);
  assert.equal(d.status, 'dispatched'); assert.equal(d.stage, 'out'); assert.equal(d.next.act, 'deliver');
  assert.ok(one(app.db, 'SELECT number FROM dispatch_notes WHERE so_id=?', o.id));
  await ok('POST', `/api/orders/${o.id}/delivered`, { received_by: 'Ravi' }, admin);
  d = await ok('GET', '/api/orders/' + o.id, null, admin); assert.equal(d.stage, 'delivered'); assert.equal(d.next.act, 'pay');
  await ok('POST', '/api/payments', { customer_id: cust, amount: d.invoice.total, mode: 'cash' }, admin);
  d = await ok('GET', '/api/orders/' + o.id, null, admin); assert.equal(d.stage, 'paid');
});

test('the gate stops an order that does not match its invoice, and only a manager can force it', async () => {
  const o = await order(2);
  const inv = (await ok('GET', '/api/orders/' + o.id, null, admin)).invoice;
  await ok('PUT', '/api/invoices/' + inv.id, { lines: [{ item_id: item, qty: 3 }] }, admin);
  pack(o.id, 'packed');
  await ok('POST', `/api/orders/${o.id}/approve`, {}, admin);
  pack(o.id, 'verified');
  await ok('GET', '/api/orders', null, admin);
  const g = await ok('GET', `/api/orders/${o.id}/gate`, null, admin);
  assert.equal(g.ok, false); assert.match(g.problems.join(' '), /needs 3 container\(s\), 2 scanned/);
  assert.equal((await ok('GET', '/api/orders/' + o.id, null, admin)).status, 'loading');
  assert.equal((await call('POST', `/api/orders/${o.id}/gate-pass`, {}, ramesh)).status, 409);
  assert.equal((await call('POST', `/api/orders/${o.id}/gate-pass`, { force: true }, ramesh)).status, 403);
  const f = await ok('POST', `/api/orders/${o.id}/gate-pass`, { force: true }, admin); assert.equal(f.forced, true);
});

test('editing an order updates its draft invoice, but not once the invoice is approved', async () => {
  const o = await order(2);
  let d = await ok('GET', '/api/orders/' + o.id, null, admin); const t0 = d.invoice.total;
  await ok('PATCH', '/api/orders/' + o.id, { lines: [{ item_id: item, qty: 4 }] }, admin);
  d = await ok('GET', '/api/orders/' + o.id, null, admin); assert.ok(d.invoice.total > t0);
  await ok('POST', `/api/orders/${o.id}/approve`, {}, admin);
  assert.equal((await call('PATCH', '/api/orders/' + o.id, { lines: [{ item_id: item, qty: 1 }] }, admin)).status, 409);
});

test('an unpriced item shows on the draft as a problem and blocks approval; cancelling drops the pick task', async () => {
  const o = (await ok('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: cheap, req_qty: 1 }] }, admin));
  const d = await ok('GET', '/api/orders/' + o.id, null, admin);
  assert.equal(d.invoice.status, 'draft'); assert.match(d.invoice.hold_reason, /price/i);
  const ap = await call('POST', `/api/orders/${o.id}/approve`, {}, admin); assert.equal(ap.status, 422); assert.match(JSON.stringify(ap.data), /No price/);
  await ok('POST', `/api/orders/${o.id}/cancel`, {}, admin);
  assert.equal((await ok('GET', '/api/pick-tasks?status=open', null, admin)).some(t => t.so_id === o.id), false);
});

test('levels: more XP means a higher level and less time per order', () => {
  assert.deepEqual([0, 99, 100, 300, 700, 1500].map(x => PK.levelOf(x).n), [1, 1, 2, 3, 4, 5]);
  assert.ok(PK.levelOf(1500).mult < PK.levelOf(0).mult);
  assert.equal(PK.levelOf(1600).next, null);
});

test('the admin types a price into the draft, it survives an order edit, and the same invoice id stays valid', async () => {
  const o = await ok('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: cheap, req_qty: 1 }] }, admin);
  let rv = await ok('GET', `/api/orders/${o.id}/review`, null, admin);
  const id = rv.invoice.id, ln = rv.invoice.lines[0];
  assert.ok(rv.invoice.problems.some(p => /No price/.test(p)));
  await ok('PUT', '/api/invoices/' + id, { lines: [{ item_id: ln.item_id, description: ln.description, hsn: ln.hsn, qty: ln.qty, unit: ln.unit, gst_rate: ln.gst_rate, rate: 77, discount_pct: 10 }] }, admin);
  rv = await ok('GET', `/api/orders/${o.id}/review`, null, admin);
  assert.equal(rv.invoice.id, id); assert.equal(rv.invoice.lines[0].rate, 77); assert.equal(rv.invoice.lines[0].discount_pct, 10); assert.equal(rv.invoice.problems.length, 0);
  await ok('PATCH', '/api/orders/' + o.id, { lines: [{ item_id: cheap, qty: 2 }] }, admin);
  rv = await ok('GET', `/api/orders/${o.id}/review`, null, admin);
  assert.equal(rv.invoice.id, id, 'same invoice after the edit');
  assert.equal(rv.invoice.lines[0].rate, 77, 'typed price kept'); assert.equal(rv.invoice.lines[0].discount_pct, 10);
  assert.equal((await call('GET', '/api/invoices/' + id, null, admin)).status, 200);
  // the price is remembered for this customer's next order
  const o2 = await ok('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: cheap, req_qty: 1 }] }, admin);
  assert.equal((await ok('GET', `/api/orders/${o2.id}/review`, null, admin)).invoice.lines[0].rate, 77);
});
