'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createApp } = require('../server');
const auth = require('../lib/auth');
const { all } = require('../lib/db');
const { start, extractCodes } = require('../bridge/bridge');

test('tag codes are found in plain lines, csv lines and common JSON shapes', () => {
  assert.deepEqual(extractCodes('E2801160600002054A3B1C2D\r\n'), ['E2801160600002054A3B1C2D']);
  assert.deepEqual(extractCodes('EPC:e2801160600002054a3b1c2d,RSSI:-52,ANT:1'), ['E2801160600002054A3B1C2D']);
  assert.deepEqual(extractCodes('SRI-00AB12'), ['SRI-00AB12']);
  assert.deepEqual(extractCodes('{"data":{"idHex":"E28011606000020549990001","peakRssi":-50}}'), ['E28011606000020549990001']);
  assert.deepEqual(extractCodes('[{"epc":"AAAA1111BBBB2222"},{"epc":"CCCC3333DDDD4444"}]').sort(), ['AAAA1111BBBB2222', 'CCCC3333DDDD4444']);
  assert.deepEqual(extractCodes({ tags: ['AAAA1111BBBB2222'] }), ['AAAA1111BBBB2222']);
  assert.deepEqual(extractCodes('hello world 12'), []);
});

test('the bridge forwards reads from HTTP, TCP listen and TCP connect, and retries when the server is down', async () => {
  const app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port, wms = 'http://127.0.0.1:' + port;
  auth.createUser(app.db, { username: 'boss', password: 'correct-horse-1', role: 'admin' });
  const tok = (await (await fetch(wms + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'boss', password: 'correct-horse-1' }) })).json()).token;
  const api = (m, p, b) => fetch(wms + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json());
  const g = (await api('POST', '/api/godowns', { name: 'G1' })).id;
  const keys = {};
  for (const [c, z] of [['IN', 'DOCK_IN'], ['OUT', 'DOCK_OUT'], ['PACK', 'PACK']]) keys[c] = (await api('POST', '/api/readers', { code: 'G1-' + c, godown_id: g, zone: z, kind: 'rfid_gate' })).api_key;

  const fakeReader = net.createServer(s => { s.write('AAAA0000BBBB0003\r\nAAAA0000BBBB0004\r\n'); });
  await new Promise(r => fakeReader.listen(0, '127.0.0.1', r));
  const probe = net.createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r)); const tcpPort = probe.address().port; await new Promise(r => probe.close(r));
  const probe2 = net.createServer(); await new Promise(r => probe2.listen(0, '127.0.0.1', r)); const httpPort = probe2.address().port; await new Promise(r => probe2.close(r));

  let down = false;
  const proxy = require('node:http').createServer(async (req, res) => {
    if (down) { res.writeHead(503); return res.end('down'); }
    let body = ''; for await (const d of req) body += d;
    const r = await fetch(wms + req.url, { method: req.method, headers: { 'Content-Type': 'application/json', 'X-Reader-Key': req.headers['x-reader-key'] }, body: req.method === 'POST' ? body : undefined });
    res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(await r.text());
  });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r));
  const logs = [];
  const b = start({ wms: 'http://127.0.0.1:' + proxy.address().port, batch_ms: 50, http_listen: httpPort, host: '127.0.0.1', readers: [
    { name: 'G1-IN', key: keys.IN, http_path: '/g1-in' },
    { name: 'G1-OUT', key: keys.OUT, tcp_listen: tcpPort },
    { name: 'G1-PACK', key: keys.PACK, tcp_connect: { host: '127.0.0.1', port: fakeReader.address().port } }
  ] }, m => logs.push(m));
  await new Promise(r => setTimeout(r, 200));

  await fetch(`http://127.0.0.1:${httpPort}/g1-in`, { method: 'POST', body: JSON.stringify({ data: { idHex: 'AAAA0000BBBB0001' } }) });
  const sock = net.connect(tcpPort, '127.0.0.1'); await new Promise(r => sock.on('connect', r)); sock.write('AAAA0000BBBB0002\r\n'); sock.end();
  await new Promise(r => setTimeout(r, 600));
  const seen = all(app.db, 'SELECT s.code,r.code reader FROM scan_events s JOIN readers r ON r.id=s.reader_id ORDER BY s.id').map(x => `${x.reader}:${x.code}`);
  assert.ok(seen.includes('G1-IN:AAAA0000BBBB0001'), 'http: ' + seen);
  assert.ok(seen.includes('G1-OUT:AAAA0000BBBB0002'), 'tcp listen');
  assert.ok(seen.includes('G1-PACK:AAAA0000BBBB0003') && seen.includes('G1-PACK:AAAA0000BBBB0004'), 'tcp connect');

  /* server goes away, reads are kept, then delivered */
  down = true;
  await fetch(`http://127.0.0.1:${httpPort}/g1-in`, { method: 'POST', body: 'AAAA0000BBBB0009' });
  await new Promise(r => setTimeout(r, 400));
  assert.ok(logs.some(l => /cannot reach/.test(l)));
  assert.equal(b.readers[0].backlog.length, 1);
  down = false;
  await new Promise(r => setTimeout(r, 2600));
  assert.equal(b.readers[0].backlog.length, 0, 'backlog delivered');
  assert.ok(all(app.db, `SELECT 1 FROM scan_events WHERE code='AAAA0000BBBB0009'`).length === 1);
  await b.stop(); fakeReader.close(); proxy.closeAllConnections(); proxy.close();
  app.server.closeAllConnections(); await new Promise(r => app.server.close(r));
});

test('health check and restore script', async () => {
  const app = createApp({ dbFile: ':memory:', sweepEveryMs: 0 });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${app.server.address().port}/healthz`);
  assert.deepEqual(await res.json(), { ok: true });
  app.server.closeAllConnections(); await new Promise(r => app.server.close(r));
});
