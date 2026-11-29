#!/usr/bin/env node
'use strict';
/* Reader bridge: takes tag reads from RFID readers and forwards them to Sri WMS.
   No packages needed. Supports, per reader:
     http_path    the reader (or its software) POSTs tag reads to this bridge
     tcp_listen   the reader connects to this bridge and sends one tag per line
     tcp_connect  this bridge connects to the reader and reads one tag per line
   Run:  node bridge/bridge.js bridge/config.json */
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');

const ID_KEYS = new Set(['epc', 'epchex', 'epc_hex', 'tagid', 'tag_id', 'idhex', 'id_hex', 'tag', 'uid', 'rfid', 'tagidhex']);
const CODE = /^[A-Z0-9][A-Z0-9._:-]{3,63}$/;

/* Pull tag codes out of whatever the reader sent: plain lines, CSV-like lines, or JSON of many shapes. */
function extractCodes(input) {
  const out = new Set();
  const add = v => { const s = String(v == null ? '' : v).trim().toUpperCase().replace(/^0X/, ''); if (CODE.test(s)) out.add(s); };
  const walk = (v, depth = 0) => {
    if (depth > 6 || v == null) return;
    if (Array.isArray(v)) return v.forEach(x => (typeof x === 'string' ? add(x) : walk(x, depth + 1)));
    if (typeof v === 'object') { for (const [k, x] of Object.entries(v)) { if (ID_KEYS.has(k.toLowerCase()) && (typeof x === 'string' || typeof x === 'number')) add(x); else walk(x, depth + 1); } }
  };
  if (typeof input === 'object' && input !== null) { walk(input); return [...out]; }
  const text = String(input || '').trim();
  if (!text) return [];
  if (text[0] === '{' || text[0] === '[') { try { walk(JSON.parse(text)); return [...out]; } catch (e) { /* fall through to lines */ } }
  for (const line of text.split(/\r?\n/)) {
    const toks = line.split(/[,;\t ]+/).map(t => t.replace(/^(epc|tag|id)[:=]/i, '')).filter(Boolean);
    const pick = toks.find(t => /^[0-9A-F]{8,64}$/i.test(t)) || toks.find(t => /^SRI-/i.test(t)) || (toks.length === 1 ? toks[0] : null);
    if (pick) add(pick);
  }
  return [...out];
}

function start(cfg, log = console.log) {
  const wms = String(cfg.wms || 'http://localhost:3000').replace(/\/$/, '');
  const batchMs = cfg.batch_ms || 300;
  const servers = [], sockets = new Set(), timers = [];
  const readers = (cfg.readers || []).map(r => ({ ...r, buf: new Set(), backlog: [], sending: false, sent: 0 }));

  async function flush(r) {
    if (r.sending) return;
    const fresh = [...r.buf]; r.buf.clear();
    r.backlog.push(...fresh);
    if (!r.backlog.length) return;
    r.sending = true;
    const batch = r.backlog.slice(0, 1000);
    try {
      const res = await fetch(wms + '/api/scan', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Key': r.key }, body: JSON.stringify({ codes: batch }), signal: AbortSignal.timeout(8000) });
      if (res.status >= 400 && res.status < 500) { const t = await res.text(); log(`[${r.name}] rejected (${res.status}): ${t.slice(0, 160)}. Dropping ${batch.length} read(s).`); r.backlog.splice(0, batch.length); }
      else if (!res.ok) throw new Error('server error ' + res.status);
      else { const j = await res.json(); r.backlog.splice(0, batch.length); r.sent += batch.length; if (j.alarm) log(`[${r.name}] ALARM: ${j.summary.rejected || 0} rejected, ${j.summary.unknown || 0} unknown`); }
    } catch (e) {
      log(`[${r.name}] cannot reach Sri WMS (${e.message}). Keeping ${r.backlog.length} read(s) to retry.`);
      if (r.backlog.length > 20000) r.backlog.splice(0, r.backlog.length - 20000);
    } finally { r.sending = false; }
    if (r.backlog.length && !r.retry) { r.retry = setTimeout(() => { r.retry = null; flush(r); }, 2000); r.retry.unref?.(); }
  }
  const push = (r, codes) => { for (const c of codes) r.buf.add(c); };
  for (const r of readers) { const t = setInterval(() => flush(r), batchMs); t.unref?.(); timers.push(t); }

  /* http listener, one path per reader */
  const byPath = new Map(readers.filter(r => r.http_path).map(r => [r.http_path, r]));
  if (byPath.size) {
    const srv = http.createServer((req, res) => {
      const r = byPath.get(new URL(req.url, 'http://x').pathname);
      if (!r) { res.writeHead(404); return res.end('unknown path'); }
      if (req.method === 'GET') { res.writeHead(200); return res.end('ok'); }
      let body = '', n = 0;
      req.on('data', d => { n += d.length; if (n > 2e6) req.destroy(); else body += d; });
      req.on('end', () => { const codes = extractCodes(body); push(r, codes); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ accepted: codes.length })); });
    });
    srv.listen(cfg.http_listen || 4000, cfg.host || '0.0.0.0', () => log(`HTTP listener on port ${srv.address().port}`));
    servers.push(srv);
  }
  const lineReader = (r, sock) => {
    sockets.add(sock); sock.setEncoding('utf8'); let rest = '';
    sock.on('data', d => { rest += d; const parts = rest.split(/\r?\n/); rest = parts.pop(); for (const p of parts) push(r, extractCodes(p)); if (rest.length > 4096) rest = ''; });
    sock.on('close', () => sockets.delete(sock)); sock.on('error', () => {});
  };
  for (const r of readers) {
    if (r.tcp_listen) { const srv = net.createServer(s => lineReader(r, s)); srv.listen(r.tcp_listen, cfg.host || '0.0.0.0', () => log(`[${r.name}] waiting for the reader on TCP port ${srv.address().port}`)); servers.push(srv); }
    if (r.tcp_connect) {
      let stopped = false;
      const connect = () => {
        if (stopped) return;
        const s = net.connect(r.tcp_connect.port, r.tcp_connect.host);
        s.on('connect', () => { log(`[${r.name}] connected to reader ${r.tcp_connect.host}:${r.tcp_connect.port}`); lineReader(r, s); });
        s.on('close', () => { if (!stopped) { const t = setTimeout(connect, 3000); t.unref?.(); timers.push(t); } });
        s.on('error', () => {}); sockets.add(s);
      };
      connect();
      servers.push({ close: cb => { stopped = true; if (cb) cb(); } });
    }
  }
  return {
    readers,
    async stop() { for (const t of timers) clearInterval(t); for (const s of sockets) s.destroy(); await Promise.all(servers.map(s => new Promise(res => { if (s.closeAllConnections) s.closeAllConnections(); s.close(() => res()); }))); },
    async flushAll() { for (const r of readers) { await flush(r); } }
  };
}

if (require.main === module) {
  const file = process.argv[2] || 'bridge/config.json';
  if (!fs.existsSync(file)) { console.error(`Config file not found: ${file}\nCopy bridge/config.example.json to ${file} and fill it in.`); process.exit(1); }
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const stamp = (...a) => console.log(new Date().toISOString(), ...a);
  start(cfg, stamp);
  stamp(`Bridge running. Sending to ${cfg.wms}`);
}
module.exports = { start, extractCodes };
