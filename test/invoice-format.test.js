'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const auth = require('../lib/auth');

let app, base, admin;
async function call(method, p, body) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + admin }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };

test.before(async () => {
  app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port;
  auth.createUser(app.db, { username: 'karishma', password: 'correct-horse-1', role: 'admin' });
  admin = (await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'karishma', password: 'correct-horse-1' }) })).json()).token;
});
test.after(() => { app.server.closeAllConnections(); app.server.close(); });

test('invoice number prefix and starting number carry on the client series, and the printed fields are available', async () => {
  await ok('PUT', '/api/settings', { company_name: 'Sri Company', company_gstin: '36ADPPA3070J1ZK', company_address: 'Begum Bazar', company_pincode: '500012', company_city: 'Hyderabad', bank_name: 'UNION BANK OF INDIA', bank_ifsc: 'UBIN0811033', pos_no: '4', invoice_prefix: 'BB', invoice_start_no: '162' });
  const cu = (await ok('POST', '/api/customers', { name: 'ANJALI HOTELS' })).id;
  await ok('PATCH', '/api/customers/' + cu, { address: 'Shamshabad', city: 'HYDERABAD', pincode: '501218' });
  const it = (await ok('POST', '/api/items', { sku: 'RAWA', name: 'SUJI RAWA - L', container_type: 'steel', unit: 'kg' })).id;
  await ok('PATCH', '/api/items/' + it, { hsn: '11010000', gst_rate: 0, sale_price: 36 });
  const a = (await ok('POST', '/api/invoices', { customer_id: cu, lines: [{ item_id: it, qty: 100 }] })).id;
  const r = await ok('POST', `/api/invoices/${a}/issue`, {});
  const now = new Date(), y = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1, fy = `${String(y).slice(2)}-${String(y + 1).slice(2)}`;
  assert.equal(r.number, `BB-${fy}-162`);
  const b = (await ok('POST', '/api/invoices', { customer_id: cu, lines: [{ item_id: it, qty: 1 }] })).id;
  assert.equal((await ok('POST', `/api/invoices/${b}/issue`, {})).number, `BB-${fy}-163`);
  const d = await ok('GET', '/api/invoices/' + a);
  assert.equal(d.created_by, 'karishma'); assert.equal(d.city, 'HYDERABAD'); assert.equal(d.total, 3600);
  assert.equal(d.company.bank_ifsc, 'UBIN0811033'); assert.equal(d.company.pos_no, '4'); assert.match(d.company.terms, /MSMED/); assert.match(d.company.certify, /warranted/);
  assert.equal((await call('PUT', '/api/settings', { invoice_prefix: 'bad prefix!' })).status, 400);
});
