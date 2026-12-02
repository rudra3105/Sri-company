'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const { all, one } = require('../lib/db');

let app, base, admin, op, G, loc1, loc2, item, sup, cust;
async function call(method, p, body, token = admin) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const manual = () => 'MANUAL-G' + G;
const scan = (codes, mode, location) => ok('POST', '/api/scan', { reader: manual(), mode, location, codes }, op);

test.before(async () => {
  app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port;
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  auth.createUser(app.db, { username: 'worker', password: 'correct-horse-2', role: 'operator' });
  admin = (await ok('POST', '/api/login', { username: 'boss', password: 'correct-horse-1' }, null)).token;
  op = (await ok('POST', '/api/login', { username: 'worker', password: 'correct-horse-2' }, null)).token;
});
test.after(() => { app.server.closeAllConnections(); app.server.close(); });

test('a new install starts in manual mode and every godown gets a built-in manual reader', async () => {
  assert.equal((await ok('GET', '/api/mode')).mode, 'manual');
  G = (await ok('POST', '/api/godowns', { name: 'Godown 1' })).id;
  const r = all(app.db, `SELECT * FROM readers WHERE kind='manual'`);
  assert.equal(r.length, 1);
  assert.equal(r[0].code, 'MANUAL-G' + G);
  loc1 = (await ok('POST', '/api/locations', { godown_id: G, code: 'A1', capacity: 50 })).id;
  loc2 = (await ok('POST', '/api/locations', { godown_id: G, code: 'A2', capacity: 50 })).id;
  item = (await ok('POST', '/api/items', { sku: 'alm', name: 'Almonds', shelf_days: 365, container_type: 'steel', unit_qty: 25 })).id;
  sup = (await ok('POST', '/api/suppliers', { name: 'Kerala Spice' })).id;
  cust = (await ok('POST', '/api/customers', { name: 'Hotel Sai' })).id;
  assert.equal((await call('POST', '/api/readers', { code: 'X', godown_id: G, zone: 'DOCK_IN', kind: 'manual' })).status, 400, 'manual readers use the MOBILE zone');
  assert.equal((await call('POST', '/api/godowns', { name: 'G2' }, op)).status, 403);
});

let tags;
test('manual flow: receive, put away, pick, pack and dispatch by scanning, with people confirming each step', async () => {
  await ok('PUT', '/api/settings', { gate_requires_invoice: 0 });
  const po = await ok('POST', '/api/po', { supplier_id: sup, godown_id: G, lines: [{ item_id: item, qty: 4 }] });
  assert.equal(po.tags_issued, 4, 'tags (and so labels) exist as soon as the order is made');
  tags = all(app.db, 'SELECT code FROM containers WHERE po_id=? ORDER BY id', po.id).map(x => x.code);
  const arr = await ok('POST', '/api/arrivals', { po_id: po.id, vehicle_no: 'TS09' }, op);
  const rec = await scan(tags, 'receive');
  assert.equal(rec.summary.ok, 4);
  assert.equal((await ok('GET', '/api/arrivals/' + arr.id)).status, 'receiving', 'not closed by itself in manual mode');
  const ver = await ok('POST', `/api/arrivals/${arr.id}/verify`, {}, op);
  assert.equal(ver.matched, true);
  const put = await scan(tags.slice(0, 2), 'putaway', 'A1');
  assert.equal(put.summary.ok, 2);
  assert.equal((await scan(tags.slice(2), 'putaway', 'A2')).summary.ok, 2);
  assert.equal(one(app.db, 'SELECT COUNT(*) n FROM containers WHERE location_id=? AND loc_confirmed=1', loc1).n, 2);

  const o = await ok('POST', '/api/orders', { customer_id: cust, godown_id: G, lines: [{ item_id: item, qty: 2 }] }, op);
  const ord = await ok('GET', '/api/orders/' + o.id);
  const picks = ord.picks.map(p => p.code);
  assert.equal(picks.length, 2);
  const wrong = tags.find(t => !picks.includes(t));
  const bad = await scan([wrong], 'pack');
  assert.equal(bad.alarm, true, 'wrong container is rejected at packing');
  assert.equal((await scan(picks, 'pack')).summary.ok, 2);
  assert.equal((await scan(picks, 'dispatch')).dispatched.length, 0, 'does not dispatch by itself in manual mode');
  assert.equal((await ok('GET', '/api/orders/' + o.id)).status, 'loading');
  const open = await ok('GET', '/api/exceptions?status=open');
  const mine = open.filter(e => e.ref_type === 'order' && e.ref_id === o.id);
  for (const e of mine) await ok('POST', `/api/exceptions/${e.id}/resolve`, { note: 'checked' });
  const dn = await ok('POST', `/api/orders/${o.id}/dispatch`, {}, op);
  assert.ok(dn.number.startsWith('DN-'));
  assert.equal((await ok('GET', '/api/orders/' + o.id)).status, 'dispatched');
  assert.equal((await call('POST', `/api/orders/${o.id}/dispatch`, {}, op)).status, 409);
  const back = await scan(picks, 'return');
  assert.equal(back.summary.ok, 2);
});

test('switching to automatic mode turns the automation on, and back again', async () => {
  assert.equal((await ok('PUT', '/api/mode', { mode: 'automatic' })).mode, 'automatic');
  const s = await ok('GET', '/api/settings');
  assert.equal(s.auto_dispatch, 1); assert.equal(s.auto_verify_arrival, 1); assert.equal(s.require_pack, 1);
  await ok('PUT', '/api/settings', { auto_dispatch: 0 });
  assert.equal((await ok('GET', '/api/mode')).mode, 'custom');
  assert.equal((await ok('PUT', '/api/mode', { mode: 'manual' })).mode, 'manual');
  assert.equal((await call('PUT', '/api/mode', { mode: 'turbo' })).status, 400);
  assert.equal((await call('PUT', '/api/mode', { mode: 'manual' }, op)).status, 403);
});
