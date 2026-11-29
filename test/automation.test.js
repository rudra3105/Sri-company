'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const A = require('../lib/automation');
const { one, all, run } = require('../lib/db');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wms-'));
let app, base, admin, G, loc, item, sup, key;
async function call(method, p, body, token = admin, headers = {}) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const base0 = () => ({ db: app.db, now: Date.now(), user_id: null, backupDir: path.join(dir, 'backups') });

test.before(async () => {
  app = createApp({ dbFile: path.join(dir, 'wms.db'), sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port;
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  admin = (await ok('POST', '/api/login', { username: 'boss', password: 'correct-horse-1' }, null)).token;
  G = (await ok('POST', '/api/godowns', { name: 'Godown 1' })).id;
  loc = (await ok('POST', '/api/locations', { godown_id: G, code: 'A1', capacity: 50 })).id;
  item = (await ok('POST', '/api/items', { sku: 'alm', name: 'Almonds', shelf_days: 365, container_type: 'steel', reorder_level: 10, unit_qty: 25 })).id;
  sup = (await ok('POST', '/api/suppliers', { name: 'Kerala Spice' })).id;
  key = (await ok('POST', '/api/readers', { code: 'G1-IN', godown_id: G, zone: 'DOCK_IN', kind: 'rfid_gate' })).api_key;
  await ok('PUT', '/api/mode', { mode: 'automatic' });
  await ok('PUT', '/api/settings', { auto_reorder: 0 });
});
test.after(() => { app.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('tags are issued and the delivery closes itself', async () => {
  const po = await ok('POST', '/api/po', { supplier_id: sup, godown_id: G, lines: [{ item_id: item, qty: 3 }] });
  assert.equal(po.tags_issued, 3);
  const d = await ok('GET', '/api/po/' + po.id);
  assert.equal(d.lines[0].issued, 3);
  const arr = await ok('POST', '/api/arrivals', { po_id: po.id, vehicle_no: 'TS09', driver: 'Ravi', invoice_no: 'I1' });
  const tags = all(app.db, 'SELECT code FROM containers WHERE po_id=?', po.id).map(x => x.code);
  await ok('POST', '/api/scan', { codes: tags.slice(0, 2) }, null, { 'X-Reader-Key': key });
  assert.equal((await ok('GET', '/api/arrivals/' + arr.id)).status, 'receiving');
  await ok('POST', '/api/scan', { codes: tags.slice(2) }, null, { 'X-Reader-Key': key });
  const a = await ok('GET', '/api/arrivals/' + arr.id);
  assert.equal(a.status, 'verified');
  assert.equal(all(app.db, `SELECT * FROM exceptions WHERE type='PO_SHORT'`).length, 0);
});

test('a delivery that never completes is closed as short after the wait', async () => {
  const po = await ok('POST', '/api/po', { supplier_id: sup, godown_id: G, lines: [{ item_id: item, qty: 2 }] });
  const arr = await ok('POST', '/api/arrivals', { po_id: po.id });
  const early = A.tick({ ...base0(), now: Date.now() + 10 * 60000 }, { force: ['arrivals'] });
  assert.equal(early.length, 0, 'not closed before 120 minutes');
  const late = A.tick({ ...base0(), now: Date.now() + 3 * 3600000 }, { force: ['arrivals'] });
  assert.match(late[0].detail, /2 short/);
  assert.equal((await ok('GET', '/api/arrivals/' + arr.id)).status, 'verified');
  assert.equal(all(app.db, `SELECT * FROM exceptions WHERE type='PO_SHORT'`).length, 1);
});

test('reorder: suggests without a supplier, orders by itself with one, never twice', async () => {
  await ok('PUT', '/api/settings', { auto_reorder: 1 });
  const r1 = A.tick(base0(), { force: ['reorder'] });
  assert.equal(r1.length, 0);
  const ex = all(app.db, `SELECT * FROM exceptions WHERE type='REORDER' AND status='open'`);
  assert.equal(ex.length, 1);
  await ok('PATCH', '/api/items/' + item, { default_supplier_id: sup });
  const r2 = A.tick(base0(), { force: ['reorder'] });
  assert.match(r2[0].detail, /Purchase orders created/);
  const po = one(app.db, `SELECT * FROM po WHERE source='auto'`);
  assert.ok(po);
  assert.ok(one(app.db, 'SELECT COUNT(*) n FROM containers WHERE po_id=?', po.id).n >= 10, 'ordered up to the cover level and tagged');
  const r3 = A.tick(base0(), { force: ['reorder'] });
  assert.equal(r3.length, 0, 'what is already on order is counted');
  assert.equal(all(app.db, `SELECT * FROM exceptions WHERE type='REORDER' AND status='open'`).length, 0, 'suggestion closes once ordered');
});

test('expiry alerts are raised and clear when the stock leaves', async () => {
  const c = one(app.db, `SELECT id FROM containers WHERE status='in_stock' LIMIT 1`);
  const soon = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  run(app.db, 'UPDATE containers SET expiry=? WHERE id=?', soon, c.id);
  const r = A.tick(base0(), { force: ['expiry'] });
  assert.match(r[0].detail, /1 expiry alert/);
  assert.equal(all(app.db, `SELECT * FROM exceptions WHERE type='EXPIRY_NEAR' AND status='open'`).length, 1);
  run(app.db, `UPDATE containers SET status='dispatched' WHERE id=?`, c.id);
  A.tick(base0(), { force: ['expiry'] });
  assert.equal(all(app.db, `SELECT * FROM exceptions WHERE type='EXPIRY_NEAR' AND status='open'`).length, 0);
});

test('cycle counts start for the least recently counted rack, one open at a time', async () => {
  await ok('PUT', '/api/settings', { cycle_count_days: 1 });
  const c = one(app.db, `SELECT id FROM containers WHERE status='in_stock' LIMIT 1`) || { id: one(app.db, 'SELECT id FROM containers LIMIT 1').id };
  run(app.db, `UPDATE containers SET status='in_stock', location_id=?, godown_id=? WHERE id=?`, loc, G, c.id);
  const r = A.tick(base0(), { force: ['cycle'] });
  assert.match(r[0].detail, /Cycle count started/);
  assert.equal(A.tick(base0(), { force: ['cycle'] }).length, 0);
  assert.equal(one(app.db, `SELECT COUNT(*) n FROM audits WHERE source='auto'`).n, 1);
});

test('backups are saved once a day and old ones are pruned', async () => {
  const r = A.tick(base0(), { force: ['backup'] });
  assert.match(r[0].detail, /Backup saved/);
  assert.equal(A.tick(base0(), { force: ['backup'] }).length, 0, 'one per day');
  const bdir = path.join(dir, 'backups');
  for (const d of ['2020-01-01', '2020-01-02', '2020-01-03']) fs.writeFileSync(path.join(bdir, `wms-${d}.db`), 'x');
  await ok('PUT', '/api/settings', { backup_keep: 2 });
  A.tick({ ...base0(), now: Date.now() + 864e5 }, { force: ['backup'] });
  assert.equal(fs.readdirSync(bdir).length, 2);
  const newest = fs.readdirSync(bdir).sort().pop();
  const { open } = require('../lib/sqlite');
  const copy = open(path.join(bdir, newest));
  assert.ok(copy.prepare('SELECT COUNT(*) n FROM containers').get().n > 0, 'backup contains the data');
  copy.close();
});

test('high-priority exceptions reach the webhook', async () => {
  const got = [];
  const hook = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { got.push(JSON.parse(b)); res.end('ok'); }); });
  await new Promise(r => hook.listen(0, '127.0.0.1', r));
  await ok('PUT', '/api/settings', { alert_webhook_url: `http://127.0.0.1:${hook.address().port}/x` });
  A.tick(base0(), { force: ['alerts'] });
  const E = require('../lib/engine');
  E.raise({ db: app.db, now: Date.now() }, { type: 'WRONG_CONTAINER', severity: 'high', detail: 'Test alarm', reader_id: null });
  const r = A.tick(base0(), { force: ['alerts'] });
  assert.match(r[0].detail, /Alert sent/);
  await new Promise(r2 => setTimeout(r2, 300));
  hook.close();
  assert.equal(got.length, 1);
  assert.match(got[0].text, /Test alarm/);
  assert.equal((await call('PUT', '/api/settings', { alert_webhook_url: 'ftp://nope' })).status, 400);
});

test('automation status and manual run are available to managers', async () => {
  const s = await ok('GET', '/api/automation');
  assert.ok(s.jobs.length >= 6);
  assert.ok(s.log.length > 0);
  assert.equal((await call('POST', '/api/automation/nope/run')).status, 404);
  const r = await ok('POST', '/api/automation/sweep/run');
  assert.ok(Array.isArray(r.results));
});

test('import: validates everything first, saves nothing on error, then loads the real data', async () => {
  const bad = await ok('POST', '/api/import/items', { rows: [{ sku: 'TUR', name: 'Turmeric', container_type: 'steel', unit_qty: 25 }, { sku: 'X1', name: 'Bad', container_type: 'plastic' }] });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].row, 3);
  assert.equal(one(app.db, `SELECT COUNT(*) n FROM items WHERE sku='TUR'`).n, 0, 'nothing saved when any row fails');
  await ok('POST', '/api/import/suppliers', { rows: [{ Name: 'Nizamabad Turmeric' }, { Name: 'Kerala Spice' }] });
  const items = await ok('POST', '/api/import/items', { rows: [{ SKU: 'tur', Name: 'Turmeric', 'Container Type': 'steel', unit_qty: 25, reorder_level: 5, default_supplier: 'nizamabad turmeric' }] });
  assert.equal(items.created, 1);
  assert.ok(one(app.db, `SELECT default_supplier_id d FROM items WHERE sku='TUR'`).d);
  const locs = await ok('POST', '/api/import/locations', { rows: [{ godown: 'Godown 2', code: 'g2-a1', capacity: 40 }, { godown: 'Godown 2', code: 'g2-a2', capacity: 40 }] });
  assert.equal(locs.created, 2);
  const dry = await ok('POST', '/api/import/stock', { dry_run: true, rows: [{ sku: 'TUR', godown: 'Godown 2', location: 'G2-A1', containers: 3, expiry: '2027-06-30' }] });
  assert.equal(dry.created, 1);
  assert.equal(one(app.db, `SELECT COUNT(*) n FROM containers WHERE batch_no LIKE 'OPEN-%'`).n, 0, 'dry run saves nothing');
  const real = await ok('POST', '/api/import/stock', { rows: [{ sku: 'TUR', godown: 'Godown 2', location: 'G2-A1', containers: 3, expiry: '2027-06-30' }] });
  assert.equal(real.created_items.length, 3);
  const stock = await ok('GET', '/api/stock');
  assert.ok(stock.find(s => s.item === 'Turmeric' && s.available === 3));
  const rd = await ok('POST', '/api/import/readers', { rows: [{ code: 'G2-IN', godown: 'Godown 2', zone: 'DOCK_IN', kind: 'rfid_gate' }] });
  assert.equal(rd.created_items[0].api_key.length, 48);
  const again = await ok('POST', '/api/import/suppliers', { rows: [{ name: 'Kerala Spice' }] });
  assert.equal(again.skipped, 1);
  assert.equal((await call('POST', '/api/import/items', { rows: [{ sku: 'a' }] }, null)).status, 401);
});

test('the worklist shows setup progress, things to do and live activity', async () => {
  const w = await ok('GET', '/api/worklist');
  assert.ok(w.setup.find(s => s.key === 'items' && s.done));
  assert.ok(Array.isArray(w.todo) && w.todo.every(t => t.count > 0 && t.view));
  assert.ok(Array.isArray(w.activity));
});
