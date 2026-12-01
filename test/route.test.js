'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const { one, all, run } = require('../lib/db');
const G = require('../lib/geo');
const { plan } = require('../lib/route');
const { locateCustomers } = require('../lib/locate');

let app, base, admin, A, B2, C3, sugar, jeera;
async function call(method, p, body, token) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const bulk = (rows, extra = {}) => ok('POST', '/api/orders/bulk', { rows, ...extra }, admin);
const H = (n, no, sku, sn, q, d) => ({ 'Customer name': n, 'Customer no.': no, 'SKU Code': sku, 'SKU Name': sn, Qty: q, ...(d ? { 'Delivery date': d } : {}) });

test.before(async () => {
  app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port;
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  admin = (await ok('POST', '/api/login', { username: 'boss', password: 'correct-horse-1' })).token;
  const cu = async (name, phone, extra = {}) => { const id = (await ok('POST', '/api/customers', { name, phone }, admin)).id; if (Object.keys(extra).length) await ok('PATCH', '/api/customers/' + id, extra, admin); return id; };
  A = await cu('HOTEL SAI', '9000000001', { delivery_time: '16:00', lat: 17.40, lng: 78.45 });
  B2 = await cu('CAFE NILOUFER', '9000000002', { map_location: '17.30, 78.42' });
  C3 = await cu('ABC & SONS', '9000000003', { map_location: 'Some Shop Hyderabad' });
  const mk = async (sku, name, price) => { const id = (await ok('POST', '/api/items', { sku, name, container_type: 'steel', unit: 'kg' }, admin)).id; if (price) await ok('PATCH', '/api/items/' + id, { sale_price: price }, admin); return id; };
  sugar = await mk('GSUG', 'SUGAR GRAIN', 54); jeera = await mk('GJEE', 'JEERA - CUMIN SEEDS', 325);
});
test.after(() => { app.server.closeAllConnections(); app.server.close(); });

test('positions are read from degrees, decimals and map links', () => {
  assert.deepEqual(G.parseLocation('17° 14\' 26.3818" N 78° 21\' 52.2893" E'), { lat: 17.240662, lng: 78.364525 });
  assert.deepEqual(G.parseLocation('https://www.google.com/maps?q=17.415268,78.413864'), { lat: 17.415268, lng: 78.413864 });
  assert.deepEqual(G.parseLocation('https://www.google.com/maps/place/x/@17.29,78.40,17z/data=!3d17.290956!4d78.410477'), { lat: 17.290956, lng: 78.410477 });
  assert.equal(G.parseLocation('A19 KLUB & KITCHEN'), null); assert.equal(G.parseLocation('129, Road No. 2'), null);
});

test('customer position is saved from a pasted position, and a text place waits for a lookup', async () => {
  const c = all(app.db, 'SELECT * FROM customers ORDER BY id');
  assert.equal(c[1].lat, 17.3); assert.equal(c[1].geo_src, 'manual'); assert.equal(c[2].lat, null);
  assert.equal((await call('PATCH', '/api/customers/' + A, { lat: '999', lng: '1' }, admin)).status, 400);
});

test('one sheet creates the orders of several customers', async () => {
  const rows = [H('HOTEL SAI', '9000000001', 'GSUG', 'SUGAR GRAIN', 25), H('HOTEL SAI', '9000000001', 'GJEE', 'JEERA - CUMIN SEEDS', '10'), H('cafe niloufer', '9000000002', 'gsug', 'sugar grain', 5), H('ABC AND SONS', '9000000003', 'GSUG', 'SUGAR GRAIN', 2)];
  const pre = await bulk(rows, { dry_run: true });
  assert.equal(pre.ok, true); assert.equal(pre.summary.customers, 3); assert.equal(pre.summary.ready, 3); assert.equal(all(app.db, 'SELECT 1 FROM so').length, 0);
  const r = await bulk(rows, { name: 'day1.xlsx' });
  assert.equal(r.created.length, 3);
  const ls = all(app.db, 'SELECT s.customer_id,l.item_id,l.req_qty FROM so s JOIN so_lines l ON l.so_id=s.id ORDER BY s.id,l.id');
  assert.deepEqual(ls.filter(l => l.customer_id === A).map(l => l.req_qty), [25, 10]);
  assert.equal(r.customers.find(c => c.name === 'HOTEL SAI').est_total, 25 * 54 + 10 * 325);
});

test('uploading the same sheet again creates nothing new', async () => {
  const rows = [H('HOTEL SAI', '9000000001', 'GSUG', 'SUGAR GRAIN', 25), H('HOTEL SAI', '9000000001', 'GJEE', 'JEERA - CUMIN SEEDS', '10'), H('CAFE NILOUFER', '9000000002', 'GSUG', 'SUGAR GRAIN', 5), H('ABC & SONS', '9000000003', 'GSUG', 'SUGAR GRAIN', 2)];
  const r = await bulk(rows); assert.equal(r.ok, false); assert.equal(r.summary.duplicates, 3); assert.equal(all(app.db, 'SELECT 1 FROM so').length, 3);
});

test('any mismatch blocks the whole sheet, and nothing is half created', async () => {
  const n0 = all(app.db, 'SELECT 1 FROM so').length;
  const rows = [H('HOTEL SAI', '9000000001', 'GSUG', 'SUGAR GRAIN', 7),
    H('CAFE NILOUFER', '9000000001', 'GSUG', 'SUGAR GRAIN', 1),       // number belongs to another customer
    H('HOTEL SAI', '9000000001', 'GJEE', 'CUMIN WRONG NAME', 1),      // SKU code and name disagree
    H('NO SUCH CUSTOMER', '9111111111', 'GSUG', 'SUGAR GRAIN', 1),
    H('HOTEL SAI', '9000000001', 'NOSKU', 'X', 1), H('HOTEL SAI', '9000000001', 'GSUG', 'SUGAR GRAIN', 'abc'), H('HOTEL SAI', '9000000001', 'GSUG', 'SUGAR GRAIN', 0)];
  const r = await bulk(rows);
  assert.equal(r.ok, false); assert.equal(r.blocked, true); assert.equal(all(app.db, 'SELECT 1 FROM so').length, n0);
  const msg = r.problems.map(p => p.message).join(' | ');
  for (const w of ['belongs to "HOTEL SAI"', 'is "JEERA - CUMIN SEEDS", but the sheet says', 'not in the customer list', 'SKU NOSKU is not in the item list', 'must be a number above 0']) assert.ok(msg.includes(w), w + ' in ' + msg);
  assert.ok(r.problems.length >= 6);
});

test('the clean customers can be created alone, and a name difference can be accepted on request', async () => {
  const rows = [H('HOTEL SAI', '9000000001', 'GSUG', 'SUGAR GRAIN', 9), H('CAFE NILOUFER', '9000000002', 'GJEE', 'Jeera Cumin', 3), H('CAFE NILOUFER', '9000000003', 'GSUG', 'SUGAR GRAIN', 1)];
  const p = await bulk(rows, { dry_run: true }); assert.equal(p.summary.with_problems, 2); assert.equal(p.summary.ready, 1);
  const r = await bulk(rows, { only_clean: true }); assert.equal(r.created.length, 1); assert.equal(r.created[0].customer, 'HOTEL SAI');
  const lenient = await bulk([H('CAFE NILOUFER', '9000000002', 'GJEE', 'Jeera Cumin', 3)], { allow_name_diff: true }); assert.equal(lenient.created.length, 1);
});

test('a sheet without the required columns is refused with the missing names', async () => {
  const r = await call('POST', '/api/orders/bulk', { rows: [{ 'Customer name': 'X', Qty: 1 }], dry_run: true }, admin);
  assert.equal(r.status, 400); assert.ok(/Customer no\.|SKU Code|SKU Name/.test(r.data.error || JSON.stringify(r.data)));
});

test('the route goes in time order from the godown and fits untimed customers in', async () => {
  const r = await ok('GET', '/api/route', null, admin);
  assert.ok(r.stops.length >= 2); assert.equal(r.depot.lat, 17.290956);
  const names = r.stops.map(s => s.customer);
  assert.ok(names.includes('HOTEL SAI') && names.includes('CAFE NILOUFER')); assert.ok(r.no_location.some(s => s.customer === 'ABC & SONS'));
  assert.ok(r.stops.every(s => s.eta && s.leg_km >= 0)); assert.ok(r.trips[0].links[0].startsWith('https://www.google.com/maps/dir/'));
  const p = plan({ lat: 17.29, lng: 78.41 }, [{ id: 1, lat: 17.4, lng: 78.45, time: '18:00' }, { id: 2, lat: 17.3, lng: 78.42, time: '10:00' }, { id: 3, lat: 17.31, lng: 78.43 }], {});
  assert.deepEqual(p.stops.filter(s => s.time).map(s => s.id), [2, 1]); assert.equal(p.late, 0);
});

test('customer positions are looked up for places that have only a name', async () => {
  run(app.db, `UPDATE settings SET value='osm' WHERE key='geo_provider'`);
  const calls = []; const fake = async (u) => { calls.push(u); return { json: async () => [{ lat: '17.4', lon: '78.5' }] }; };
  const done = await locateCustomers({ db: app.db, now: Date.now() }, { fetchFn: fake, delayMs: 0 });
  assert.deepEqual(done, ['ABC & SONS']); assert.ok(calls[0].includes('nominatim') && calls[0].includes('Hyderabad'));
  const c = one(app.db, 'SELECT lat,lng,geo_src FROM customers WHERE id=?', C3); assert.equal(c.geo_src, 'approx');
  assert.equal((await locateCustomers({ db: app.db, now: Date.now() }, { fetchFn: fake, delayMs: 0 })).length, 0);
  const rt = await ok('GET', '/api/route', null, admin); assert.ok(rt.stops.find(s => s.customer === 'ABC & SONS').approx);
});

test('the locations sheet fills positions by customer name and leaves other names out', async () => {
  const r = await ok('POST', '/api/import/customer_locations', { rows: [{ Name: 'hotel  sai', 'GOOGLE LOCATION': '17° 14\' 26.3818" N 78° 21\' 52.2893" E' }, { Name: 'SRI COMPANY (GODOWN) - NEW', 'GOOGLE LOCATION': '17.2,78.3' }, { Name: 'CAFE NILOUFER', 'GOOGLE LOCATION': 'Cafe Niloufer Classic' }] }, admin);
  assert.equal(r.ok, true); assert.equal(r.created, 2); assert.equal(r.skipped, 1);
  assert.equal(one(app.db, 'SELECT lat FROM customers WHERE id=?', A).lat, 17.240662);
  assert.equal(one(app.db, 'SELECT map_location,lat FROM customers WHERE id=?', B2).map_location, 'Cafe Niloufer Classic');
});
