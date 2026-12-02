'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');

let app, base, admin, cust, item;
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
  item = (await ok('POST', '/api/items', { sku: 'GSUG', name: 'SUGAR', container_type: 'steel', unit: 'kg' }, admin)).id;
  await ok('PATCH', '/api/items/' + item, { sale_price: 54 }, admin);
});
test.after(() => { app.server.closeAllConnections(); app.server.close(); });

test('orders without stock get no pick task; pickers are set up by the admin', async () => {
  await ok('PUT', '/api/settings', { pick_auto_assign: 0 }, admin);
  const o = await ok('POST', '/api/orders', { customer_id: cust, lines: [{ item_id: item, req_qty: 2 }] }, admin);
  assert.equal((await ok('GET', '/api/pick-tasks', null, admin)).length, 0);
  assert.equal((await ok('GET', '/api/orders/' + o.id, null, admin)).pick, null);
  const u = await ok('POST', '/api/users', { username: 'ramesh', password: 'picker-pass-1234', role: 'operator', picker: 1 }, admin);
  await ok('POST', '/api/users', { username: 'clerk', password: 'picker-pass-1234', role: 'operator' }, admin);
  const pk = await ok('GET', '/api/pickers', null, admin); assert.deepEqual(pk.map(x => x.username), ['ramesh']);
  const bad = await call('POST', '/api/pick-tasks/1/assign', { user_id: 999 }, admin); assert.equal(bad.status >= 400, true);
  assert.ok(u.id);
});
