'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { open, tx, HttpError } = require('./lib/db');
const auth = require('./lib/auth');
const api = require('./lib/api');
const engine = require('./lib/engine');
const automation = require('./lib/automation');
const autopilot = require('./lib/autopilot');

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; media-src 'self'" };

function toCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const cell = v => { if (v == null) return ''; let s = String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return [cols.join(','), ...rows.map(r => cols.map(k => cell(r[k])).join(','))].join('\n');
}
function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', d => { n += d.length; if (n > limit) { reject(new HttpError(413, 'Request too large')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { const b = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(b && typeof b === 'object' ? b : {}); } catch { reject(new HttpError(400, 'Body must be valid JSON')); }
    });
    req.on('error', reject);
  });
}
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SEC, ...(res.req && res.req.headers['x-forwarded-proto'] === 'https' ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}), ...headers });
  res.end(body);
}
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });

function createApp({ dbFile = process.env.WMS_DB || path.join(__dirname, 'data', 'wms.db'), sweepEveryMs = 60000 } = {}) {
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = open(dbFile);
  const backupDir = dbFile === ':memory:' ? null : (process.env.WMS_BACKUP_DIR || path.join(path.dirname(dbFile), 'backups'));
  const mediaDir = process.env.WMS_MEDIA || (dbFile === ':memory:' ? path.join(require('node:os').tmpdir(), 'wms-media-' + process.pid) : path.join(path.dirname(dbFile), 'media'));
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/healthz') return json(res, 200, { ok: true });
      if (url.pathname.startsWith('/media/')) return serveMedia(url.pathname, res);
      if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res);
      const m = api.match(req.method, url.pathname);
      if (!m) throw new HttpError(404, 'Unknown endpoint');
      const { rt, params } = m;
      const hdr = req.headers;
      const token = (hdr.authorization || '').replace(/^Bearer /i, '') || null;
      const ctx = { db, mediaDir, params, query: Object.fromEntries(url.searchParams), now: Date.now(), ip: (process.env.TRUST_PROXY === '1' && String(hdr['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '', token, user: null, reader: null, body: {}, backupDir };
      if (rt.min) {
        const key = hdr['x-reader-key'];
        if (key && rt.readerKey) {
          ctx.reader = auth.readerFromKey(db, key);
          if (!ctx.reader) throw new HttpError(401, 'Reader key not recognised or reader switched off');
          ctx.user = { id: null, username: 'reader:' + ctx.reader.code, role: 'operator' };
        } else {
          ctx.user = auth.userFromToken(db, token);
          if (!ctx.user) throw new HttpError(401, 'Sign in required');
          if (auth.LEVEL[ctx.user.role] < auth.LEVEL[rt.min]) throw new HttpError(403, 'Your role cannot do this');
        }
      }
      if (req.method !== 'GET') ctx.body = await readBody(req);
      const out = rt.raw ? await rt.fn(ctx) : rt.write ? tx(db, () => rt.fn(ctx)) : rt.fn(ctx);
      if (rt.csv && ctx.query.format === 'csv' && Array.isArray(out)) {
        return send(res, 200, toCsv(out), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${rt.csv}-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' });
      }
      if (rt.write) { try { tx(db, () => require('./lib/pipeline').sync({ db, now: Date.now(), user_id: ctx.user && ctx.user.id || null })); } catch (e) { console.error('Pipeline sync failed:', e.message); } }
      json(res, 200, out);
    } catch (e) {
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      console.error('Unhandled error:', e);
      json(res, 500, { error: 'Something went wrong on the server' });
    }
  });
  function serveMedia(p, res) {
    const file = path.normalize(path.join(mediaDir, p.slice('/media/'.length)));
    if (!file.startsWith(mediaDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    send(res, 200, fs.readFileSync(file), { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=86400' });
  }
  function serveStatic(p, res) {
    const rel = p === '/' ? '/index.html' : p === '/scan' ? '/scan.html' : p === '/shop' || p === '/shop/' ? '/shop/index.html' : p;
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    send(res, 200, fs.readFileSync(file), { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  }
  let timer = null;
  if (sweepEveryMs) timer = setInterval(() => { try { automation.tick({ db, now: Date.now(), user_id: null, backupDir }); } catch (e) { console.error('Automation failed:', e.message); } }, sweepEveryMs).unref();
  let apTimer = null, apBusy = false;
  const runAutopilot = async (force = false) => { if (apBusy) return null; apBusy = true; try { return await autopilot.cycle({ db, now: Date.now(), user_id: null }, { force }); } catch (e) { console.error('Autopilot failed:', e.message); return null; } finally { apBusy = false; } };
  if (sweepEveryMs) apTimer = setInterval(runAutopilot, Math.min(sweepEveryMs, 30000));
  server.on('close', () => { if (apTimer) clearInterval(apTimer); if (timer) clearInterval(timer); try { db.close(); } catch (_) {} });
  return { server, db, autopilot: runAutopilot, tick: (force = []) => automation.tick({ db, now: Date.now(), user_id: null, backupDir }, { force }) };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { server, db } = createApp();
  if (!db.prepare('SELECT 1 x FROM users LIMIT 1').get()) console.log('No users yet. Create the first admin with: ADMIN_PASSWORD=<12+ chars> npm run seed');
  server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Sri WMS running on http://localhost:${port}  (handheld page: /scan)`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.close(() => process.exit(0)));
}
module.exports = { createApp };
