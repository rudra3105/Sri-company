'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const { all, one, run } = require('../lib/db');

let app, base, admin, op;
async function call(method, p, body, token = admin) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const id = {}, cu = {};
const setS = o => ok('PUT', '/api/settings', o);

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

test('the client files import as they are: own column names, time formats, duplicates skipped', async () => {
  const cust = await ok('POST', '/api/import/customers', { rows: [
    { Name: 'ABR CAFE AND BAKERS PRIVATE LIMITED', Number: 7799102072, 'Contact Person': 'KRISHNA', 'GOOGLE LOCATION': 'Cafe Niloufer Classic', 'DEL TIME': '4:00:00 PM' },
    { Name: 'BVM Energy & Residency Pvt Ltd (Oakwood)', Number: 9666787527, 'Contact Person': '-', 'GOOGLE LOCATION': 'Oakwood', 'DEL TIME': '18:00' }] });
  assert.equal(cust.created, 2);
  const c = all(app.db, 'SELECT * FROM customers ORDER BY id');
  assert.equal(c[0].delivery_time, '16:00'); assert.equal(c[0].phone, '7799102072'); assert.equal(c[1].contact_person, null);
  const it = await ok('POST', '/api/import/items', { rows: [
    { NAME: 'BROWN SUGAR', UOM: 'KGS', CATEGORY: 'FOOD/BAKERY' }, { NAME: 'DRY YEAST 500G', UOM: 'PCS', CATEGORY: 'FOOD/BAKERY' },
    { NAME: 'BOONDI', UOM: 'KGS', CATEGORY: 'FOOD/SNACKS' }, { NAME: 'BOONDI', UOM: 'KGS', CATEGORY: 'FOOD/SNACKS' }] });
  assert.equal(it.created, 3); assert.equal(it.skipped, 1);
  const items = all(app.db, 'SELECT * FROM items ORDER BY id');
  assert.deepEqual(items.map(i => i.unit), ['kg', 'pcs', 'kg']); assert.match(items[0].sku, /^SKU-0000\d$/);
  const bad = await call('POST', '/api/import/customers', { rows: [{ Name: 'X', 'DEL TIME': 'evening' }], dry_run: true });
  assert.equal(bad.data.errors.length, 1);
});

test('prices, HSN and customer details are filled in later with update imports', async () => {
  const r = await ok('POST', '/api/import/item_prices', { rows: [{ NAME: 'BROWN SUGAR', HSN: '17011490', GST: '5', Price: '60' }, { NAME: 'DRY YEAST 500G', HSN: '21021000', GST: '18', Price: '240' }, { NAME: 'BOONDI', HSN: '19059030', GST: '12', Price: '110' }] });
  assert.equal(r.created, 3);
  assert.equal((await call('POST', '/api/import/item_prices', { rows: [{ NAME: 'NO SUCH ITEM', Price: '1' }] })).data.errors.length, 1);
  await ok('POST', '/api/import/customer_details', { rows: [
    { Name: 'ABR CAFE AND BAKERS PRIVATE LIMITED', GSTIN: '36ABCDE1234F1Z5', Address: 'Niloufer, Hyderabad', Pincode: '500004', credit_days: '15', credit_limit: '5000' },
    { Name: 'BVM Energy & Residency Pvt Ltd (Oakwood)', GSTIN: '29ABCDE1234F1Z5', Address: 'Kapil, Bengaluru', Pincode: '560001' }] });
  const c = all(app.db, 'SELECT * FROM customers ORDER BY id'); cu.a = c[0].id; cu.b = c[1].id;
  assert.equal(c[1].state_code, '29');
  assert.equal((await call('PATCH', `/api/customers/${cu.a}`, { gstin: 'BAD' })).status, 400);
  for (const i of all(app.db, 'SELECT id,name FROM items')) id[i.name] = i.id;
});

test('company details are validated and secrets are never returned', async () => {
  assert.equal((await call('PUT', '/api/settings', { company_gstin: '123' })).status, 400);
  const s = await setS({ company_gstin: '36AABCS1234F1Z5', company_address: 'Godown road, Hyderabad', company_pincode: '500081', company_name: 'Sri Company', einvoice_enabled: 1, gsp_client_secret: 'topsecret' });
  assert.equal(s.gsp_client_secret, '********');
  assert.equal((await ok('GET', '/api/settings')).gsp_client_secret, '********');
  await setS({ gsp_client_secret: '********' });
  assert.equal(one(app.db, `SELECT value FROM settings WHERE key='gsp_client_secret'`).value, 'topsecret');
});

test('tax is split CGST and SGST inside the state and IGST outside, rounded to the rupee', async () => {
  const a = await ok('POST', '/api/invoices', { customer_id: cu.a, lines: [{ item_id: id['BROWN SUGAR'], qty: 10 }, { description: 'Special pack', hsn: '1006', qty: 3, rate: 33.33, gst_rate: 5, unit: 'kg' }] });
  let d = await ok('GET', '/api/invoices/' + a.id);
  assert.equal(d.supply, 'intra'); assert.equal(d.lines[0].taxable, 600); assert.equal(d.lines[0].cgst, 15); assert.equal(d.lines[0].sgst, 15);
  assert.equal(d.lines[1].taxable, 99.99); assert.equal(d.lines[1].cgst, 2.5);
  assert.equal(d.total, 735); assert.equal(d.round_off, 0.01); assert.equal(d.igst, 0);
  const b = await ok('POST', '/api/invoices', { customer_id: cu.b, lines: [{ item_id: id['BROWN SUGAR'], qty: 10 }] });
  d = await ok('GET', '/api/invoices/' + b.id);
  assert.equal(d.supply, 'inter'); assert.equal(d.igst, 30); assert.equal(d.cgst, 0); assert.equal(d.total, 630);
  assert.equal((await call('POST', '/api/invoices', { customer_id: cu.a, lines: [{ item_id: id['BROWN SUGAR'], qty: 0 }] })).status, 400);
});

test('an invoice cannot be issued with a missing price or missing customer data, and says why', async () => {
  const noPrice = await ok('POST', '/api/invoices', { customer_id: cu.a, lines: [{ description: 'Free sample', hsn: '1006', qty: 1, rate: 0, gst_rate: 5 }] });
  const r = await call('POST', `/api/invoices/${noPrice.id}/issue`, {});
  assert.equal(r.status, 422); assert.match(r.data.error, /No price for "Free sample"/);
  await ok('PATCH', `/api/customers/${cu.a}`, { pincode: '' });
  const inv = await ok('POST', '/api/invoices', { customer_id: cu.a, lines: [{ item_id: id['BROWN SUGAR'], qty: 1 }] });
  const r2 = await call('POST', `/api/invoices/${inv.id}/issue`, {});
  assert.equal(r2.status, 422); assert.match(r2.data.error, /pincode/);
  assert.ok((await ok('GET', '/api/invoices/' + inv.id)).problems.length > 0);
  await ok('PATCH', `/api/customers/${cu.a}`, { pincode: '500004' });
  for (const x of [noPrice.id, inv.id]) await ok('POST', `/api/invoices/${x}/cancel`, {});
  assert.equal(all(app.db, `SELECT * FROM invoices WHERE id IN (?,?)`, noPrice.id, inv.id).length, 0, 'drafts are simply deleted');
});

test('issuing numbers the invoice by financial year, creates the e-invoice, and the e-way bill needs a vehicle', async () => {
  const drafts = all(app.db, `SELECT id FROM invoices ORDER BY id`);
  const small = await ok('POST', `/api/invoices/${drafts[0].id}/issue`, {});
  assert.match(small.number, /^INV\/\d{4}\/00001$/); assert.match(small.einvoice, /^[0-9a-f]{64}$/); assert.equal(small.ewb, null);
  let d = await ok('GET', '/api/invoices/' + drafts[0].id);
  assert.equal(d.einv_status, 'done'); assert.equal(d.status, 'issued'); assert.ok(d.qr.startsWith('TEST-QR'), 'test mode is clearly marked');
  assert.equal((await call('PUT', '/api/invoices/' + drafts[0].id, { note: 'x' })).status, 409, 'issued invoices are not editable');
  assert.equal(one(app.db, `SELECT COUNT(*) n FROM gsp_log WHERE api='einvoice.generate'`).n, 1);

  const big = await ok('POST', '/api/invoices', { customer_id: cu.a, lines: [{ item_id: id['BROWN SUGAR'], qty: 900 }] });
  const issued = await ok('POST', `/api/invoices/${big.id}/issue`, {});
  assert.equal(issued.ewb, null); assert.match(issued.warnings.join(' '), /vehicle/);
  assert.equal((await call('POST', `/api/invoices/${big.id}/ewb`, { vehicle_no: '12' }, op)).status, 400);
  const e = await ok('POST', `/api/invoices/${big.id}/ewb`, { vehicle_no: 'ts 09 ab 1234', distance_km: 450 }, op);
  assert.match(e.ewb_no, /^\d{12}$/);
  d = await ok('GET', '/api/invoices/' + big.id);
  assert.equal(d.vehicle_no, 'TS09AB1234'); assert.equal(d.ewb_status, 'done');
  id.small = drafts[0].id; id.big = big.id;
});

test('credit notes reduce what the customer owes, and cannot return more than was sold', async () => {
  const d = await ok('GET', '/api/invoices/' + id.small), l = d.lines[0];
  const over = await call('POST', `/api/invoices/${id.small}/credit-note`, { reason: 'Return', lines: [{ line_id: l.id, qty: l.qty + 1 }] });
  assert.equal(over.status, 400);
  const n = await ok('POST', `/api/invoices/${id.small}/credit-note`, { reason: 'Damaged on delivery', lines: [{ line_id: l.id, qty: 2 }] });
  assert.match(n.number, /^CN\/\d{4}\/00001$/); assert.ok(n.einvoice);
  const after = await ok('GET', '/api/invoices/' + id.small);
  assert.equal(after.paid, 126); assert.equal(after.balance, d.total - 126); assert.equal(after.notes.length, 1);
  assert.equal((await call('POST', `/api/invoices/${id.small}/credit-note`, { reason: 'More', lines: [{ line_id: l.id, qty: 9 }] })).status, 400, 'only 8 are left to credit');
});

test('payments settle the oldest invoice first and extra money is kept as an advance', async () => {
  const before = (await ok('GET', '/api/outstanding')).find(x => x.id === cu.a);
  const p = await ok('POST', '/api/payments', { customer_id: cu.a, amount: 1000, mode: 'upi', ref: 'UTR1' });
  assert.equal(p.applied[0].amount, 609, 'the oldest invoice is cleared first'); assert.equal(p.applied[1].amount, 391, 'the rest goes to the next one');
  const small = await ok('GET', '/api/invoices/' + id.small);
  assert.equal(small.paid, small.total);
  assert.equal((await call('POST', '/api/payments', { customer_id: cu.a, invoice_id: id.big, amount: 99999999 })).status, 400);
  const rest = (await ok('GET', '/api/outstanding')).find(x => x.id === cu.a);
  assert.ok(rest.balance < before.balance);
  const full = await ok('POST', '/api/payments', { customer_id: cu.a, amount: rest.balance + 500 });
  assert.equal(full.advance, 500);
  const o = (await ok('GET', '/api/outstanding')).find(x => x.id === cu.a);
  assert.equal(o.balance, 0); assert.equal(o.advance, 500);
  assert.equal((await call('POST', `/api/invoices/${id.small}/cancel`, { reason: 'x y z' })).status, 409, 'paid invoices need a credit note');
});

test('GST report nets credit notes and groups by rate and HSN', async () => {
  const g = await ok('GET', '/api/gst-report');
  assert.equal(g.by_rate.length, 1); assert.equal(g.by_rate[0].rate, 5);
  const inv = all(app.db, `SELECT kind,taxable,cgst,sgst,igst FROM invoices WHERE status='issued'`);
  const net = inv.reduce((s, r) => s + (r.kind === 'credit' ? -1 : 1) * r.taxable, 0);
  assert.ok(Math.abs(g.taxable - net) < 0.011);
  assert.ok(g.by_hsn.some(h => h.hsn === '17011490'));
  const csv = await fetch(base + '/api/gst-report?format=csv', { headers: { Authorization: 'Bearer ' + admin } });
  assert.match(await csv.text(), /number,date,kind,customer/);
});

test('cancelling an invoice with an IRN also cancels the e-way bill', async () => {
  const x = await ok('POST', '/api/invoices', { customer_id: cu.b, lines: [{ item_id: id['BROWN SUGAR'], qty: 1000 }], vehicle_no: 'KA01AB1234', distance_km: 600 });
  const r = await ok('POST', `/api/invoices/${x.id}/issue`, { vehicle_no: 'KA01AB1234', distance_km: 600 });
  assert.ok(r.ewb);
  assert.equal((await call('POST', `/api/invoices/${x.id}/cancel`, {})).status, 400, 'a reason is required');
  await ok('POST', `/api/invoices/${x.id}/cancel`, { reason: 'Wrong customer' });
  const d = await ok('GET', '/api/invoices/' + x.id);
  assert.equal(d.status, 'cancelled'); assert.equal(d.einv_status, 'cancelled'); assert.equal(d.ewb_status, 'cancelled');
});

test('live GSP mode posts the government JSON, reads the reply, and recovers from failures', async () => {
  const seen = []; let fail = true;
  const gsp = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const body = JSON.parse(b); seen.push({ headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (body.Version) { if (fail) { res.statusCode = 400; return res.end(JSON.stringify({ ErrorMessage: 'Buyer GSTIN is invalid (2150)' })); } return res.end(JSON.stringify({ data: { Irn: 'a'.repeat(64), AckNo: 112010000000001, AckDt: '2026-11-28 10:00:00', SignedQRCode: 'eyJ.live' } })); }
    res.end(JSON.stringify({ ewayBillNo: 331000000001, validUpto: '2026-11-30 23:59:00' }));
  }); });
  await new Promise(r => gsp.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + gsp.address().port;
  await setS({ gsp_mode: 'live', gsp_provider: 'generic', gsp_einv_url: url, gsp_ewb_url: url, gsp_client_id: 'cid', gsp_client_secret: 'sec', gsp_user: 'api_user' });
  const x = await ok('POST', '/api/invoices', { customer_id: cu.a, lines: [{ item_id: id['BROWN SUGAR'], qty: 5 }] });
  const r = await ok('POST', `/api/invoices/${x.id}/issue`, {});
  assert.equal(r.einvoice, null); assert.match(r.warnings[0], /Buyer GSTIN is invalid/);
  let d = await ok('GET', '/api/invoices/' + x.id);
  assert.equal(d.status, 'issued'); assert.equal(d.einv_status, 'failed'); assert.match(d.einv_error, /2150/);
  const b = seen[0]; assert.equal(b.headers.client_id, 'cid'); assert.equal(b.body.Version, '1.1'); assert.equal(b.body.BuyerDtls.Gstin, '36ABCDE1234F1Z5'); assert.equal(b.body.DocDtls.Typ, 'INV'); assert.equal(b.body.ItemList[0].HsnCd, '17011490'); assert.equal(b.body.ItemList[0].Unit, 'KGS'); assert.equal(b.body.ValDtls.TotInvVal, d.total);
  fail = false;
  await ok('POST', `/api/invoices/${x.id}/einvoice`, {});
  d = await ok('GET', '/api/invoices/' + x.id);
  assert.equal(d.einv_status, 'done'); assert.equal(d.irn, 'a'.repeat(64)); assert.equal(d.ack_no, '112010000000001');
  const big = await ok('POST', '/api/invoices', { customer_id: cu.a, lines: [{ item_id: id['BROWN SUGAR'], qty: 900 }] });
  const rr = await ok('POST', `/api/invoices/${big.id}/issue`, { vehicle_no: 'TS09AB1234', distance_km: 20 });
  assert.equal(rr.ewb, '331000000001');
  const w = seen.find(s => s.body.supplyType); assert.equal(w.body.toGstin, '36ABCDE1234F1Z5'); assert.equal(w.body.vehicleNo, 'TS09AB1234'); assert.equal(w.body.itemList[0].cgstRate, 2.5);
  gsp.close(); gsp.closeAllConnections();
  const down = await ok('POST', '/api/invoices', { customer_id: cu.a, lines: [{ item_id: id['BROWN SUGAR'], qty: 2 }] });
  const rd = await ok('POST', `/api/invoices/${down.id}/issue`, {});
  assert.match(rd.warnings[0], /Could not reach the GSP/);
  await setS({ gsp_mode: 'test' });
  const log = await ok('GET', '/api/gsp-log'); assert.ok(log.length >= 4);
  assert.ok(!JSON.stringify(log).includes('sec"'), 'log does not hold the secret');
});

test('ClearTax provider: paste address and token, IRN with e-way bill, cancel, check', async () => {
  const seen = [];
  const ct = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const body = b ? JSON.parse(b) : null; seen.push({ m: req.method, u: req.url, h: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.headers['x-cleartax-auth-token'] !== 'tok123') { res.statusCode = 401; return res.end('{}'); }
    if (req.url.startsWith('/einv/v2/eInvoice/generate')) {
      const t = body[0].transaction;
      if (t.BuyerDtls.Gstin === '99BAD') return res.end(JSON.stringify([{ document_status: 'ERROR', govt_response: { Success: 'N', ErrorDetails: [{ error_code: '2150', error_message: 'Duplicate IRN' }] } }]));
      return res.end(JSON.stringify([{ document_status: 'IRN_GENERATED', govt_response: { Success: 'Y', Irn: 'c'.repeat(64), AckNo: 5001, AckDt: '2026-11-28 11:00:00', SignedQRCode: 'eyJ.ct', EwbNo: t.EwbDtls ? 771000000001 : undefined, EwbDt: '2026-11-28 11:00:00', EwbValidTill: '2026-11-29 23:59:00' } }]));
    }
    if (req.url === '/einv/v2/eInvoice/cancel') return res.end(JSON.stringify([{ document_status: 'IRN_CANCELLED' }]));
    if (req.url === '/einv/v2/eInvoice/ewaybill/cancel') return res.end(JSON.stringify({ ewbStatus: 'Cancelled' }));
    res.end('{}');
  }); });
  await new Promise(r => ct.listen(0, '127.0.0.1', r));
  const host = 'http://127.0.0.1:' + ct.address().port;
  await setS({ gsp_mode: 'live', gsp_provider: 'cleartax', gsp_host: host, gsp_token: 'wrong' });
  let c = await ok('POST', '/api/gsp/check', {}); assert.equal(c.ok, false); assert.match(c.message, /auth token/);
  await setS({ gsp_token: 'tok123' });
  c = await ok('POST', '/api/gsp/check', {}); assert.equal(c.ok, true);
  assert.ok(seen.some(s => s.u.includes('dryRun=true')));
  const x = await ok('POST', '/api/invoices', { customer_id: cu.a, lines: [{ item_id: id['BROWN SUGAR'], qty: 900 }] });
  const r = await ok('POST', `/api/invoices/${x.id}/issue`, { vehicle_no: 'TS09AB1234', distance_km: 20 });
  assert.equal(r.ewb, '771000000001');
  let d = await ok('GET', '/api/invoices/' + x.id);
  assert.equal(d.irn, 'c'.repeat(64)); assert.equal(d.einv_status, 'done'); assert.equal(d.ewb_status, 'done'); assert.equal(d.ewb_no, '771000000001');
  const g = seen.find(s => s.u === '/einv/v2/eInvoice/generate'); assert.equal(g.m, 'PUT'); assert.equal(g.h.gstin, '36AABCS1234F1Z5'); assert.equal(g.body[0].transaction.EwbDtls.VehNo, 'TS09AB1234');
  await ok('POST', `/api/invoices/${x.id}/cancel`, { reason: 'Wrong qty' });
  d = await ok('GET', '/api/invoices/' + x.id); assert.equal(d.status, 'cancelled');
  assert.ok(seen.some(s => s.u === '/einv/v2/eInvoice/cancel') && seen.some(s => s.u.endsWith('/ewaybill/cancel')));
  assert.equal((await ok('GET', '/api/settings')).gsp_token, '********');
  ct.close(); ct.closeAllConnections();
  await setS({ gsp_mode: 'test' });
});

/* ---------------- autopilot ---------------- */
const dispatched = (customer, item, qty) => {
  const so = run(app.db, `INSERT INTO so(number,customer_id,status,created_at,updated_at,dispatched_at) VALUES(?,?,?,?,?,?)`, 'SO-T' + Math.random().toString(36).slice(2, 7), customer, 'dispatched', new Date().toISOString(), new Date().toISOString(), new Date().toISOString()).lastInsertRowid;
  run(app.db, 'INSERT INTO so_lines(so_id,item_id,qty) VALUES(?,?,?)', so, item, qty);
  return so;
};

test('autopilot invoices a dispatched order by itself and logs why', async () => {
  const so = dispatched(cu.a, id['BOONDI'], 4);
  const msg = await app.autopilot(true);
  assert.match(msg, /invoices: 1/);
  const inv = one(app.db, 'SELECT * FROM invoices WHERE so_id=?', so);
  assert.equal(inv.status, 'issued'); assert.equal(inv.source, 'auto'); assert.equal(inv.total, 493); assert.equal(inv.einv_status, 'done');
  const d = all(app.db, `SELECT * FROM decisions WHERE kind='invoice'`).pop();
  assert.match(d.reason, /every check passed/); assert.equal(d.auto, 1);
  await app.autopilot(true);
  assert.equal(all(app.db, 'SELECT * FROM invoices WHERE so_id=?', so).length, 1, 'never invoices twice');
});

test('autopilot stops and asks when an invoice is above the automatic limit, then issues on approval', async () => {
  await setS({ ap_auto_amount_limit: 100 });
  const so = dispatched(cu.a, id['BROWN SUGAR'], 5);
  await app.autopilot(true);
  let inv = one(app.db, 'SELECT * FROM invoices WHERE so_id=?', so);
  assert.equal(inv.status, 'draft'); assert.match(inv.hold_reason, /above the automatic limit/);
  const dec = (await ok('GET', '/api/decisions?status=pending')).find(d => d.kind === 'invoice_review' && d.data.invoice_id === inv.id);
  assert.ok(dec);
  assert.equal((await call('POST', `/api/decisions/${dec.id}/approve`, {}, op)).status, 403, 'only a manager can answer');
  await ok('POST', `/api/decisions/${dec.id}/approve`, {});
  inv = one(app.db, 'SELECT * FROM invoices WHERE id=?', inv.id);
  assert.equal(inv.status, 'issued');
  assert.equal((await call('POST', `/api/decisions/${dec.id}/approve`, {})).status, 409);
  await setS({ ap_auto_amount_limit: 200000 });
});

test('autopilot holds an order that would take a customer over the credit limit', async () => {
  const so = ok('POST', '/api/orders', { customer_id: cu.a, lines: [{ item_id: id['BROWN SUGAR'], qty: 3 }] });
  const o = await so; await app.autopilot(true);
  const row = one(app.db, 'SELECT * FROM so WHERE id=?', o.id);
  assert.equal(row.hold, 1); assert.match(row.hold_reason, /credit limit/);
  const r = await call('POST', `/api/orders/${o.id}/dispatch`, {}); assert.equal(r.status, 409);
  const dec = (await ok('GET', '/api/decisions?status=pending')).find(d => d.kind === 'credit_hold');
  await ok('POST', `/api/decisions/${dec.id}/approve`, {});
  assert.equal(one(app.db, 'SELECT hold FROM so WHERE id=?', o.id).hold, 0);
  await app.autopilot(true);
  assert.equal(one(app.db, 'SELECT hold FROM so WHERE id=?', o.id).hold, 0, 'a released order is not held again');
});

test('delivery plan orders deliveries by each customer time and flags late ones', async () => {
  await ok('PATCH', `/api/customers/${cu.b}`, { delivery_time: '00:01' });
  const o = await ok('POST', '/api/orders', { customer_id: cu.b, lines: [{ item_id: id['BROWN SUGAR'], qty: 1 }] });
  const plan = await ok('GET', '/api/delivery-plan');
  const mine = plan.find(p => p.id === o.id); assert.equal(mine.state, 'late'); assert.equal(mine.delivery_time, '00:01');
  assert.ok(plan.indexOf(mine) < plan.length, 'listed');
  await app.autopilot(true);
  assert.ok(one(app.db, `SELECT 1 x FROM exceptions WHERE type='DELIVERY_AT_RISK' AND ref_id=?`, o.id));
  assert.equal((await call('PATCH', `/api/customers/${cu.b}`, { delivery_time: '25:00' })).status, 400);
});

test('reorder levels follow real sales, and payment reminders are written ready to send', async () => {
  for (let i = 0; i < 3; i++) { const so = dispatched(cu.b, id['DRY YEAST 500G'], 30); await ok('POST', `/api/orders/${so}/invoice`, {}); }
  for (const x of all(app.db, `SELECT id FROM invoices WHERE status='draft' AND kind='invoice'`)) await ok('POST', `/api/invoices/${x.id}/issue`, { vehicle_no: 'KA01AB1234' });
  const msg = await app.autopilot(true);
  assert.match(msg, /forecast/);
  const it = one(app.db, 'SELECT reorder_level FROM items WHERE id=?', id['DRY YEAST 500G']);
  assert.ok(it.reorder_level >= 1, 'level was set from sales: ' + it.reorder_level);
  const d = all(app.db, `SELECT * FROM decisions WHERE kind='reorder_level'`).pop();
  assert.match(d.reason, /sold .* in 30 days/);
  run(app.db, `UPDATE invoices SET due_date='2020-01-01' WHERE customer_id=? AND status='issued'`, cu.b);
  await app.autopilot(true);
  const rem = all(app.db, `SELECT * FROM decisions WHERE kind='collections'`).pop();
  assert.ok(rem); assert.match(JSON.parse(rem.data).message, /overdue/);
});

test('suggest mode proposes but never acts', async () => {
  await setS({ autopilot: 'suggest' });
  const so = dispatched(cu.b, id['BOONDI'], 2);
  await app.autopilot(true);
  const inv = one(app.db, 'SELECT * FROM invoices WHERE so_id=?', so);
  assert.equal(inv.status, 'draft');
  await setS({ autopilot: 'off' });
  assert.match(await app.autopilot(), /off/);
  await setS({ autopilot: 'auto' });
});
