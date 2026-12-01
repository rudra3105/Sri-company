'use strict';
/* Customer website: catalogue, customer accounts and cash-on-delivery orders.
   Orders land in the same "so" table as orders typed by staff, so allocation, picking, dispatch, invoice and e-invoice all work as usual. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { one, all, run, settings, nextNo, HttpError, sha256 } = require('./db');
const auth = require('./auth');
const B = require('./billing');
const E = require('./engine');

const bad = (m, s = 400) => { throw new HttpError(s, m); };
const SESSION_MS = 30 * 24 * 3600 * 1000;
const hits = new Map();
function limit(key, max, ms, msg) {
  const now = Date.now(), rec = hits.get(key) || { n: 0, t: now };
  if (now - rec.t > ms) { rec.n = 0; rec.t = now; }
  if (++rec.n > max) throw new HttpError(429, msg || 'Too many tries. Please wait a few minutes.');
  hits.set(key, rec);
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v.t > ms) hits.delete(k);
}
const phoneOf = v => String(v || '').replace(/\D/g, '').slice(-10);
/* The client's item names are in capitals; the website shows them in normal case. Words with digits (1KG, 100G) stay as typed. */
const SMALL = new Set(['of', 'in', 'to', 'or', 'on', 'no', 'at', 'by', 'a', 'an', 'as', 'is', 'it', 'with', 'and']);
const pretty = n => { n = String(n || ''); return n === n.toUpperCase() ? n.toLowerCase().replace(/[a-z0-9]+/g, w => /\d/.test(w) || (w.length <= 2 && !SMALL.has(w)) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)) : n; };
const catOf = c => { const p = String(c || '').split('/').map(s => s.trim()).filter(s => s && s !== '-'); return (p[p.length - 1] || 'Other').toLowerCase().replace(/^\w/, m => m.toUpperCase()); };
const txt = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/* ---------- accounts ---------- */
function webUser(db, token) {
  if (!token) return null;
  const s = one(db, 'SELECT * FROM web_sessions WHERE token_hash=? AND expires_at>?', sha256(token), Date.now());
  return s ? one(db, 'SELECT * FROM web_users WHERE id=?', s.web_user_id) || null : null;
}
const need = (db, token) => webUser(db, token) || bad('Please sign in', 401);
const active = wu => !!wu && wu.status === 'active' && !!wu.customer_id;
const me = wu => ({ id: wu.id, name: wu.name, business: wu.business, phone: wu.phone, email: wu.email, gstin: wu.gstin, address: wu.address, city: wu.city, pincode: wu.pincode, status: wu.status, approved: active(wu) });
function session(db, wu) {
  const token = crypto.randomBytes(32).toString('hex');
  run(db, 'INSERT INTO web_sessions(token_hash,web_user_id,expires_at) VALUES(?,?,?)', sha256(token), wu.id, Date.now() + SESSION_MS);
  run(db, 'DELETE FROM web_sessions WHERE expires_at<?', Date.now());
  return token;
}
function customerFor(db, wu) {
  const same = one(db, `SELECT id FROM customers WHERE substr(replace(replace(phone,' ',''),'+',''),-10)=?`, wu.phone);
  if (same) return same.id;
  let name = (wu.business || wu.name).slice(0, 100);
  if (one(db, 'SELECT 1 x FROM customers WHERE lower(name)=lower(?)', name)) name += ' (' + wu.phone.slice(-4) + ')';
  const id = run(db, 'INSERT INTO customers(name,phone,address) VALUES(?,?,?)', name, wu.phone, wu.address || null).lastInsertRowid;
  run(db, 'UPDATE customers SET city=?,pincode=?,contact_person=?,gstin=?,state_code=? WHERE id=?', wu.city || null, wu.pincode || null, wu.name, wu.gstin || null, wu.gstin ? wu.gstin.slice(0, 2) : null, id);
  return id;
}
function register(ctx) {
  const db = ctx.db, b = ctx.body, S = settings(db);
  limit('reg|' + ctx.ip, 8, 3600e3, 'Too many sign-ups from this device. Please try later or call us.');
  const phone = phoneOf(b.phone);
  if (!/^[6-9]\d{9}$/.test(phone)) bad('Enter a 10 digit mobile number');
  const name = txt(b.name, 80); if (name.length < 2) bad('Enter your name');
  if (typeof b.password !== 'string' || b.password.length < 8) bad('Password must be at least 8 characters');
  const gstin = txt(b.gstin, 15).toUpperCase(); if (gstin && !GSTIN.test(gstin)) bad('GSTIN is not in the correct format');
  const address = txt(b.address, 300), pincode = txt(b.pincode, 6);
  if (pincode && !/^\d{6}$/.test(pincode)) bad('Pincode must be 6 digits');
  if (one(db, 'SELECT 1 x FROM web_users WHERE phone=?', phone)) bad('This mobile number already has an account. Please sign in.', 409);
  const { salt, hash } = auth.hashPassword(b.password);
  const id = run(db, 'INSERT INTO web_users(phone,name,business,email,gstin,address,city,pincode,salt,hash,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', phone, name, txt(b.business, 100) || null, txt(b.email, 100) || null, gstin || null, address || null, txt(b.city, 60) || null, pincode || null, salt, hash, new Date(ctx.now).toISOString()).lastInsertRowid;
  let wu = one(db, 'SELECT * FROM web_users WHERE id=?', id);
  if (S.web_auto_approve) { run(db, `UPDATE web_users SET status='active',customer_id=? WHERE id=?`, customerFor(db, wu), id); wu = one(db, 'SELECT * FROM web_users WHERE id=?', id); }
  return { token: session(db, wu), user: me(wu) };
}
function login(ctx) {
  const db = ctx.db, phone = phoneOf(ctx.body.phone);
  limit('login|' + ctx.ip + '|' + phone, 10, 300e3, 'Too many attempts. Try again in a few minutes.');
  const wu = one(db, 'SELECT * FROM web_users WHERE phone=?', phone);
  if (!wu || wu.status === 'blocked' || !auth.checkPassword(String(ctx.body.password || ''), wu.salt, wu.hash)) throw new HttpError(401, 'Wrong mobile number or password');
  run(db, 'UPDATE web_users SET last_login=? WHERE id=?', new Date(ctx.now).toISOString(), wu.id);
  return { token: session(db, wu), user: me(wu) };
}
function logout(ctx) { run(ctx.db, 'DELETE FROM web_sessions WHERE token_hash=?', sha256(ctx.token || '')); return { ok: true }; }
function updateMe(ctx) {
  const wu = need(ctx.db, ctx.token), b = ctx.body, pin = txt(b.pincode, 6);
  if (pin && !/^\d{6}$/.test(pin)) bad('Pincode must be 6 digits');
  const g = txt(b.gstin, 15).toUpperCase(); if (g && !GSTIN.test(g)) bad('GSTIN is not in the correct format');
  run(ctx.db, 'UPDATE web_users SET name=?,business=?,email=?,gstin=?,address=?,city=?,pincode=? WHERE id=?', txt(b.name, 80) || wu.name, txt(b.business, 100) || null, txt(b.email, 100) || null, g || null, txt(b.address, 300) || null, txt(b.city, 60) || null, pin || null, wu.id);
  return me(one(ctx.db, 'SELECT * FROM web_users WHERE id=?', wu.id));
}
function changePassword(ctx) {
  const wu = need(ctx.db, ctx.token), b = ctx.body;
  if (!auth.checkPassword(String(b.old || ''), wu.salt, wu.hash)) bad('Your current password is not right', 401);
  if (typeof b.password !== 'string' || b.password.length < 8) bad('New password must be at least 8 characters');
  const { salt, hash } = auth.hashPassword(b.password);
  run(ctx.db, 'UPDATE web_users SET salt=?,hash=? WHERE id=?', salt, hash, wu.id);
  return { ok: true };
}

/* ---------- catalogue ---------- */
const canPrice = (S, wu) => !!S.web_prices_public || active(wu);
function info(db) {
  const S = settings(db);
  return { name: S.company_name, phone: S.company_phone, email: S.company_email, address: S.company_address, city: S.company_city, tagline: S.web_tagline, enabled: !!S.web_enabled, cod_note: S.web_cod_note, min_order: S.web_min_order, lead_days: S.web_lead_days, days_ahead: S.web_days_ahead, prices_public: !!S.web_prices_public };
}
function decorate(db, rows, wu, S) {
  const priced = canPrice(S, wu), counts = {};
  if (rows.length) for (const r of all(db, `SELECT item_id,COUNT(*) n FROM containers WHERE status='in_stock' AND item_id IN (${rows.map(() => '?').join(',')}) GROUP BY item_id`, ...rows.map(r => r.id))) counts[r.item_id] = r.n;
  return rows.map(r => {
    const out = { id: r.id, name: pretty(r.name), unit: r.unit, cat: catOf(r.category), brand: r.brand || null, desc: r.web_desc || null, image: r.image ? '/media/items/' + r.image : null, stock: !counts[r.id] ? 'out' : counts[r.id] <= 2 ? 'low' : 'in' };
    if (priced) {
      const p = active(wu) ? B.priceFor(db, wu.customer_id, r) : { rate: r.sale_price || 0, discount_pct: 0 };
      out.price = Math.round(p.rate * (1 - (p.discount_pct || 0) / 100) * 100) / 100; out.gst = r.gst_rate ?? S.default_gst_rate;
    }
    return out;
  });
}
const COLS = 'id,name,unit,category,brand,sale_price,gst_rate,image,web_desc';
function catalog(db, q, wu) {
  const S = settings(db), all0 = all(db, `SELECT ${COLS} FROM items WHERE active=1 AND web_visible=1 AND (sale_price>0 OR id IN (SELECT item_id FROM price_list)) ORDER BY name`).map(r => ({ ...r, cat: catOf(r.category) })).sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name));
  const cats = {}; for (const r of all0) cats[r.cat] = (cats[r.cat] || 0) + 1;
  if (q.ids) { const ids = String(q.ids).split(',').map(Number).filter(Number.isInteger).slice(0, 60); return { total: ids.length, items: decorate(db, all0.filter(r => ids.includes(r.id)), wu, S), prices: canPrice(S, wu) }; }
  const terms = String(q.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  let rows = all0.filter(r => (!q.cat || r.cat === q.cat) && terms.every(t => (r.name + ' ' + (r.brand || '')).toLowerCase().includes(t)));
  const size = Math.min(60, Math.max(1, Number(q.size) || 24)), page = Math.max(1, Number(q.page) || 1), total = rows.length;
  rows = rows.slice((page - 1) * size, page * size);
  return { total, page, size, more: page * size < total, categories: Object.entries(cats).sort((a, b) => a[0].localeCompare(b[0])).map(([name, n]) => ({ name, n })), items: decorate(db, rows, wu, S), prices: canPrice(S, wu) };
}
function frequent(db, wu) {
  if (!active(wu)) return [];
  const rows = all(db, `SELECT i.${COLS.split(',').join(',i.')},COUNT(*) n FROM so_lines l JOIN so s ON s.id=l.so_id JOIN items i ON i.id=l.item_id WHERE s.customer_id=? AND s.status!='cancelled' AND i.active=1 AND i.web_visible=1 GROUP BY i.id ORDER BY n DESC,i.name LIMIT 12`, wu.customer_id);
  return decorate(db, rows, wu, settings(db));
}

/* ---------- orders ---------- */
const stage = s => s === 'cancelled' ? 'cancelled' : s === 'dispatched' ? 'dispatched' : ['allocated', 'picking', 'packed', 'loading'].includes(s) ? 'preparing' : 'placed';
function createOrder(ctx) {
  const db = ctx.db, b = ctx.body, S = settings(db), wu = need(db, ctx.token);
  if (!S.web_enabled) bad('Online ordering is paused right now. Please call us.', 503);
  if (!active(wu)) bad('Your account is waiting for approval. We will confirm shortly.', 403);
  limit('order|' + wu.id, 30, 3600e3, 'Too many orders in a short time. Please call us.');
  if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 60) bad('Add 1 to 60 items to your cart');
  const merged = new Map();
  for (const l of b.lines) {
    const id = Number(l.item_id), q = Number(l.qty);
    if (!Number.isInteger(id) || !(q > 0) || q > 100000) bad('Check the quantities in your cart');
    merged.set(id, (merged.get(id) || 0) + q);
  }
  const items = [...merged].map(([id, qty]) => { const it = one(db, 'SELECT * FROM items WHERE id=? AND active=1 AND web_visible=1', id); if (!it) bad('An item in your cart is no longer available. Please refresh.'); return { it, qty }; });
  const today = B.day(ctx.now), date = String(b.delivery_date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) bad('Choose a delivery date');
  if (date < B.addDays(today, S.web_lead_days) || date > B.addDays(today, S.web_days_ahead)) bad('Choose a delivery date between ' + B.addDays(today, S.web_lead_days) + ' and ' + B.addDays(today, S.web_days_ahead));
  const slot = ['morning', 'afternoon', 'evening'].includes(b.slot) ? b.slot : null;
  const address = txt(b.address || wu.address, 300); if (address.length < 8) bad('Enter the delivery address');
  let est = 0, allPriced = true;
  for (const x of items) { const p = B.priceFor(db, wu.customer_id, x.it), rate = p.rate * (1 - (p.discount_pct || 0) / 100); if (!(rate > 0)) allPriced = false; est += rate * x.qty * (1 + (x.it.gst_rate ?? S.default_gst_rate) / 100); }
  est = Math.round(est * 100) / 100;
  if (S.web_min_order > 0 && allPriced && est < S.web_min_order) bad(`The minimum order is ₹${S.web_min_order}. Your cart is ₹${Math.round(est)}.`);
  const t = new Date(ctx.now).toISOString(), number = nextNo(db, 'SO', 'SO-');
  const id = run(db, `INSERT INTO so(number,customer_id,note,delivery_date,created_at,updated_at,source,payment_method,web_user_id,ship_address,delivery_slot,customer_note,est_total) VALUES(?,?,?,?,?,?,'web','cod',?,?,?,?,?)`, number, wu.customer_id, txt(b.note, 200) || null, date, t, t, wu.id, address, slot, txt(b.note, 300) || null, allPriced ? est : null).lastInsertRowid;
  for (const x of items) run(db, 'INSERT INTO so_lines(so_id,item_id,qty,req_qty) VALUES(?,?,?,?)', id, x.it.id, x.it.unit_qty > 0 ? Math.max(1, Math.ceil(x.qty / x.it.unit_qty)) : Math.max(1, Math.ceil(x.qty)), x.qty);
  if (S.auto_allocate) E.allocateOrder({ db, now: ctx.now, user_id: null }, id);
  return { id, number, delivery_date: date, est_total: allPriced ? est : null };
}
function myOrders(ctx) {
  const wu = need(ctx.db, ctx.token); if (!active(wu)) return [];
  return all(ctx.db, `SELECT s.id,s.number,s.status,s.created_at,s.delivery_date,s.delivery_slot,s.source,s.est_total,(SELECT COUNT(*) FROM so_lines WHERE so_id=s.id) n,(SELECT total FROM invoices WHERE so_id=s.id AND kind='invoice' AND status='issued' ORDER BY id DESC LIMIT 1) invoice_total FROM so s WHERE s.customer_id=? ORDER BY s.id DESC LIMIT 100`, wu.customer_id).map(o => ({ ...o, stage: stage(o.status), total: o.invoice_total ?? o.est_total, status: undefined }));
}
function myOrder(ctx, id) {
  const db = ctx.db, wu = need(db, ctx.token), o = one(db, 'SELECT * FROM so WHERE id=? AND customer_id=?', id, wu.customer_id);
  if (!o) bad('Order not found', 404);
  const inv = one(db, `SELECT id,number,total,paid,status FROM invoices WHERE so_id=? AND kind='invoice' AND status='issued' ORDER BY id DESC LIMIT 1`, id), S = settings(db);
  const invLines = inv ? all(db, 'SELECT item_id,rate,qty,total FROM invoice_lines WHERE invoice_id=?', inv.id) : [];
  const lines = all(db, 'SELECT l.item_id,l.qty,l.req_qty,i.name,i.unit,i.unit_qty,i.sale_price,i.gst_rate,i.image,i.category FROM so_lines l JOIN items i ON i.id=l.item_id WHERE l.so_id=?', id).map(l => {
    const q = l.req_qty || (l.unit_qty > 0 ? l.qty * l.unit_qty : l.qty), il = invLines.find(x => x.item_id === l.item_id), p = B.priceFor(db, wu.customer_id, { id: l.item_id, sale_price: l.sale_price });
    return { item_id: l.item_id, name: pretty(l.name), unit: l.unit, qty: il ? il.qty : q, rate: il ? il.rate : p.rate || null, amount: il ? il.total : null, image: l.image ? '/media/items/' + l.image : null, cat: catOf(l.category) };
  });
  return { id: o.id, number: o.number, stage: stage(o.status), created_at: o.created_at, delivery_date: o.delivery_date, delivery_slot: o.delivery_slot, address: o.ship_address, note: o.customer_note, payment: 'Cash on delivery', source: o.source, est_total: o.est_total, invoice: inv ? { number: inv.number, total: inv.total, paid: inv.paid >= inv.total - 0.005 } : null, lines, can_cancel: ['placed', 'preparing'].includes(stage(o.status)), cod_note: S.web_cod_note };
}
function cancelMine(ctx, id) {
  const wu = need(ctx.db, ctx.token), o = one(ctx.db, 'SELECT * FROM so WHERE id=? AND customer_id=?', id, wu.customer_id);
  if (!o) bad('Order not found', 404);
  if (!['placed', 'preparing'].includes(stage(o.status))) bad('This order has already left our godown. Please call us.', 409);
  E.cancelOrder({ db: ctx.db, now: ctx.now, user_id: null }, id);
  return { ok: true };
}

/* ---------- staff side ---------- */
const users = db => all(db, `SELECT w.id,w.phone,w.name,w.business,w.email,w.gstin,w.address,w.city,w.pincode,w.status,w.customer_id,w.created_at,w.last_login,c.name customer,(SELECT COUNT(*) FROM so WHERE web_user_id=w.id) orders FROM web_users w LEFT JOIN customers c ON c.id=w.customer_id ORDER BY (w.status='pending') DESC,w.id DESC`);
function approve(db, id, customer_id) {
  const wu = one(db, 'SELECT * FROM web_users WHERE id=?', id); if (!wu) bad('Website customer not found', 404);
  let cid = customer_id ? Number(customer_id) : customerFor(db, wu);
  if (!one(db, 'SELECT 1 x FROM customers WHERE id=?', cid)) bad('Customer not found', 404);
  run(db, `UPDATE web_users SET status='active',customer_id=? WHERE id=?`, cid, id);
  return { customer_id: cid };
}
function setStatus(db, id, status) {
  if (!one(db, 'SELECT 1 x FROM web_users WHERE id=?', id)) bad('Website customer not found', 404);
  run(db, 'UPDATE web_users SET status=? WHERE id=?', status, id);
  if (status === 'blocked') run(db, 'DELETE FROM web_sessions WHERE web_user_id=?', id);
}
function resetPassword(db, id, pw) {
  if (typeof pw !== 'string' || pw.length < 8) bad('Password must be at least 8 characters');
  const { salt, hash } = auth.hashPassword(pw); run(db, 'UPDATE web_users SET salt=?,hash=? WHERE id=?', salt, hash, id);
  run(db, 'DELETE FROM web_sessions WHERE web_user_id=?', id);
}
function pending(db) { return one(db, `SELECT COUNT(*) n FROM web_users WHERE status='pending'`).n; }

/* Item photo: the browser sends a resized JPEG, PNG or WebP as a data URL. */
function saveImage(mediaDir, db, id, dataUrl) {
  const it = one(db, 'SELECT id,image FROM items WHERE id=?', id); if (!it) bad('Item not found', 404);
  if (dataUrl === null || dataUrl === '') { if (it.image) fs.rmSync(path.join(mediaDir, 'items', it.image), { force: true }); run(db, 'UPDATE items SET image=NULL WHERE id=?', id); return { image: null }; }
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl)); if (!m) bad('Photo must be a JPEG, PNG or WebP image');
  const buf = Buffer.from(m[2], 'base64'), ok = m[1] === 'jpeg' ? buf[0] === 0xff && buf[1] === 0xd8 : m[1] === 'png' ? buf.slice(1, 4).toString() === 'PNG' : buf.slice(0, 4).toString() === 'RIFF';
  if (!ok || buf.length > 1.5 * 1024 * 1024) bad('That image could not be read, or it is too large');
  fs.mkdirSync(path.join(mediaDir, 'items'), { recursive: true });
  const name = `${id}-${crypto.randomBytes(4).toString('hex')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(mediaDir, 'items', name), buf);
  if (it.image) fs.rmSync(path.join(mediaDir, 'items', it.image), { force: true });
  run(db, 'UPDATE items SET image=? WHERE id=?', name, id);
  return { image: name };
}

module.exports = { info, catalog, frequent, register, login, logout, updateMe, changePassword, webUser, me, active, createOrder, myOrders, myOrder, cancelMine, users, approve, setStatus, resetPassword, pending, saveImage, catOf };
