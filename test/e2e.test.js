'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const engine = require('../lib/engine');
const { tx, one, all } = require('../lib/db');

let app, base, admin, op;
async function call(method, path, body, token = admin, headers = {}) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const scan = (reader, codes, extra = {}) => ok('POST', '/api/scan', { reader, codes, ...extra });

test.before(async () => {
  app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port;
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  auth.createUser(app.db, { username: 'worker', password: 'correct-horse-2', role: 'operator' });
});
test.after(() => app.server.close());

test('auth and roles', async () => {
  assert.equal((await call('GET', '/api/godowns', null, null)).status, 401);
  assert.equal((await call('POST', '/api/login', { username: 'boss', password: 'nope' }, null)).status, 401);
  admin = (await ok('POST', '/api/login', { username: 'boss', password: 'correct-horse-1' }, null)).token;
  await ok('PUT', '/api/settings', { gate_requires_invoice: 0 }, admin);
  op = (await ok('POST', '/api/login', { username: 'worker', password: 'correct-horse-2' }, null)).token;
  await ok('PUT', '/api/mode', { mode: 'automatic' });
  await ok('PUT', '/api/settings', { auto_issue_tags: 0, auto_verify_arrival: 0, auto_reorder: 0, auto_expiry_alert: 0 });
  assert.equal((await call('POST', '/api/godowns', { name: 'X' }, op)).status, 403);
  assert.equal((await call('POST', '/api/users', { username: 'weak', password: 'short', role: 'viewer' })).status, 400);
});

let G1, G2, items = {}, sup, cust, readers = {};
test('masters and readers', async () => {
  G1 = (await ok('POST', '/api/godowns', { name: 'Godown 1' })).id;
  G2 = (await ok('POST', '/api/godowns', { name: 'Godown 2' })).id;
  for (const g of [G1, G2]) for (const code of ['A1', 'A2']) await ok('POST', '/api/locations', { godown_id: g, code: `G${g}-${code}`, capacity: 4 });
  items.alm = (await ok('POST', '/api/items', { sku: 'alm', name: 'Almonds', shelf_days: 365, container_type: 'steel', reorder_level: 2, unit_qty: 25 })).id;
  assert.equal((await call('POST', '/api/readers', { code: 'BAD', godown_id: G1, zone: 'DOCK_IN', kind: 'barcode' })).status, 400, 'only RFID reader types are allowed');
  items.cum = (await ok('POST', '/api/items', { sku: 'cum', name: 'Cumin', shelf_days: 400, container_type: 'glass' })).id;
  sup = (await ok('POST', '/api/suppliers', { name: 'Kerala Spice' })).id;
  cust = (await ok('POST', '/api/customers', { name: 'Hotel Sai' })).id;
  for (const [g, tag] of [[G1, 'G1'], [G2, 'G2']]) for (const [c, zone] of [['IN', 'DOCK_IN'], ['OUT', 'DOCK_OUT'], ['PACK', 'PACK'], ['RET', 'RETURN'], ['ENC', 'ENCODE'], ['HH', 'MOBILE']]) {
    const r = await ok('POST', '/api/readers', { code: `${tag}-${c}`, godown_id: g, zone, kind: zone === 'MOBILE' ? 'rfid_handheld' : 'rfid_fixed' });
    readers[`${tag}-${c}`] = r.api_key;
  }
  assert.ok(readers['G1-IN'].length >= 32);
});

let po1, tags1;
test('receiving: tags, duplicate filtering, missed read, unknown tag', async () => {
  po1 = await ok('POST', '/api/po', { supplier_id: sup, godown_id: G1, lines: [{ item_id: items.alm, qty: 6, expiry: '2027-03-01' }] });
  const d = await ok('GET', '/api/po/' + po1.id);
  tags1 = (await ok('POST', `/api/po/${po1.id}/issue-tags`, { line_id: d.lines[0].id })).tags.map(t => t.code);
  assert.equal(tags1.length, 6);
  assert.equal((await call('POST', `/api/po/${po1.id}/issue-tags`, { line_id: d.lines[0].id, qty: 1 })).status, 409);
  // reader key auth; 5 of 6 read, one read twice, one unknown tag, one missed
  const r = await call('POST', '/api/scan', { codes: [...tags1.slice(0, 5), tags1[0], 'NOPE-0001'] }, null, { 'X-Reader-Key': readers['G1-IN'] });
  assert.equal(r.status, 200);
  assert.equal(r.data.summary.ok, 5); assert.equal(r.data.summary.duplicate, 1); assert.equal(r.data.summary.unknown, 1);
  assert.equal((await call('POST', '/api/scan', { codes: ['X'] }, null, { 'X-Reader-Key': 'bad' })).status, 401);
  const po = await ok('GET', '/api/po/' + po1.id);
  assert.equal(po.status, 'partial');
  const ex = await ok('GET', '/api/exceptions');
  assert.ok(ex.some(e => e.type === 'UNKNOWN_TAG'));
  // sweep after 11 minutes raises MISSED_READ; last tag is then read and it clears
  tx(app.db, () => engine.sweep({ db: app.db, now: Date.now() + 11 * 60000 }));
  assert.ok((await ok('GET', '/api/exceptions')).some(e => e.type === 'MISSED_READ'));
});
test('settings: turn dedupe window off for the rest of the tests', async () => {
  await ok('PUT', '/api/settings', { dedupe_seconds: 0 });
  await scan('G1-IN', [tags1[5]]);
  const po = await ok('GET', '/api/po/' + po1.id);
  assert.equal(po.status, 'received');
  assert.ok(!(await ok('GET', '/api/exceptions')).some(e => e.type === 'MISSED_READ'), 'missed-read exception should auto-clear');
  const grn = await ok('GET', '/api/grns/' + po.grns[0].id);
  assert.equal(grn.lines.length, 6);
});

test('putaway on handheld, FEFO allocation, packing, wrong container, auto dispatch', async () => {
  // second batch with later expiry, so FEFO must pick batch 1 first
  const po2 = await ok('POST', '/api/po', { supplier_id: sup, godown_id: G1, lines: [{ item_id: items.alm, qty: 4, expiry: '2027-09-01' }] });
  const d2 = await ok('GET', '/api/po/' + po2.id);
  const tags2 = (await ok('POST', `/api/po/${po2.id}/issue-tags`, { line_id: d2.lines[0].id })).tags.map(t => t.code);
  await scan('G1-IN', tags2);
  const loc = (await ok('GET', '/api/locations?godown_id=' + G1))[0].code;
  const pa = await scan('G1-HH', tags1.slice(0, 2), { mode: 'putaway', location: loc });
  assert.equal(pa.summary.ok, 2);
  assert.equal((await call('POST', '/api/scan', { reader: 'G1-HH', codes: ['X1'] })).status, 400);

  const o = await ok('POST', '/api/orders', { customer_id: cust, godown_id: G1, lines: [{ item_id: items.alm, qty: 3 }] });
  let od = await ok('GET', '/api/orders/' + o.id);
  assert.equal(od.status, 'allocated');
  assert.ok(od.picks.every(p => p.expiry === '2027-03-01'), 'FEFO must pick earliest expiry');
  const pick = od.picks.map(p => p.code);

  // a wrong container (from batch 2) at the pack station
  const wrongC = tags2[0];
  let pk = await scan('G1-PACK', [pick[0], wrongC]);
  assert.equal(pk.summary.rejected, 1);
  await scan('G1-PACK', pick.slice(1));
  od = await ok('GET', '/api/orders/' + o.id);
  assert.equal(od.status, 'packed');

  // dispatch gate: wrong container blocks auto-dispatch
  let dg = await scan('G1-OUT', [...pick, wrongC]);
  assert.equal(dg.summary.rejected, 1);
  assert.equal(dg.dispatched.length, 0, 'must not auto-dispatch with an open exception');
  od = await ok('GET', '/api/orders/' + o.id);
  assert.equal(od.status, 'loading');
  const open = (await ok('GET', '/api/exceptions')).filter(e => e.ref_type === 'order' && e.ref_id === o.id);
  assert.ok(open.length >= 1);
  assert.equal((await call('POST', `/api/orders/${o.id}/confirm`, {})).status, 409);
  for (const e of open) await ok('POST', `/api/exceptions/${e.id}/resolve`, { note: 'Wrong jar taken off the truck', action: 'ignore' });
  od = await ok('GET', '/api/orders/' + o.id);
  assert.equal(od.status, 'dispatched', 'resolving the last exception should dispatch the order');
  const note = await ok('GET', '/api/dispatch-notes/' + od.note_id);
  assert.equal(note.lines.length, 3);
  const c = await ok('GET', '/api/containers/' + pick[0]);
  assert.equal(c.status, 'dispatched'); assert.equal(c.cycles, 1); assert.equal(c.customer, 'Hotel Sai');
  globalThis.__pick = pick;
});

test('returns, tag reuse and tag economics', async () => {
  const pick = globalThis.__pick;
  await scan('G1-RET', pick.slice(0, 2));
  let te = await ok('GET', '/api/tag-economics');
  assert.equal(te.trips_returned, 2); assert.equal(te.out_now, 1);
  assert.equal(te.recovery_rate_pct, 100);
  // mark the third as lost
  await ok('POST', '/api/exceptions/' + (await seedOverdue(pick[2])) + '/resolve', { note: 'Customer closed shop', action: 'mark_lost' });
  te = await ok('GET', '/api/tag-economics');
  assert.equal(te.tags_lost, 1); assert.ok(te.recovery_rate_pct < 100);
  // new PO reuses the two empty containers first
  const po = await ok('POST', '/api/po', { supplier_id: sup, godown_id: G1, lines: [{ item_id: items.alm, qty: 3 }] });
  const d = await ok('GET', '/api/po/' + po.id);
  const issued = (await ok('POST', `/api/po/${po.id}/issue-tags`, { line_id: d.lines[0].id })).tags;
  assert.equal(issued.filter(t => t.reused).length, 2);
  assert.equal(issued.length, 3);
});
async function seedOverdue(code) {
  const c = one(app.db, 'SELECT id FROM containers WHERE code=?', code);
  tx(app.db, () => engine.raise({ db: app.db, now: Date.now() }, { type: 'OVERDUE_CONTAINER', container_id: c.id, detail: 'test' }));
  return one(app.db, `SELECT id FROM exceptions WHERE container_id=? AND status='open'`, c.id).id;
}

test('transfers between godowns', async () => {
  const t = await ok('POST', '/api/transfers', { from_godown: G1, to_godown: G2, lines: [{ item_id: items.alm, qty: 2 }] });
  const td = await ok('GET', '/api/transfers/' + t.id);
  const codes = td.containers.map(c => c.code);
  assert.equal(codes.length, 2);
  await scan('G1-OUT', codes);
  assert.equal((await ok('GET', '/api/transfers/' + t.id)).status, 'in_transit');
  // wrong destination godown is rejected
  const wrong = await scan('G1-IN', [codes[0]]);
  assert.equal(wrong.summary.rejected, 1);
  const rec = await scan('G2-IN', codes);
  assert.equal(rec.summary.ok, 2);
  assert.equal((await ok('GET', '/api/transfers/' + t.id)).status, 'received');
  assert.equal((await ok('GET', '/api/containers/' + codes[0])).godown, 'Godown 2');
  assert.equal((await call('POST', '/api/transfers', { from_godown: G1, to_godown: G2, lines: [{ item_id: items.alm, qty: 99 }] })).status, 409);
});

test('audit finds a missing container and posts the adjustment', async () => {
  const a = await ok('POST', '/api/audits', { godown_id: G2 });
  const inG2 = (await ok('GET', `/api/containers?godown_id=${G2}&status=in_stock`)).map(c => c.code);
  assert.equal(inG2.length, 2);
  const s = await ok('POST', `/api/audits/${a.id}/scan`, { codes: [inG2[0]] });
  assert.equal(s.missing, 1);
  const res = await ok('POST', `/api/audits/${a.id}/close`, { post_adjustments: true });
  assert.equal(res.accuracy, 50); assert.equal(res.missing, 1);
  assert.equal((await ok('GET', '/api/containers/' + inG2[1])).status, 'adjusted_out');
});

test('reports, csv export, dashboard', async () => {
  const dash = await ok('GET', '/api/dashboard');
  assert.ok(dash.containers && Array.isArray(dash.by_godown) && Array.isArray(dash.low_stock));
  const res = await fetch(base + '/api/reports/movements?format=csv', { headers: { Authorization: 'Bearer ' + admin } });
  assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.ok((await res.text()).split('\n')[0].includes('type'));
  for (const n of ['stock', 'expiry', 'containers', 'out_with_customers', 'exceptions', 'scans', 'orders', 'reorder']) await ok('GET', '/api/reports/' + n);
  assert.equal((await call('GET', '/api/reports/nothing')).status, 404);
});

test('static pages, headers and input safety', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200); assert.ok(r.headers.get('content-security-policy'));
  assert.equal((await fetch(base + '/..%2f..%2fserver.js')).status, 404);
  assert.equal((await call('POST', '/api/suppliers', { name: "x'); DROP TABLE suppliers;--" })).status, 200);
  assert.ok((await ok('GET', '/api/suppliers')).length >= 2);
  assert.equal((await call('POST', '/api/po', { supplier_id: 'abc' })).status, 400);
});

test('supplier arrival, PO verification, encoder check, quantity', async () => {
  const po = await ok('POST', '/api/po', { supplier_id: sup, godown_id: G1, lines: [{ item_id: items.alm, qty: 4 }] });
  const arr = await ok('POST', '/api/arrivals', { po_id: po.id, vehicle_no: 'ts09ab1234', driver: 'Ramu', invoice_no: 'INV-77' });
  assert.equal(arr.ready_to_scan, false); assert.ok(arr.warning);
  const d = await ok('GET', '/api/po/' + po.id);
  const tags = (await ok('POST', `/api/po/${po.id}/issue-tags`, { line_id: d.lines[0].id, reuse_empty: false })).tags.map(t => t.code);
  // quantity per container is copied from the item
  assert.equal((await ok('GET', '/api/containers/' + tags[0])).qty, 25);
  // encoder checks the tag, then 3 of 4 arrive
  const enc = await scan('G1-ENC', tags);
  assert.equal(enc.summary.ok, 4);
  assert.equal((await ok('GET', '/api/containers/' + tags[0])).tag_verified, 1);
  await scan('G1-IN', tags.slice(0, 3));
  assert.equal((await ok('GET', '/api/arrivals/' + arr.id)).status, 'receiving');
  const v = await ok('POST', `/api/arrivals/${arr.id}/verify`, { extra_untagged: 1, note: 'one loose jar' });
  assert.equal(v.short, 1); assert.equal(v.matched, false);
  const ex = (await ok('GET', '/api/exceptions')).map(e => e.type);
  assert.ok(ex.includes('PO_SHORT') && ex.includes('PO_EXTRA'));
  assert.equal((await call('POST', `/api/arrivals/${arr.id}/verify`, {})).status, 409);
  const st = await ok('GET', '/api/stock');
  assert.ok(st.every(x => x.quantity >= 0) && st.some(x => x.unit === 'kg'));
  globalThis.__tags = tags;
});

test('tag replacement and retired tag detection', async () => {
  const tags = globalThis.__tags, old = tags[0];
  const r = await ok('POST', `/api/containers/${old}/replace-tag`, { new_code: 'SRI-NEW-0001', reason: 'damaged' });
  assert.equal(r.new_code, 'SRI-NEW-0001');
  assert.equal((await call('POST', `/api/containers/${tags[1]}/replace-tag`, { new_code: 'SRI-NEW-0001', reason: 'damaged' })).status, 409);
  assert.equal((await call('POST', `/api/containers/${tags[1]}/replace-tag`, { new_code: 'SRI-NEW-0002', reason: 'because' })).status, 400);
  const scanOld = await scan('G1-RET', [old]);
  assert.equal(scanOld.summary.rejected, 1); assert.equal(scanOld.alarm, true);
  assert.ok((await ok('GET', '/api/exceptions')).some(e => e.type === 'RETIRED_TAG'));
  const c = await ok('GET', '/api/containers/SRI-NEW-0001');
  assert.equal(c.tag_history.length, 1);
  const te = await ok('GET', '/api/tag-economics');
  assert.equal(te.tags_replaced, 1);
});

test('RFID pilot test results and read-rate verdict', async () => {
  await ok('POST', '/api/rfid-tests', { container_type: 'steel', fill_state: 'filled', tag_model: 'Anti-metal strap A', tag_position: 'side wall', attempts: 200, successes: 199 });
  await ok('POST', '/api/rfid-tests', { container_type: 'glass', fill_state: 'liquid', tag_model: 'Anti-metal strap A', tag_position: 'neck', attempts: 50, successes: 40 });
  assert.equal((await call('POST', '/api/rfid-tests', { container_type: 'steel', fill_state: 'filled', tag_model: 'x', attempts: 5, successes: 9 })).status, 400);
  const t = await ok('GET', '/api/rfid-tests');
  const steel = t.summary.find(x => x.container_type === 'steel'), glass = t.summary.find(x => x.container_type === 'glass');
  assert.equal(steel.read_rate_pct, 99.5); assert.equal(steel.passes, true);
  assert.equal(glass.read_rate_pct, 80); assert.equal(glass.passes, false); assert.equal(glass.enough_data, false);
});

test('location-scoped cycle count, analytics and new reports', async () => {
  const loc = (await ok('GET', '/api/locations?godown_id=' + G1)).find(l => l.load > 0);
  const a = await ok('POST', '/api/audits', { godown_id: G1, location_code: loc.code });
  const v = await ok('GET', '/api/audits/' + a.id);
  assert.equal(v.expected_now, loc.load); assert.equal(v.location, loc.code);
  const an = await ok('GET', '/api/analytics');
  for (const k of ['movements_per_day', 'read_quality', 'top_suppliers', 'top_customers', 'exceptions_by_type', 'stock_age']) assert.ok(Array.isArray(an[k]), k);
  for (const n of ['by_customer', 'tag_replacements', 'read_quality', 'arrivals']) await ok('GET', '/api/reports/' + n);
  const o = await ok('POST', '/api/orders', { customer_id: cust, godown_id: G1, delivery_date: '2026-12-01', lines: [{ item_id: items.alm, qty: 1 }] });
  assert.equal((await ok('GET', '/api/orders/' + o.id)).delivery_date, '2026-12-01');
  assert.equal((await call('POST', '/api/orders', { customer_id: cust, delivery_date: 'tomorrow', lines: [{ item_id: items.alm, qty: 1 }] })).status, 400);
});
