'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');
const demo = require('../lib/demo');
const { one } = require('../lib/db');

test('sample catalogue is ready to use: website shows stock and a web order is allocated automatically', async () => {
  const app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  try {
    assert.equal(demo.seedAdmin(app.db, { password: 'VercelTest@2026' }).username, 'admin');
    assert.equal(demo.seedAdmin(app.db, { password: 'VercelTest@2026' }), null, 'admin is only created once');
    demo.seedLayout(app.db, { items: false }); assert.equal(demo.seedCatalog(app.db), 39); assert.equal(demo.seedCatalog(app.db), 0, 'catalogue is only loaded once');
    demo.setSetting(app.db, 'web_auto_approve', '1');
    const call = async (m, p, b, t) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, data: await r.json() }; };
    const reg = await call('POST', '/api/shop/register', { name: 'Test Buyer', phone: '9000000001', address: 'Road 1, Banjara Hills', password: 'Buyer@12345' });
    assert.equal(reg.data.user.approved, true);
    const cat = await call('GET', '/api/shop/catalog?q=maida', null, reg.data.token);
    assert.equal(cat.data.items[0].stock, 'in');
    assert.ok(cat.data.items[0].price > 0);
    const d = new Date(Date.now() + 2 * 864e5).toLocaleDateString('en-CA');
    const o = await call('POST', '/api/shop/orders', { lines: [{ item_id: cat.data.items[0].id, qty: 30 }], delivery_date: d, address: 'Road 1, Banjara Hills, Hyderabad' }, reg.data.token);
    assert.equal(o.status, 200);
    assert.equal(one(app.db, 'SELECT status,short FROM so WHERE id=?', o.data.id).status, 'allocated');
  } finally { app.server.closeAllConnections(); app.server.close(); }
});
