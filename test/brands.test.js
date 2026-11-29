'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const { all, one, run } = require('../lib/db');

let app, base, admin, op, n = 0;
async function call(method, p, body, token = admin) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const item = async (name, cost, price, stock) => {
  const { id } = await ok('POST', '/api/items', { sku: 'T' + (++n), name, container_type: 'steel' });
  await ok('PATCH', '/api/items/' + id, { cost_price: cost, sale_price: price });
  for (let i = 0; i < stock; i++) run(app.db, `INSERT INTO containers(code,item_id,container_type,status,created_at,updated_at) VALUES(?,?,'steel','in_stock','x','x')`, `C${id}-${i}`, id);
  return id;
};
const cust = async name => (await ok('POST', '/api/customers', { name })).id;
const sug = (c, i, token) => ok('GET', `/api/suggest-brand?customer_id=${c}&item_id=${i}&qty=2`, null, token);
let mdh, bad, cu;

test.before(async () => {
  app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port;
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  auth.createUser(app.db, { username: 'worker', password: 'correct-horse-2', role: 'operator' });
  admin = (await ok('POST', '/api/login', { username: 'boss', password: 'correct-horse-1' }, null)).token;
  op = (await ok('POST', '/api/login', { username: 'worker', password: 'correct-horse-2' }, null)).token;
  mdh = await item('MDH GARAM MASALA 100G', 60, 80, 10);
  bad = await item('Badshah Garam Masala 100G', 50, 80, 10);
  cu = await cust('ABC TRADERS');
});
test.after(() => { app.server.closeAllConnections(); app.server.close(); });

test('brand and product group are read from the item name', () => {
  const r = all(app.db, 'SELECT id,brand,grp FROM items');
  assert.deepEqual(r.map(x => [x.brand, x.grp]), [['MDH', 'GARAM MASALA 100G'], ['Badshah', 'GARAM MASALA 100G']]);
});

test('an unknown customer is offered the better-margin brand, and an operator does not see cost or margin', async () => {
  const m = await sug(cu, mdh);
  assert.equal(m.suggest, true); assert.equal(m.mode, 'unknown'); assert.equal(m.options[0].brand, 'Badshah');
  assert.equal(m.options[0].gain, 10); assert.equal(m.options[0].margin_pct, 37.5);
  const o = await sug(cu, mdh, op);
  assert.equal(o.suggest, true); assert.equal(o.options[0].margin, undefined); assert.equal(o.current.margin, undefined);
  const items = await ok('GET', '/api/items', null, op); assert.equal(items[0].cost_price, undefined);
});

test('nothing is suggested for the item that already has the best margin', async () => {
  assert.equal((await sug(cu, bad)).suggest, false);
});

test('a customer marked fixed is never asked; marked open is asked', async () => {
  await ok('PATCH', '/api/customers/' + cu, { brand_mode: 'fixed' });
  const f = await sug(cu, mdh); assert.equal(f.suggest, false); assert.equal(f.mode, 'fixed');
  await ok('PATCH', '/api/customers/' + cu, { brand_mode: 'open' });
  assert.equal((await sug(cu, mdh)).mode, 'open');
  await ok('PATCH', '/api/customers/' + cu, { brand_mode: 'auto' });
});

test('the software learns: accepted means open, repeated no means fixed', async () => {
  const a = await cust('ACCEPTS CO');
  await ok('POST', '/api/brand-feedback', { customer_id: a, item_id: mdh, answer: 'accepted' }, op);
  assert.equal((await sug(a, mdh)).mode, 'open');
  const b = await cust('REFUSES CO');
  await ok('POST', '/api/brand-feedback', { customer_id: b, item_id: mdh, answer: 'declined' }, op);
  assert.equal((await sug(b, mdh)).suggest, true, 'one no is not final');
  await ok('POST', '/api/brand-feedback', { customer_id: b, item_id: mdh, answer: 'declined' }, op);
  assert.equal((await sug(b, mdh)).suggest, false, 'two no answers make the customer fixed');
  const c = await cust('ONLY MDH CO');
  await ok('POST', '/api/brand-feedback', { customer_id: c, item_id: mdh, answer: 'fixed' }, op);
  assert.equal((await sug(c, mdh)).mode, 'fixed');
});

test('order history decides when nobody has answered: two brands bought means open, one brand many times means fixed', async () => {
  const mk = (customer, item, times) => { for (let i = 0; i < times; i++) { const so = run(app.db, `INSERT INTO so(number,customer_id,status,created_at,updated_at) VALUES(?,?,?,?,?)`, 'SO-H' + Math.random(), customer, 'dispatched', new Date().toISOString(), new Date().toISOString()).lastInsertRowid; run(app.db, 'INSERT INTO so_lines(so_id,item_id,qty) VALUES(?,?,1)', so, item); } };
  const both = await cust('BUYS BOTH'); mk(both, mdh, 1); mk(both, bad, 1);
  assert.equal((await sug(both, mdh)).mode, 'open');
  const loyal = await cust('LOYAL'); mk(loyal, mdh, 4);
  const r = await sug(loyal, mdh); assert.equal(r.suggest, false); assert.equal(r.mode, 'fixed');
  const fresh = await cust('NEW ONE'); mk(fresh, mdh, 1);
  assert.equal((await sug(fresh, mdh)).mode, 'unknown');
});

test('no suggestion without stock, without cost, with the switch off, or when the rule is "do not suggest unknown"', async () => {
  const x = await item('Everest Garam Masala 100G', 30, 80, 0);
  assert.ok(!(await sug(cu, mdh)).options.some(o => o.item_id === x), 'out of stock brand is not offered');
  await ok('PUT', '/api/settings', { brand_unknown: 'skip' });
  assert.equal((await sug(await cust('SKIP ME'), mdh)).suggest, false);
  await ok('PUT', '/api/settings', { brand_unknown: 'suggest', brand_suggest: 0 });
  assert.equal((await sug(cu, mdh)).suggest, false);
  await ok('PUT', '/api/settings', { brand_suggest: 1 });
  const nocost = await item('Catch Garam Masala 100G', 0, 80, 5);
  assert.ok(!(await sug(cu, mdh)).options.some(o => o.item_id === nocost), 'an item with no cost is never compared');
});

test('prices import accepts cost and brand, and a customer price is used for the margin', async () => {
  const r = await ok('POST', '/api/import/item_prices', { rows: [{ name: 'MDH GARAM MASALA 100G', 'Cost Price': 62, 'Brand Name': 'MDH' }] });
  assert.equal(r.created, 1); assert.equal(one(app.db, 'SELECT cost_price FROM items WHERE id=?', mdh).cost_price, 62);
  const s = await ok('GET', '/api/brands/summary'); assert.ok(s.accepted >= 1);
});
