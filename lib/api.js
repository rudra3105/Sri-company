'use strict';
const crypto = require('node:crypto');
const { one, all, run, tx, settings, nextNo, HttpError, sha256, DEFAULTS, STRING_KEYS, ensureManualReaders, MODES, workMode } = require('./db');
const A = require('./automation');
const IMP = require('./importer');
const auth = require('./auth');
const E = require('./engine');
const B = require('./billing');
const BR = require('./brands');
const AP = require('./autopilot');
const SH = require('./shop');
const OX = require('./orderxl');
const OB = require('./orderbulk');
const DR = require('./dayroute');
const TD = require('./today');
const ST = require('./stages');
const G = require('./geo');
const PK = require('./picking');
const PL = require('./pipeline');

const routes = [];
function r(method, path, min, fn, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:([a-z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, min, fn, write: method !== 'GET', ...opts });
}
const bad = m => { throw new HttpError(400, m); };
const int = (v, name) => { const n = Number(v); if (!Number.isInteger(n) || n < 0) bad(name + ' must be a whole number'); return n; };
const pos = (v, name) => { const n = int(v, name); if (n < 1) bad(name + ' must be at least 1'); return n; };
const num = (v, name) => { const n = Number(v); if (!Number.isFinite(n) || n < 0) bad(name + ' must be a number'); return n; };
const str = (v, name, max = 120) => { if (typeof v !== 'string' || !v.trim()) bad(name + ' is required'); if (v.length > max) bad(name + ' is too long'); return v.trim(); };
const exists = (db, table, id, name) => { if (!one(db, `SELECT 1 x FROM ${table} WHERE id=?`, id)) throw new HttpError(404, name + ' not found'); return id; };
const uniq = fn => { try { return fn(); } catch (e) { if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'That name or code already exists'); throw e; } };
const dateOrNull = v => { if (!v) return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) bad('Date must be YYYY-MM-DD'); return v; };
const ectx = c => ({ db: c.db, now: c.now, user_id: c.user?.id ?? null });

/* ---------- auth & admin ---------- */
r('POST', '/api/login', null, c => auth.login(c.db, c.ip, c.body.username, c.body.password), { write: false });
r('POST', '/api/logout', 'viewer', c => { run(c.db, 'DELETE FROM sessions WHERE token_hash=?', sha256(c.token)); return { ok: true }; }, { write: false });
r('GET', '/api/me', 'viewer', c => ({ user: c.user, company: settings(c.db).company_name, mode: workMode(c.db), test_site: process.env.WMS_TEST_SITE === '1' }));
r('GET', '/api/users', 'admin', c => all(c.db, 'SELECT id,username,role,active,picker,created_at FROM users ORDER BY id'));
r('POST', '/api/users', 'admin', c => { const id = auth.createUser(c.db, c.body); if (c.body.picker) run(c.db, 'UPDATE users SET picker=1 WHERE id=?', id); return { id }; });
r('PATCH', '/api/users/:id', 'admin', c => {
  const id = int(c.params.id, 'id'), b = c.body;
  exists(c.db, 'users', id, 'User');
  if (b.role !== undefined) { if (!auth.LEVEL[b.role]) bad('Unknown role'); run(c.db, 'UPDATE users SET role=? WHERE id=?', b.role, id); }
  if (b.picker !== undefined) { run(c.db, 'UPDATE users SET picker=? WHERE id=?', b.picker ? 1 : 0, id); if (!b.picker) run(c.db, `UPDATE pick_tasks SET assignee_id=NULL,status='unassigned',assigned_at=NULL,due_at=NULL WHERE assignee_id=? AND status='assigned'`, id); }
  if (b.active !== undefined) {
    if (!b.active && id === c.user.id) bad('You cannot deactivate yourself');
    run(c.db, 'UPDATE users SET active=? WHERE id=?', b.active ? 1 : 0, id);
    if (!b.active) run(c.db, 'DELETE FROM sessions WHERE user_id=?', id);
  }
  if (b.password !== undefined) { auth.validatePassword(b.password); const h = auth.hashPassword(b.password); run(c.db, 'UPDATE users SET salt=?,hash=? WHERE id=?', h.salt, h.hash, id); run(c.db, 'DELETE FROM sessions WHERE user_id=?', id); }
  return { ok: true };
});
r('GET', '/api/mode', 'viewer', c => ({ mode: workMode(c.db) }));
r('PUT', '/api/mode', 'admin', c => {
  const p = MODES[c.body.mode]; if (!p) bad('mode must be manual or automatic');
  for (const [k, v] of Object.entries(p)) run(c.db, 'UPDATE settings SET value=? WHERE key=?', String(v), k);
  return { mode: workMode(c.db) };
});
const SECRET = new Set(['gsp_client_secret', 'gsp_password', 'gsp_token', 'geo_key']);
const masked = db => { const S = settings(db); for (const k of SECRET) if (S[k]) S[k] = '********'; return S; };
r('GET', '/api/settings', 'manager', c => masked(c.db));
r('PUT', '/api/settings', 'admin', c => {
  for (const [k, v] of Object.entries(c.body)) {
    if (!(k in DEFAULTS)) bad('Unknown setting ' + k);
    if (STRING_KEYS.has(k)) { if (typeof v !== 'string' || v.length > (['invoice_terms', 'invoice_certify'].includes(k) ? 4000 : 300)) bad(k + ' must be text'); if (k === 'alert_webhook_url' && v && !/^https?:\/\//.test(v)) bad('Webhook address must start with http:// or https://'); } else if (!(Number.isFinite(Number(v)) && Number(v) >= 0)) bad(k + ' must be a number');
    if (SECRET.has(k) && v === '********') continue;
    if (k === 'company_gstin' && v && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v.toUpperCase())) bad('GSTIN is not in the correct format');
    if (['gsp_einv_url', 'gsp_ewb_url', 'gsp_host'].includes(k) && v && !/^https?:\/\//.test(v)) bad('GSP address must start with http:// or https://');
    if (k === 'gsp_provider' && !['cleartax', 'generic'].includes(v)) bad('Provider must be cleartax or generic');
    if (k === 'gsp_mode' && !['test', 'live'].includes(v)) bad('GSP mode must be test or live');
    if (k === 'invoice_prefix' && v && !/^[A-Za-z0-9]{1,8}$/.test(v)) bad('Invoice prefix must be 1 to 8 letters or digits, for example BB');
    if (['web_lead_days', 'web_days_ahead'].includes(k) && (!Number.isInteger(Number(v)) || Number(v) > 60)) bad(k + ' must be a whole number of days');
    if (k === 'brand_unknown' && !['suggest', 'skip'].includes(v)) bad('Unknown-customer rule must be suggest or skip');
    if (k === 'autopilot' && !['off', 'suggest', 'auto'].includes(v)) bad('Autopilot must be off, suggest or auto');
    run(c.db, 'UPDATE settings SET value=? WHERE key=?', k === 'company_gstin' ? v.toUpperCase() : String(v), k);
  }
  return masked(c.db);
});

/* ---------- masters ---------- */
r('GET', '/api/godowns', 'viewer', c => all(c.db, 'SELECT * FROM godowns ORDER BY id'));
r('POST', '/api/godowns', 'admin', c => { const id = uniq(() => run(c.db, 'INSERT INTO godowns(name) VALUES(?)', str(c.body.name, 'name')).lastInsertRowid); ensureManualReaders(c.db); return { id }; });
r('GET', '/api/locations', 'viewer', c => all(c.db, `SELECT l.*,g.name godown,(SELECT COUNT(*) FROM containers x WHERE x.location_id=l.id AND x.status IN ('in_stock','allocated','packed')) load FROM locations l JOIN godowns g ON g.id=l.godown_id ${c.query.godown_id ? 'WHERE l.godown_id=' + int(c.query.godown_id, 'godown_id') : ''} ORDER BY l.code`));
r('POST', '/api/locations', 'admin', c => {
  exists(c.db, 'godowns', int(c.body.godown_id, 'godown_id'), 'Godown');
  return { id: uniq(() => run(c.db, 'INSERT INTO locations(godown_id,code,capacity) VALUES(?,?,?)', c.body.godown_id, E.norm(str(c.body.code, 'code', 30)), int(c.body.capacity ?? 0, 'capacity')).lastInsertRowid) };
});
r('GET', '/api/items', 'viewer', c => all(c.db, 'SELECT * FROM items WHERE active=1 ORDER BY name').map(i => ['manager', 'admin'].includes(c.user.role) ? i : { ...i, cost_price: undefined }));
r('POST', '/api/items', 'admin', c => {
  const b = c.body, made = (res) => { BR.autofill(c.db, res.id); return res; };
  if (!['steel', 'glass', 'other'].includes(b.container_type)) bad('container_type must be steel, glass or other');
  return made({ id: uniq(() => run(c.db, 'INSERT INTO items(sku,name,shelf_days,container_type,reorder_level,unit,unit_qty) VALUES(?,?,?,?,?,?,?)', str(b.sku, 'sku', 40).toUpperCase(), str(b.name, 'name'), pos(b.shelf_days ?? 365, 'shelf_days'), b.container_type, int(b.reorder_level ?? 0, 'reorder_level'), str(b.unit || 'kg', 'unit', 10), num(b.unit_qty ?? 0, 'unit_qty')).lastInsertRowid) });
});
r('PATCH', '/api/items/:id', 'admin', c => {
  const id = int(c.params.id, 'id'); exists(c.db, 'items', id, 'Item'); const b = c.body;
  if (b.name !== undefined) run(c.db, 'UPDATE items SET name=? WHERE id=?', str(b.name, 'name'), id);
  if (b.shelf_days !== undefined) run(c.db, 'UPDATE items SET shelf_days=? WHERE id=?', pos(b.shelf_days, 'shelf_days'), id);
  if (b.reorder_level !== undefined) run(c.db, 'UPDATE items SET reorder_level=? WHERE id=?', int(b.reorder_level, 'reorder_level'), id);
  if (b.unit_qty !== undefined) run(c.db, 'UPDATE items SET unit_qty=? WHERE id=?', num(b.unit_qty, 'unit_qty'), id);
  if (b.reorder_qty !== undefined) run(c.db, 'UPDATE items SET reorder_qty=? WHERE id=?', int(b.reorder_qty, 'reorder_qty'), id);
  if (b.default_supplier_id !== undefined) run(c.db, 'UPDATE items SET default_supplier_id=? WHERE id=?', b.default_supplier_id ? exists(c.db, 'suppliers', int(b.default_supplier_id, 'default_supplier_id'), 'Supplier') : null, id);
  if (b.default_godown_id !== undefined) run(c.db, 'UPDATE items SET default_godown_id=? WHERE id=?', b.default_godown_id ? exists(c.db, 'godowns', int(b.default_godown_id, 'default_godown_id'), 'Godown') : null, id);
  if (b.hsn !== undefined) { const h = String(b.hsn || '').trim(); if (h && !/^[0-9]{4,8}$/.test(h)) bad('HSN must be 4 to 8 digits'); run(c.db, 'UPDATE items SET hsn=? WHERE id=?', h || null, id); }
  if (b.gst_rate !== undefined) { const g = b.gst_rate === '' || b.gst_rate === null ? null : Number(b.gst_rate); if (g !== null && ![0, 0.25, 3, 5, 12, 18, 28, 40].includes(g)) bad('GST rate must be 0, 0.25, 3, 5, 12, 18, 28 or 40'); run(c.db, 'UPDATE items SET gst_rate=? WHERE id=?', g, id); }
  if (b.sale_price !== undefined) run(c.db, 'UPDATE items SET sale_price=? WHERE id=?', num(b.sale_price, 'sale_price'), id);
  if (b.cost_price !== undefined) run(c.db, 'UPDATE items SET cost_price=? WHERE id=?', b.cost_price === '' || b.cost_price === null ? null : num(b.cost_price, 'cost_price'), id);
  if (b.brand !== undefined) run(c.db, 'UPDATE items SET brand=? WHERE id=?', String(b.brand || '').trim().slice(0, 40) || null, id);
  if (b.grp !== undefined) run(c.db, 'UPDATE items SET grp=? WHERE id=?', String(b.grp || '').trim().toUpperCase().slice(0, 80) || null, id);
  if (b.category !== undefined) run(c.db, 'UPDATE items SET category=? WHERE id=?', String(b.category || '').slice(0, 80) || null, id);
  if (b.unit !== undefined) run(c.db, 'UPDATE items SET unit=? WHERE id=?', str(b.unit, 'unit', 10).toLowerCase(), id);
  if (b.active !== undefined) run(c.db, 'UPDATE items SET active=? WHERE id=?', b.active ? 1 : 0, id);
  BR.autofill(c.db, id);
  return { ok: true };
});
r('GET', '/api/suppliers', 'viewer', c => all(c.db, 'SELECT * FROM suppliers ORDER BY name'));
r('POST', '/api/suppliers', 'admin', c => ({ id: uniq(() => run(c.db, 'INSERT INTO suppliers(name) VALUES(?)', str(c.body.name, 'name')).lastInsertRowid) }));
r('GET', '/api/customers', 'viewer', c => all(c.db, 'SELECT * FROM customers ORDER BY name'));
r('POST', '/api/customers', 'admin', c => ({ id: uniq(() => run(c.db, 'INSERT INTO customers(name,phone,address) VALUES(?,?,?)', str(c.body.name, 'name'), c.body.phone ? String(c.body.phone).slice(0, 30) : null, c.body.address ? String(c.body.address).slice(0, 200) : null).lastInsertRowid) }));
r('PATCH', '/api/customers/:id', 'admin', c => {
  const id = int(c.params.id, 'id'); exists(c.db, 'customers', id, 'Customer'); const b = c.body, t = (k, n) => { if (b[k] !== undefined) run(c.db, `UPDATE customers SET ${k}=? WHERE id=?`, String(b[k] || '').trim().slice(0, n) || null, id); };
  if (b.name !== undefined) run(c.db, 'UPDATE customers SET name=? WHERE id=?', str(b.name, 'name'), id);
  if (b.gstin !== undefined) { const g = String(b.gstin || '').trim().toUpperCase(); if (g && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) bad('GSTIN is not in the correct format'); run(c.db, 'UPDATE customers SET gstin=?, state_code=COALESCE(?,state_code) WHERE id=?', g || null, g ? g.slice(0, 2) : null, id); }
  t('phone', 30); t('address', 300); t('city', 60); t('contact_person', 80); t('map_location', 200); t('pincode', 6); t('email', 120); t('delivery_notes', 300); t('area', 60); t('alt_phone', 30);
  if (b.service_min !== undefined) run(c.db, 'UPDATE customers SET service_min=? WHERE id=?', b.service_min === '' || b.service_min === null ? null : int(b.service_min, 'Minutes at the customer'), id);
  if (b.lat !== undefined || b.lng !== undefined) {
    if ((b.lat === '' || b.lat == null) && (b.lng === '' || b.lng == null)) run(c.db, 'UPDATE customers SET lat=NULL,lng=NULL,geo_src=NULL WHERE id=?', id);
    else { const la = Number(b.lat), ln = Number(b.lng); if (!Number.isFinite(la) || !Number.isFinite(ln) || Math.abs(la) > 90 || Math.abs(ln) > 180) bad('Latitude and longitude must be numbers, such as 17.4126 and 78.4071'); run(c.db, `UPDATE customers SET lat=?,lng=?,geo_src='manual' WHERE id=?`, la, ln, id); }
  } else if (b.map_location !== undefined) {
    const p = G.parseLocation(b.map_location);
    if (p) run(c.db, `UPDATE customers SET lat=?,lng=?,geo_src='manual' WHERE id=?`, p.lat, p.lng, id);
    else run(c.db, `UPDATE customers SET lat=NULL,lng=NULL,geo_src=NULL WHERE id=? AND (geo_src IS NULL OR geo_src IN ('approx','notfound'))`, id);
  }
  if (b.geo_confirm) run(c.db, `UPDATE customers SET geo_src='manual' WHERE id=? AND lat IS NOT NULL`, id);
  if (b.delivery_time !== undefined) { const d = String(b.delivery_time || '').trim(); if (d && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d)) bad('Delivery time must look like 16:30'); run(c.db, 'UPDATE customers SET delivery_time=? WHERE id=?', d || null, id); }
  if (b.state_code !== undefined) { const d = String(b.state_code || '').trim(); if (d && !/^[0-9]{2}$/.test(d)) bad('State code must be 2 digits'); run(c.db, 'UPDATE customers SET state_code=? WHERE id=?', d || null, id); }
  if (b.brand_mode !== undefined) { if (!['auto', 'open', 'fixed'].includes(b.brand_mode)) bad('Brand rule must be auto, open or fixed'); run(c.db, 'UPDATE customers SET brand_mode=? WHERE id=?', b.brand_mode, id); }
  if (b.credit_days !== undefined) run(c.db, 'UPDATE customers SET credit_days=? WHERE id=?', b.credit_days === '' || b.credit_days === null ? null : int(b.credit_days, 'credit_days'), id);
  if (b.credit_limit !== undefined) run(c.db, 'UPDATE customers SET credit_limit=? WHERE id=?', num(b.credit_limit || 0, 'credit_limit'), id);
  return { ok: true };
});
const ZONES = ['DOCK_IN', 'DOCK_OUT', 'PACK', 'RETURN', 'RACK', 'ENCODE', 'MOBILE'];
const KINDS = ['rfid_fixed', 'rfid_gate', 'rfid_handheld', 'rfid_encoder', 'manual'];
r('GET', '/api/readers', 'viewer', c => all(c.db, 'SELECT r.id,r.code,r.godown_id,g.name godown,r.zone,r.kind,r.location_id,r.active FROM readers r JOIN godowns g ON g.id=r.godown_id ORDER BY r.id'));
r('POST', '/api/readers', 'admin', c => {
  const b = c.body;
  if (!ZONES.includes(b.zone)) bad('zone must be one of ' + ZONES.join(', '));
  if (!KINDS.includes(b.kind)) bad('kind must be one of ' + KINDS.join(', '));
  if (b.zone === 'MOBILE' && !['rfid_handheld', 'manual'].includes(b.kind)) bad('A MOBILE zone reader must be an rfid_handheld or manual');
  if (b.kind === 'manual' && b.zone !== 'MOBILE') bad('A manual reader must use the MOBILE zone');
  exists(c.db, 'godowns', int(b.godown_id, 'godown_id'), 'Godown');
  let loc = null;
  if (b.location_code) { loc = one(c.db, 'SELECT id FROM locations WHERE code=? AND godown_id=?', E.norm(b.location_code), b.godown_id); if (!loc) bad('Location not found in this godown'); }
  const key = crypto.randomBytes(24).toString('hex');
  const id = uniq(() => run(c.db, 'INSERT INTO readers(code,godown_id,zone,kind,location_id,key_hash) VALUES(?,?,?,?,?,?)', E.norm(str(b.code, 'code', 40)), b.godown_id, b.zone, b.kind, loc?.id ?? null, sha256(key)).lastInsertRowid);
  return { id, api_key: key, note: 'Copy this key now. It cannot be shown again.' };
});
r('POST', '/api/readers/:id/rotate-key', 'admin', c => {
  const id = int(c.params.id, 'id'); exists(c.db, 'readers', id, 'Reader');
  const key = crypto.randomBytes(24).toString('hex');
  run(c.db, 'UPDATE readers SET key_hash=? WHERE id=?', sha256(key), id);
  return { api_key: key, note: 'Copy this key now. It cannot be shown again.' };
});
r('PATCH', '/api/readers/:id', 'admin', c => { const id = int(c.params.id, 'id'); exists(c.db, 'readers', id, 'Reader'); run(c.db, 'UPDATE readers SET active=? WHERE id=?', c.body.active ? 1 : 0, id); return { ok: true }; });

/* ---------- purchasing ---------- */
const poSummary = `SELECT p.*,s.name supplier,g.name godown,
  (SELECT IFNULL(SUM(qty),0) FROM po_lines WHERE po_id=p.id) ordered,
  (SELECT COUNT(*) FROM containers WHERE po_id=p.id) tagged,
  (SELECT COUNT(*) FROM containers WHERE po_id=p.id AND status<>'pending') received
  FROM po p JOIN suppliers s ON s.id=p.supplier_id JOIN godowns g ON g.id=p.godown_id`;
r('GET', '/api/po', 'viewer', c => all(c.db, poSummary + ' ORDER BY p.id DESC LIMIT 300'));
r('POST', '/api/po', 'manager', c => {
  const b = c.body;
  exists(c.db, 'suppliers', int(b.supplier_id, 'supplier_id'), 'Supplier'); exists(c.db, 'godowns', int(b.godown_id, 'godown_id'), 'Godown');
  if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 50) bad('Add 1 to 50 lines');
  const number = nextNo(c.db, 'PO', 'PO-'), t = new Date(c.now).toISOString();
  const id = run(c.db, 'INSERT INTO po(number,supplier_id,godown_id,created_at,updated_at) VALUES(?,?,?,?,?)', number, b.supplier_id, b.godown_id, t, t).lastInsertRowid;
  for (const l of b.lines) {
    exists(c.db, 'items', int(l.item_id, 'item_id'), 'Item');
    if (l.expiry && !/^\d{4}-\d{2}-\d{2}$/.test(l.expiry)) bad('expiry must be YYYY-MM-DD');
    run(c.db, 'INSERT INTO po_lines(po_id,item_id,qty,batch_no,expiry) VALUES(?,?,?,?,?)', id, l.item_id, pos(l.qty, 'qty'), l.batch_no ? String(l.batch_no).slice(0, 40) : null, l.expiry || null);
  }
  const S = settings(c.db), issued = S.auto_issue_tags ? A.issueAll(ectx(c), id) : 0;
  return { id, number, tags_issued: issued };
});
r('GET', '/api/po/:id', 'viewer', c => {
  const id = int(c.params.id, 'id'), po = one(c.db, poSummary + ' WHERE p.id=?', id);
  if (!po) throw new HttpError(404, 'Purchase order not found');
  po.lines = all(c.db, `SELECT l.*,i.name item,i.sku,(SELECT COUNT(*) FROM containers WHERE po_line_id=l.id) issued,(SELECT COUNT(*) FROM containers WHERE po_line_id=l.id AND status<>'pending') received FROM po_lines l JOIN items i ON i.id=l.item_id WHERE l.po_id=?`, id);
  po.grns = all(c.db, 'SELECT id,number,created_at,closed,godown_id FROM grns WHERE po_id=?', id);
  return po;
});
r('POST', '/api/po/:id/issue-tags', 'manager', c => ({ ...E.issueTags(ectx(c), { po_id: int(c.params.id, 'id'), line_id: int(c.body.line_id, 'line_id'), qty: c.body.qty === undefined ? undefined : pos(c.body.qty, 'qty'), codes: c.body.codes, reuse_empty: c.body.reuse_empty !== false, qty_per_container: c.body.qty_per_container }) }));
r('GET', '/api/po/:id/tags', 'viewer', c => all(c.db, `SELECT c.code,i.sku,i.name item,c.batch_no,c.expiry,c.qty,c.status FROM containers c JOIN items i ON i.id=c.item_id WHERE c.po_id=? ORDER BY c.id`, int(c.params.id, 'id')), { csv: 'tags' });
r('GET', '/api/grns/:id', 'viewer', c => {
  const g = one(c.db, `SELECT g.*,p.number po_number,s.name supplier,gd.name godown FROM grns g JOIN po p ON p.id=g.po_id JOIN suppliers s ON s.id=p.supplier_id JOIN godowns gd ON gd.id=g.godown_id WHERE g.id=?`, int(c.params.id, 'id'));
  if (!g) throw new HttpError(404, 'GRN not found');
  g.lines = all(c.db, `SELECT c.code,i.name item,c.batch_no,c.expiry,l.code location,gl.ts FROM grn_lines gl JOIN containers c ON c.id=gl.container_id JOIN items i ON i.id=c.item_id LEFT JOIN locations l ON l.id=c.location_id WHERE gl.grn_id=? ORDER BY gl.id`, g.id);
  return g;
});

/* ---------- supplier arrivals ---------- */
const arrSelect = `SELECT a.*,p.number po_number,s.name supplier,g.name godown FROM arrivals a JOIN po p ON p.id=a.po_id JOIN suppliers s ON s.id=a.supplier_id JOIN godowns g ON g.id=a.godown_id`;
r('GET', '/api/arrivals', 'viewer', c => all(c.db, arrSelect + ' ORDER BY a.id DESC LIMIT 200'));
r('POST', '/api/arrivals', 'operator', c => {
  const b = c.body, po = one(c.db, 'SELECT * FROM po WHERE id=?', int(b.po_id, 'po_id'));
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (po.status === 'received' || po.status === 'closed') throw new HttpError(409, 'This purchase order is already fully received');
  const g = b.godown_id ? exists(c.db, 'godowns', int(b.godown_id, 'godown_id'), 'Godown') : po.godown_id;
  const number = nextNo(c.db, 'ARR', 'ARR-');
  const id = run(c.db, 'INSERT INTO arrivals(number,po_id,supplier_id,godown_id,vehicle_no,driver,invoice_no,note,arrived_at) VALUES(?,?,?,?,?,?,?,?,?)', number, po.id, po.supplier_id, g,
    b.vehicle_no ? String(b.vehicle_no).slice(0, 20).toUpperCase() : null, b.driver ? String(b.driver).slice(0, 60) : null, b.invoice_no ? String(b.invoice_no).slice(0, 40) : null, b.note ? String(b.note).slice(0, 200) : null, new Date(c.now).toISOString()).lastInsertRowid;
  const a = one(c.db, 'SELECT * FROM arrivals WHERE id=?', id);
  const lines = E.arrivalLines(c.db, a);
  return { id, number, ready_to_scan: lines.every(l => l.untagged === 0), lines, warning: lines.some(l => l.untagged > 0) ? 'Tags have not been issued for every ordered container yet. Issue them on the purchase order before the goods are scanned.' : null };
});
r('GET', '/api/arrivals/:id', 'viewer', c => {
  const a = one(c.db, arrSelect + ' WHERE a.id=?', int(c.params.id, 'id'));
  if (!a) throw new HttpError(404, 'Arrival not found');
  a.lines = E.arrivalLines(c.db, a);
  a.grns = all(c.db, 'SELECT id,number FROM grns WHERE arrival_id=?', a.id);
  return a;
});
r('POST', '/api/arrivals/:id/verify', 'operator', c => E.verifyArrival(ectx(c), int(c.params.id, 'id'), c.body));

/* ---------- RFID pilot testing ---------- */
r('GET', '/api/rfid-tests', 'viewer', c => {
  const S = settings(c.db);
  const summary = all(c.db, `SELECT container_type,fill_state,tag_model,COALESCE(tag_position,'') tag_position,COUNT(*) tests,SUM(attempts) attempts,SUM(successes) successes FROM rfid_tests GROUP BY 1,2,3,4 ORDER BY 1,2,3`)
    .map(x => ({ ...x, read_rate_pct: x.attempts ? Math.round(x.successes / x.attempts * 1000) / 10 : null, passes: x.attempts >= 100 && x.successes / x.attempts * 100 >= S.read_rate_target, enough_data: x.attempts >= 100 }));
  return { target_pct: S.read_rate_target, summary, tests: all(c.db, 'SELECT * FROM rfid_tests ORDER BY id DESC LIMIT 100') };
});
r('POST', '/api/rfid-tests', 'operator', c => {
  const b = c.body;
  if (!['steel', 'glass', 'other'].includes(b.container_type)) bad('container_type must be steel, glass or other');
  if (!['empty', 'filled', 'liquid'].includes(b.fill_state)) bad('fill_state must be empty, filled or liquid');
  const attempts = pos(b.attempts, 'attempts'), successes = int(b.successes, 'successes');
  if (successes > attempts) bad('successes cannot be more than attempts');
  return { id: run(c.db, 'INSERT INTO rfid_tests(ts,tester,container_type,fill_state,tag_model,tag_position,attempts,successes,note) VALUES(?,?,?,?,?,?,?,?,?)', new Date(c.now).toISOString(), c.user.username, b.container_type, b.fill_state, str(b.tag_model, 'tag_model', 80), b.tag_position ? String(b.tag_position).slice(0, 80) : null, attempts, successes, b.note ? String(b.note).slice(0, 200) : null).lastInsertRowid };
});

/* ---------- containers & stock ---------- */
const cSelect = `SELECT c.id,c.code,c.status,c.batch_no,c.expiry,c.qty,c.tag_verified,c.cycles,c.updated_at,i.sku,i.name item,c.container_type,g.name godown,l.code location,cu.name customer,c.order_id,c.po_id,c.transfer_id
  FROM containers c LEFT JOIN items i ON i.id=c.item_id LEFT JOIN godowns g ON g.id=c.godown_id LEFT JOIN locations l ON l.id=c.location_id LEFT JOIN customers cu ON cu.id=c.customer_id`;
r('GET', '/api/containers', 'viewer', c => {
  const q = c.query, w = [], p = [];
  for (const k of ['status', 'item_id', 'godown_id', 'order_id', 'po_id', 'transfer_id']) if (q[k]) { w.push('c.' + k + '=?'); p.push(q[k]); }
  if (q.q) { w.push('c.code LIKE ?'); p.push('%' + E.norm(q.q).replace(/[%_]/g, '') + '%'); }
  const limit = Math.min(Number(q.limit) || 200, 2000);
  return all(c.db, `${cSelect} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.expiry, c.id LIMIT ${limit}`, ...p);
}, { csv: 'containers' });
r('GET', '/api/containers/:code', 'viewer', c => {
  const x = one(c.db, cSelect + ' WHERE c.code=?', E.norm(c.params.code));
  if (!x) throw new HttpError(404, 'Container not found');
  x.movements = all(c.db, `SELECT m.ts,m.type,m.ref,fg.name from_godown,tg.name to_godown,l.code location FROM movements m LEFT JOIN godowns fg ON fg.id=m.from_godown LEFT JOIN godowns tg ON tg.id=m.to_godown LEFT JOIN locations l ON l.id=m.location_id WHERE m.container_id=? ORDER BY m.id DESC LIMIT 100`, x.id);
  x.tag_history = all(c.db, 'SELECT ts,old_code,new_code,reason FROM tag_history WHERE container_id=? ORDER BY id DESC', x.id);
  return x;
});
r('POST', '/api/containers/:code/replace-tag', 'operator', c => E.replaceTag(ectx(c), { code: c.params.code, new_code: c.body.new_code, reason: c.body.reason }));
r('GET', '/api/stock', 'viewer', c => all(c.db, `SELECT i.id item_id,i.sku,i.name item,i.unit,g.id godown_id,g.name godown,COUNT(c.id) containers,SUM(c.qty) quantity,
  SUM(c.status='in_stock') available,SUM(c.status IN ('allocated','packed','verified')) reserved,MIN(c.expiry) earliest_expiry
  FROM containers c JOIN items i ON i.id=c.item_id JOIN godowns g ON g.id=c.godown_id WHERE c.status IN ('in_stock','allocated','packed','verified') GROUP BY i.id,g.id ORDER BY i.name,g.name`), { csv: 'stock' });

/* ---------- orders ---------- */
const soSelect = `SELECT s.*,cu.name customer,g.name godown,(SELECT COUNT(*) FROM containers WHERE order_id=s.id) containers,(SELECT COUNT(*) FROM containers WHERE order_id=s.id AND status IN ('verified','dispatched')) verified,(SELECT IFNULL(SUM(qty),0) FROM so_lines WHERE so_id=s.id) ordered,
  (SELECT id FROM dispatch_notes WHERE so_id=s.id) note_id,(SELECT number FROM dispatch_notes WHERE so_id=s.id) note_number
  FROM so s JOIN customers cu ON cu.id=s.customer_id LEFT JOIN godowns g ON g.id=s.godown_id`;
r('GET', '/api/orders', 'viewer', c => {
  tx(c.db, () => PL.sync(ectx(c)));
  const q = c.query, w = [], p = [];
  if (q.status) { w.push('s.status=?'); p.push(q.status); }
  if (q.customer_id) { w.push('s.customer_id=?'); p.push(int(q.customer_id, 'customer_id')); }
  if (q.from) { w.push('s.created_at>=?'); p.push(dateOrNull(q.from)); }
  if (q.to) { w.push('s.created_at<?'); p.push(dateOrNull(q.to) + 'T99'); }
  if (q.q && String(q.q).trim()) { w.push('(s.number LIKE ? OR cu.name LIKE ?)'); const t = '%' + String(q.q).trim().replace(/[%_]/g, '') + '%'; p.push(t, t); }
  const rows = all(c.db, soSelect + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY s.id DESC LIMIT 1500', ...p), group = q.stage || 'all', out = [];
  for (const o of rows) {
    const inv = ST.invoiceOf(c.db, o.id), st = ST.stageOf(o, inv);
    if (group !== 'all' && st.group !== group) continue;
    let value = inv ? inv.total : null;
    if (value == null && out.length < 300) { value = 0; for (const l of all(c.db, 'SELECT l.item_id,l.qty,l.req_qty,i.unit_qty,i.sale_price FROM so_lines l JOIN items i ON i.id=l.item_id WHERE l.so_id=?', o.id)) { const pr = B.priceFor(c.db, o.customer_id, { id: l.item_id, sale_price: l.sale_price }), rate = pr.rate * (1 - (pr.discount_pct || 0) / 100); value += rate * (l.req_qty || (l.unit_qty > 0 ? l.qty * l.unit_qty : l.qty)); } value = Math.round(value * 100) / 100; }
    out.push({ ...o, pick: PK.forOrder(c.db, o.id), stage: st.key, stage_label: st.label, done: st.done, next: st.next, value, invoice: inv });
    if (out.length >= 300) break;
  }
  return out;
}, { csv: 'orders' });
r('POST', '/api/orders', 'operator', c => {
  const b = c.body;
  exists(c.db, 'customers', int(b.customer_id, 'customer_id'), 'Customer');
  if (b.godown_id) exists(c.db, 'godowns', int(b.godown_id, 'godown_id'), 'Godown');
  if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 300) bad('Add 1 to 300 lines');
  const number = nextNo(c.db, 'SO', 'SO-'), t = new Date(c.now).toISOString();
  const id = run(c.db, 'INSERT INTO so(number,customer_id,godown_id,note,delivery_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', number, b.customer_id, b.godown_id || null, b.note ? String(b.note).slice(0, 200) : null, dateOrNull(b.delivery_date), t, t).lastInsertRowid;
  const seen = new Set();
  for (const l of b.lines) {
    const iid = int(l.item_id, 'item_id'), it = one(c.db, 'SELECT unit_qty FROM items WHERE id=?', iid); if (!it) throw new HttpError(404, 'Item not found');
    if (l.req_qty != null) {
      /* Quantity in the item's own unit (kg, pcs): containers are worked out from the pack size, and the exact quantity is kept for the invoice. */
      const q = Number(l.req_qty); if (!(q > 0) || q > 100000) bad('Quantity must be above 0');
      if (seen.has(iid)) bad('The same item is on two lines'); seen.add(iid);
      run(c.db, 'INSERT INTO so_lines(so_id,item_id,qty,req_qty) VALUES(?,?,?,?)', id, iid, it.unit_qty > 0 ? Math.max(1, Math.ceil(q / it.unit_qty)) : Math.max(1, Math.ceil(q)), q);
    } else run(c.db, 'INSERT INTO so_lines(so_id,item_id,qty) VALUES(?,?,?)', id, iid, pos(l.qty, 'qty'));
  }
  if (settings(c.db).auto_allocate) E.allocateOrder(ectx(c), id);
  return { id, number };
});
r('POST', '/api/orders/match', 'operator', c => {
  exists(c.db, 'customers', int(c.body.customer_id, 'customer_id'), 'Customer');
  try { return OX.matchLines(c.db, c.body.customer_id, c.body.rows); } catch (e) { if (e.status) throw new HttpError(e.status, e.message); throw e; }
});
r('POST', '/api/orders/bulk', 'operator', c => {
  const b = c.body; if (b.godown_id) exists(c.db, 'godowns', int(b.godown_id, 'godown_id'), 'Godown');
  return OB.bulk(ectx(c), b.rows, { dryRun: !!b.dry_run, onlyClean: !!b.only_clean, allowNameDiff: !!b.allow_name_diff, deliveryDate: b.delivery_date ? dateOrNull(b.delivery_date) : null, godown_id: b.godown_id || null, name: b.name });
});
r('GET', '/api/today', 'viewer', c => { tx(c.db, () => PL.sync(ectx(c))); return TD.today(c.db, c.now); });
/* ---------- pick tasks: who collects and packs which order ---------- */
r('GET', '/api/pickers', 'viewer', c => PK.pickers(c.db));
r('GET', '/api/pick-tasks', 'viewer', c => { tx(c.db, () => PL.sync(ectx(c))); return PK.list(c.db, { status: c.query.status, assignee_id: c.query.mine === '1' ? c.user.id : (c.query.assignee_id ? int(c.query.assignee_id, 'assignee_id') : undefined) }, c.now); });
r('GET', '/api/pick-tasks/counts', 'viewer', c => { tx(c.db, () => PL.sync(ectx(c))); return { ...PK.counts(c.db, c.now), auto: Number(settings(c.db).pick_auto_assign) === 1, minutes: settings(c.db).pick_minutes, mine: one(c.db, `SELECT COUNT(*) n FROM pick_tasks WHERE assignee_id=? AND status IN ('assigned','picking')`, c.user.id).n }; });
r('POST', '/api/pick-tasks/auto-assign', 'manager', c => { PK.sync(c.db, c.now, c.user.id); const n = PK.autoAssign(c.db, c.now, c.user.id); return { assigned: n, pickers: PK.pickers(c.db).length }; });
r('POST', '/api/pick-tasks/:id/assign', 'manager', c => PK.assign(c.db, c.now, int(c.params.id, 'id'), int(c.body.user_id, 'user_id'), c.user.id, { priority: c.body.priority, minutes: c.body.minutes }));
r('POST', '/api/pick-tasks/:id/priority', 'manager', c => PK.setPriority(c.db, int(c.params.id, 'id'), c.body.priority));
r('POST', '/api/pick-tasks/:id/unassign', 'manager', c => PK.unassign(c.db, int(c.params.id, 'id')));
r('POST', '/api/pick-tasks/:id/start', 'operator', c => PK.start(c.db, c.now, int(c.params.id, 'id'), c.user));
r('POST', '/api/pick-tasks/:id/finish', 'operator', c => PK.finish(c.db, c.now, int(c.params.id, 'id'), c.user));
r('GET', '/api/customers/:id/last-order', 'viewer', c => {
  const id = int(c.params.id, 'id'), so = one(c.db, `SELECT id,number,created_at FROM so WHERE customer_id=? AND status<>'cancelled' ORDER BY id DESC LIMIT 1`, id);
  if (!so) return { order: null, lines: [] };
  return { order: so, lines: all(c.db, 'SELECT l.item_id,i.sku,i.name,i.unit,IFNULL(l.req_qty,l.qty) qty FROM so_lines l JOIN items i ON i.id=l.item_id WHERE l.so_id=? ORDER BY l.id', so.id) };
});
r('PATCH', '/api/orders/:id', 'operator', c => {
  const id = int(c.params.id, 'id'), so = one(c.db, 'SELECT * FROM so WHERE id=?', id), b = c.body;
  if (!so) throw new HttpError(404, 'Order not found');
  if (!['new', 'allocated'].includes(so.status) || one(c.db, `SELECT 1 x FROM containers WHERE order_id=? AND status IN ('packed','verified')`, id)) throw new HttpError(409, 'Packing has started, so this order can no longer be changed. Cancel it and punch a new one.');
  { const inv = ST.invoiceOf(c.db, id); if (inv && inv.status === 'issued') throw new HttpError(409, 'The invoice is already approved, so the order can no longer be changed. Cancel it with a credit note and place a new order.'); }
  if (b.delivery_date !== undefined) run(c.db, 'UPDATE so SET delivery_date=? WHERE id=?', dateOrNull(b.delivery_date), id);
  if (b.note !== undefined) run(c.db, 'UPDATE so SET note=? WHERE id=?', String(b.note || '').slice(0, 200) || null, id);
  if (b.lines !== undefined) {
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 300) bad('An order needs 1 to 300 items. To remove the whole order, cancel it.');
    const seen = new Set(); run(c.db, 'DELETE FROM so_lines WHERE so_id=?', id);
    for (const l of b.lines) {
      const iid = int(l.item_id, 'item_id'), it = one(c.db, 'SELECT unit_qty FROM items WHERE id=?', iid), q = Number(l.qty);
      if (!it) throw new HttpError(404, 'Item not found'); if (!(q > 0) || q > 100000) bad('Quantity must be above 0'); if (seen.has(iid)) bad('The same item is on two lines'); seen.add(iid);
      run(c.db, 'INSERT INTO so_lines(so_id,item_id,qty,req_qty) VALUES(?,?,?,?)', id, iid, it.unit_qty > 0 ? Math.max(1, Math.ceil(q / it.unit_qty)) : Math.max(1, Math.ceil(q)), q);
    }
    run(c.db, 'UPDATE so SET sig=NULL,updated_at=? WHERE id=?', new Date(c.now).toISOString(), id);
    PL.redraft(ectx(c), id);
  }
  if (settings(c.db).auto_allocate) E.allocateOrder(ectx(c), id);
  return { ok: true };
});
r('GET', '/api/route', 'viewer', c => { const d = c.query.date ? dateOrNull(c.query.date) : new Date(c.now).toLocaleDateString('en-CA'); return DR.build(c.db, d); });
r('GET', '/api/orders/counts', 'viewer', c => {
  const g = Object.fromEntries(ST.GROUPS.map(k => [k, 0]));
  for (const o of all(c.db, `SELECT s.id,s.status,s.hold,s.short,s.delivered_at,(SELECT COUNT(*) FROM containers WHERE order_id=s.id) containers,(SELECT COUNT(*) FROM containers WHERE order_id=s.id AND status IN ('verified','dispatched')) verified FROM so s ORDER BY s.id DESC LIMIT 5000`)) { const st = ST.stageOf(o, ST.invoiceOf(c.db, o.id)); g.all++; g[st.group]++; }
  return g;
});
r('GET', '/api/orders/:id', 'viewer', c => {
  const id = int(c.params.id, 'id'), o = one(c.db, soSelect + ' WHERE s.id=?', id);
  if (!o) throw new HttpError(404, 'Order not found');
  o.lines = all(c.db, 'SELECT l.*,i.name item,i.sku,i.unit,i.unit_qty FROM so_lines l JOIN items i ON i.id=l.item_id WHERE so_id=?', id);
  o.picks = E.pickList(c.db, id);
  tx(c.db, () => PL.sync(ectx(c))); o.pick = PK.forOrder(c.db, id);
  o.exceptions = all(c.db, `SELECT * FROM exceptions WHERE ref_type='order' AND ref_id=? ORDER BY id DESC`, id);
  o.invoice = ST.invoiceOf(c.db, id); const st = ST.stageOf(o, o.invoice); Object.assign(o, { stage: st.key, stage_label: st.label, done: st.done, flags: st.flags, next: st.next, steps: ST.STEPS });
  return o;
});
r('POST', '/api/orders/:id/allocate', 'manager', c => E.allocateOrder(ectx(c), int(c.params.id, 'id')));
r('POST', '/api/orders/:id/cancel', 'manager', c => { E.cancelOrder(ectx(c), int(c.params.id, 'id')); return { ok: true }; });
r('POST', '/api/orders/:id/dispatch', 'operator', c => {
  const id = int(c.params.id, 'id');
  if (one(c.db, `SELECT 1 x FROM exceptions WHERE status='open' AND ref_type='order' AND ref_id=?`, id)) throw new HttpError(409, 'Resolve the open exceptions on this order first');
  return PL.gatePass(ectx(c), id, { force: false });
});
r('POST', '/api/orders/:id/confirm', 'manager', c => {
  const id = int(c.params.id, 'id'), force = !!c.body.force;
  if (!force && one(c.db, `SELECT 1 x FROM exceptions WHERE status='open' AND ref_type='order' AND ref_id=?`, id)) throw new HttpError(409, 'Resolve the open exceptions on this order first, or confirm with force and a note');
  if (force) str(c.body.note, 'note');
  return E.dispatchOrder(ectx(c), id, force);
});
r('GET', '/api/dispatch-notes/:id', 'viewer', c => {
  const n = one(c.db, `SELECT d.*,s.number order_number,cu.name customer,g.name godown FROM dispatch_notes d JOIN so s ON s.id=d.so_id JOIN customers cu ON cu.id=s.customer_id LEFT JOIN godowns g ON g.id=s.godown_id WHERE d.id=?`, int(c.params.id, 'id'));
  if (!n) throw new HttpError(404, 'Dispatch note not found');
  n.lines = all(c.db, `SELECT m.container_id,c.code,i.name item,c.batch_no,c.expiry FROM movements m JOIN containers c ON c.id=m.container_id JOIN items i ON i.id=c.item_id WHERE m.type='dispatch' AND m.ref=? AND m.ts=?`, n.order_number, n.created_at);
  return n;
});

/* ---------- transfers ---------- */
const trSelect = `SELECT t.*,f.name from_name,d.name to_name,(SELECT COUNT(*) FROM containers WHERE transfer_id=t.id) pending_containers FROM transfers t JOIN godowns f ON f.id=t.from_godown JOIN godowns d ON d.id=t.to_godown`;
r('GET', '/api/transfers', 'viewer', c => all(c.db, trSelect + ' ORDER BY t.id DESC LIMIT 200'));
r('POST', '/api/transfers', 'manager', c => {
  const b = c.body;
  exists(c.db, 'godowns', int(b.from_godown, 'from_godown'), 'Source godown'); exists(c.db, 'godowns', int(b.to_godown, 'to_godown'), 'Destination godown');
  if (!Array.isArray(b.lines) || !b.lines.length) bad('Add at least one line');
  return E.createTransfer(ectx(c), { from_godown: b.from_godown, to_godown: b.to_godown, lines: b.lines.map(l => ({ item_id: int(l.item_id, 'item_id'), qty: pos(l.qty, 'qty') })) });
});
r('GET', '/api/transfers/:id', 'viewer', c => {
  const t = one(c.db, trSelect + ' WHERE t.id=?', int(c.params.id, 'id'));
  if (!t) throw new HttpError(404, 'Transfer not found');
  t.containers = all(c.db, cSelect + ' WHERE c.transfer_id=?', t.id);
  return t;
});

/* ---------- scanning ---------- */
r('POST', '/api/scan', 'operator', c => {
  let reader = c.reader;
  if (!reader) {
    reader = one(c.db, 'SELECT * FROM readers WHERE code=? AND active=1', E.norm(c.body.reader));
    if (!reader) throw new HttpError(404, 'Reader not found or switched off');
  }
  const out = E.ingest(ectx(c), { reader, codes: c.body.codes, mode: c.body.mode, location_code: c.body.location });
  if (settings(c.db).auto_verify_arrival) A.arrivals(ectx(c));
  return out;
}, { readerKey: true });
r('GET', '/api/import/:kind/columns', 'admin', c => { const k = IMP.KIND[c.params.kind]; if (!k) throw new HttpError(404, 'Unknown import type'); return { columns: k.cols }; });
r('POST', '/api/import/:kind', 'admin', c => IMP.run_import(ectx(c), c.params.kind, c.body.rows, !!c.body.dry_run), { write: false });
r('GET', '/api/worklist', 'viewer', c => {
  const db = c.db, S = settings(db), n = (sql, ...p) => one(db, sql, ...p).n;
  const setup = [
    ['locations', 'Add godowns and rack locations', n('SELECT COUNT(*) n FROM locations')], ['suppliers', 'Add suppliers', n('SELECT COUNT(*) n FROM suppliers')],
    ['customers', 'Add customers', n('SELECT COUNT(*) n FROM customers')], ['items', 'Add items', n('SELECT COUNT(*) n FROM items')],
    ['readers', 'Add RFID readers', n('SELECT COUNT(*) n FROM readers')], ['stock', 'Load opening stock, or receive the first purchase order', n('SELECT COUNT(*) n FROM containers')]
  ].map(([key, label, count]) => ({ key, label, count, done: count > 0 }));
  const late = E.iso(c.now - S.return_overdue_days * 864e5);
  const todo = [
    ['High-priority exceptions', n(`SELECT COUNT(*) n FROM exceptions WHERE status='open' AND severity='high'`), 'exceptions', 'high'],
    ['Other open exceptions', n(`SELECT COUNT(*) n FROM exceptions WHERE status='open' AND severity<>'high'`), 'exceptions', 'medium'],
    ['Supplier deliveries being checked', n(`SELECT COUNT(*) n FROM arrivals WHERE status IN ('arrived','receiving')`), 'receiving', 'info'],
    ['Customer orders in progress', n(`SELECT COUNT(*) n FROM so WHERE status IN ('new','allocated','picking','loading')`), 'orders', 'info'],
    ['Customers with open orders but no map position', n(`SELECT COUNT(DISTINCT s.customer_id) n FROM so s JOIN customers c ON c.id=s.customer_id WHERE s.status NOT IN ('dispatched','cancelled') AND c.lat IS NULL`), 'route', 'medium'],
    ['Orders short of stock', n(`SELECT COUNT(*) n FROM so WHERE short=1 AND status NOT IN ('dispatched','cancelled')`), 'orders', 'medium'],
    ['Transfers on the way', n(`SELECT COUNT(*) n FROM transfers WHERE status='in_transit'`), 'transfers', 'info'],
    ['Stock audits to finish', n(`SELECT COUNT(*) n FROM audits WHERE status='open'`), 'audits', 'info'],
    ['Containers overdue from customers', n(`SELECT COUNT(*) n FROM containers WHERE status='dispatched' AND updated_at<?`, late), 'reports', 'medium'],
    ['Purchase orders waiting for goods', n(`SELECT COUNT(*) n FROM po WHERE status IN ('open','partial')`), 'pos', 'info']
  ].filter(x => x[1] > 0).map(([label, count, view, tone]) => ({ label, count, view, tone }));
  const activity = all(db, `SELECT s.ts,r.code reader,s.code,s.result,s.detail FROM scan_events s JOIN readers r ON r.id=s.reader_id WHERE s.result<>'duplicate' ORDER BY s.id DESC LIMIT 8`).map(x => ({ ...x, ts: new Date(x.ts).toISOString() }));
  return { setup, todo, activity };
});
r('GET', '/api/automation', 'viewer', c => ({ jobs: [...A.status(c.db), (() => { const S = settings(c.db), st = one(c.db, "SELECT last_run FROM automation_state WHERE job='autopilot'"), l = one(c.db, "SELECT ts,detail FROM automation_log WHERE job='autopilot' ORDER BY id DESC LIMIT 1"); return { job: 'autopilot', label: 'Autopilot: invoice, credit control, delivery planning, demand-based reorder levels, reminders', enabled: S.autopilot !== 'off', every_minutes: 1, last_run: st ? new Date(st.last_run).toISOString() : null, last_result: l || null }; })()], log: all(c.db, 'SELECT ts,job,detail FROM automation_log ORDER BY id DESC LIMIT 60') }));
r('POST', '/api/automation/:job/run', 'manager', c => {
  if (!A.JOBS[c.params.job]) throw new HttpError(404, 'Unknown job');
  return { results: A.tick({ db: c.db, now: c.now, user_id: c.user.id, backupDir: c.backupDir }, { force: [c.params.job] }) };
}, { write: false });
r('GET', '/api/scans', 'viewer', c => all(c.db, `SELECT s.id,datetime(s.ts/1000,'unixepoch') time,r.code reader,s.code,s.result,s.detail FROM scan_events s JOIN readers r ON r.id=s.reader_id ORDER BY s.id DESC LIMIT ${Math.min(Number(c.query.limit) || 100, 1000)}`), { csv: 'scans' });

/* ---------- billing ---------- */
const csvOnly = { csv: 'invoices' };
r('GET', '/api/invoices', 'viewer', c => B.listInvoices(c.db, c.query), csvOnly);
r('GET', '/api/invoices/:id', 'viewer', c => B.detail(c.db, int(c.params.id, 'id')));
r('POST', '/api/invoices', 'operator', c => B.createInvoice(ectx(c), c.body));
r('PUT', '/api/invoices/:id', 'operator', c => B.updateDraft(ectx(c), int(c.params.id, 'id'), c.body));
r('POST', '/api/orders/:id/bill', 'operator', c => {
  const so = one(c.db, 'SELECT * FROM so WHERE id=?', int(c.params.id, 'id')); if (!so) throw new HttpError(404, 'Order not found');
  if (so.status === 'cancelled') throw new HttpError(409, 'This order is cancelled');
  let ex = ST.invoiceOf(c.db, so.id); if (ex) return { id: ex.id, existing: true, issued: ex.status === 'issued' };
  PL.draftInvoices(ectx(c)); ex = ST.invoiceOf(c.db, so.id);
  if (!ex) throw new HttpError(422, one(c.db, 'SELECT inv_note n FROM so WHERE id=?', so.id)?.n || 'The invoice could not be drafted');
  return { id: ex.id, existing: false, issued: false };
});
r('POST', '/api/orders/:id/approve', 'manager', c => PL.approve(ectx(c), int(c.params.id, 'id'), { vehicle_no: c.body.vehicle_no, transporter_id: c.body.transporter_id, distance_km: c.body.distance_km }), { raw: true });
r('GET', '/api/orders/:id/review', 'viewer', c => {
  const id = int(c.params.id, 'id'), inv = ST.invoiceOf(c.db, id), rc = PL.reconcile(c.db, id);
  return { invoice: inv ? B.detail(c.db, inv.id) : null, check: rc.rows, extras: rc.extras, warnings: inv && inv.status === 'draft' ? AP.guard(ectx(c), inv.id) : [], note: one(c.db, 'SELECT inv_note n FROM so WHERE id=?', id)?.n || null };
});
r('GET', '/api/orders/:id/gate', 'viewer', c => PL.gateCheck(c.db, int(c.params.id, 'id')));
r('POST', '/api/orders/:id/gate-pass', 'operator', c => { if (c.body.force && !['manager', 'admin'].includes(c.user.role)) throw new HttpError(403, 'Only a manager can pass an order that does not match'); return PL.gatePass(ectx(c), int(c.params.id, 'id'), { force: !!c.body.force }); });
r('POST', '/api/orders/:id/delivered', 'operator', c => PL.delivered(ectx(c), int(c.params.id, 'id'), c.body));
r('POST', '/api/orders/:id/dispatch-bill', 'manager', c => PL.quickShip(ectx(c), int(c.params.id, 'id')), { raw: true });
r('GET', '/api/my-pick', 'operator', c => { tx(c.db, () => PL.sync(ectx(c))); return PK.mine(c.db, c.user, c.now); });
r('GET', '/api/pick-board', 'viewer', c => PK.board(c.db, c.now));

r('POST', '/api/orders/:id/invoice', 'operator', c => {
  const so = one(c.db, 'SELECT * FROM so WHERE id=?', int(c.params.id, 'id')); if (!so) throw new HttpError(404, 'Order not found');
  const ex = one(c.db, `SELECT id FROM invoices WHERE so_id=? AND kind='invoice' AND status!='cancelled'`, so.id); if (ex) return { id: ex.id, existing: true };
  return B.createInvoice(ectx(c), { customer_id: so.customer_id, so_id: so.id });
});
r('POST', '/api/invoices/:id/issue', 'manager', c => B.issue(ectx(c), int(c.params.id, 'id'), { vehicle_no: c.body.vehicle_no, transporter_id: c.body.transporter_id, distance_km: c.body.distance_km }), { raw: true });
r('POST', '/api/invoices/:id/einvoice', 'manager', c => B.requestEinvoice(ectx(c), int(c.params.id, 'id')), { raw: true });
r('POST', '/api/invoices/:id/ewb', 'operator', c => B.requestEwb(ectx(c), int(c.params.id, 'id'), c.body), { raw: true });
r('POST', '/api/invoices/:id/cancel', 'manager', c => B.cancel(ectx(c), int(c.params.id, 'id'), c.body.reason), { raw: true });
r('POST', '/api/invoices/:id/credit-note', 'manager', async c => {
  const e = ectx(c), id = tx(c.db, () => B.createNote(e, int(c.params.id, 'id'), c.body, 'credit').id);
  try { return { id, ...await B.issue(e, id, {}) }; } catch (x) { tx(c.db, () => { run(c.db, 'DELETE FROM invoice_lines WHERE invoice_id=?', id); run(c.db, 'DELETE FROM invoices WHERE id=? AND status=?', id, 'draft'); }); throw x; }
}, { raw: true });
r('GET', '/api/payments', 'viewer', c => all(c.db, `SELECT p.*,cu.name customer,i.number invoice FROM payments p JOIN customers cu ON cu.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id ${c.query.customer_id ? 'WHERE p.customer_id=' + int(c.query.customer_id, 'customer_id') : ''} ORDER BY p.id DESC LIMIT 300`), { csv: 'payments' });
r('POST', '/api/payments', 'manager', c => B.recordPayment(ectx(c), c.body));
r('GET', '/api/outstanding', 'viewer', c => B.outstanding(c.db, c.now), { csv: 'outstanding' });
r('GET', '/api/gst-report', 'manager', c => { const g = B.gstReport(c.db, dateOrNull(c.query.from), dateOrNull(c.query.to)); return c.query.format === 'csv' ? g.register : g; }, { csv: 'sales-register' });
r('POST', '/api/gsp/check', 'admin', c => require('./gsp').check(ectx(c)), { raw: true });
r('GET', '/api/suggest-brand', 'operator', c => BR.suggest(c.db, { customer_id: int(c.query.customer_id, 'customer_id'), item_id: int(c.query.item_id, 'item_id'), qty: Number(c.query.qty) || 1, role: c.user.role }));
r('POST', '/api/brand-feedback', 'operator', c => BR.feedback(ectx(c), { customer_id: int(c.body.customer_id, 'customer_id'), item_id: int(c.body.item_id, 'item_id'), answer: c.body.answer }));
r('POST', '/api/brands/autofill', 'admin', c => ({ updated: BR.autofill(c.db) }));
r('GET', '/api/brands/summary', 'manager', c => BR.summary(c.db));
/* ---------- customer website (public routes; the customer signs in with their own token) ---------- */
r('GET', '/api/shop/info', null, c => SH.info(c.db));
r('GET', '/api/shop/catalog', null, c => SH.catalog(c.db, c.query, SH.webUser(c.db, c.token)));
r('GET', '/api/shop/frequent', null, c => SH.frequent(c.db, SH.webUser(c.db, c.token)));
r('POST', '/api/shop/register', null, c => SH.register(c));
r('POST', '/api/shop/login', null, c => SH.login(c));
r('POST', '/api/shop/logout', null, c => SH.logout(c));
r('GET', '/api/shop/me', null, c => { const u = SH.webUser(c.db, c.token); if (!u) throw new HttpError(401, 'Please sign in'); return SH.me(u); });
r('PUT', '/api/shop/me', null, c => SH.updateMe(c));
r('POST', '/api/shop/password', null, c => SH.changePassword(c));
r('POST', '/api/shop/orders', null, c => SH.createOrder(c));
r('GET', '/api/shop/orders', null, c => SH.myOrders(c));
r('GET', '/api/shop/orders/:id', null, c => SH.myOrder(c, int(c.params.id, 'id')));
r('POST', '/api/shop/orders/:id/cancel', null, c => SH.cancelMine(c, int(c.params.id, 'id')));
/* staff side of the website */
r('GET', '/api/web-users', 'manager', c => SH.users(c.db));
r('POST', '/api/web-users/:id/approve', 'manager', c => SH.approve(c.db, int(c.params.id, 'id'), c.body.customer_id));
r('POST', '/api/web-users/:id/block', 'manager', c => { SH.setStatus(c.db, int(c.params.id, 'id'), 'blocked'); return { ok: true }; });
r('POST', '/api/web-users/:id/unblock', 'manager', c => { SH.setStatus(c.db, int(c.params.id, 'id'), 'active'); return { ok: true }; });
r('POST', '/api/web-users/:id/password', 'admin', c => { SH.resetPassword(c.db, int(c.params.id, 'id'), c.body.password); return { ok: true }; });
r('POST', '/api/items/:id/image', 'admin', c => SH.saveImage(c.mediaDir, c.db, int(c.params.id, 'id'), c.body.data));
r('PATCH', '/api/items/:id/web', 'admin', c => {
  const id = int(c.params.id, 'id'); exists(c.db, 'items', id, 'Item');
  if (c.body.web_visible !== undefined) run(c.db, 'UPDATE items SET web_visible=? WHERE id=?', c.body.web_visible ? 1 : 0, id);
  if (c.body.web_desc !== undefined) run(c.db, 'UPDATE items SET web_desc=? WHERE id=?', String(c.body.web_desc || '').trim().slice(0, 300) || null, id);
  return { ok: true };
});
r('GET', '/api/gsp-log', 'manager', c => all(c.db, 'SELECT id,ts,api,ref,ok,substr(response,1,300) response FROM gsp_log ORDER BY id DESC LIMIT 100'));
r('GET', '/api/billing/readiness', 'viewer', c => {
  const S = settings(c.db), n = q => one(c.db, q).n;
  const items = n('SELECT COUNT(*) n FROM items WHERE active=1'), cust = n('SELECT COUNT(*) n FROM customers');
  return { company_ready: !!(S.company_gstin && S.company_address && /^\d{6}$/.test(S.company_pincode)), gsp_mode: S.gsp_mode, einvoice_enabled: !!S.einvoice_enabled, items, priced: n('SELECT COUNT(*) n FROM items WHERE active=1 AND sale_price>0'), with_hsn: n('SELECT COUNT(*) n FROM items WHERE active=1 AND hsn IS NOT NULL'), with_gst: n('SELECT COUNT(*) n FROM items WHERE active=1 AND gst_rate IS NOT NULL'), customers: cust, cust_gstin: n('SELECT COUNT(*) n FROM customers WHERE gstin IS NOT NULL'), cust_address: n(`SELECT COUNT(*) n FROM customers WHERE address IS NOT NULL AND pincode IS NOT NULL`), default_gst_rate: S.default_gst_rate };
});

r('GET', '/api/price', 'viewer', c => { const it = one(c.db, 'SELECT * FROM items WHERE id=?', int(c.query.item_id, 'item_id')); if (!it) throw new HttpError(404, 'Item not found'); const p = B.priceFor(c.db, int(c.query.customer_id || 0, 'customer_id'), it); return { ...p, unit: it.unit, hsn: it.hsn, gst_rate: it.gst_rate ?? settings(c.db).default_gst_rate }; });
r('GET', '/api/billing/summary', 'viewer', c => {
  const today = B.day(c.now), month = today.slice(0, 8) + '01', S = settings(c.db);
  const sales = (a, b) => B.r2(one(c.db, `SELECT IFNULL(SUM(CASE WHEN kind='credit' THEN -total ELSE total END),0) t FROM invoices WHERE status='issued' AND date>=? AND date<=?`, a, b).t);
  const o = B.outstanding(c.db, c.now);
  return { today: sales(today, today), month: sales(month, today), outstanding: B.r2(o.reduce((s, x) => s + x.balance, 0)), overdue: B.r2(o.reduce((s, x) => s + x.overdue, 0)), drafts: one(c.db, `SELECT COUNT(*) n FROM invoices WHERE status='draft'`).n, web_pending: SH.pending(c.db), web_new: one(c.db, `SELECT COUNT(*) n FROM so WHERE source='web' AND status IN ('new','allocated')`).n, pending: one(c.db, `SELECT COUNT(*) n FROM decisions WHERE status='pending'`).n, edocs_failed: one(c.db, `SELECT COUNT(*) n FROM invoices WHERE status='issued' AND (einv_status='failed' OR ewb_status='failed')`).n, test_mode: S.gsp_mode === 'test', autopilot: S.autopilot };
});
/* ---------- autopilot ---------- */
r('GET', '/api/decisions', 'viewer', c => AP.list(c.db, c.query));
r('POST', '/api/decisions/:id/:answer', 'manager', c => { if (!['approve', 'reject'].includes(c.params.answer)) throw new HttpError(404, 'Unknown answer'); return AP.resolve(ectx(c), int(c.params.id, 'id'), c.params.answer, c.user.username); }, { raw: true });
r('GET', '/api/delivery-plan', 'viewer', c => AP.deliveryPlan(c.db, c.now));
r('POST', '/api/autopilot/run', 'manager', async c => ({ result: await AP.cycle(ectx(c), { force: true }) }), { raw: true });
r('POST', '/api/orders/:id/hold', 'manager', c => {
  const id = int(c.params.id, 'id'); if (!one(c.db, 'SELECT 1 x FROM so WHERE id=?', id)) throw new HttpError(404, 'Order not found');
  const on = !!c.body.hold; run(c.db, 'UPDATE so SET hold=?,hold_reason=? WHERE id=?', on ? 1 : 0, on ? String(c.body.reason || 'Held by ' + c.user.username).slice(0, 200) : null, id);
  AP.decide({ db: c.db, now: c.now }, { kind: 'manual', ref_type: 'order', ref_id: id, action: on ? 'Order held by a person' : 'Order released by a person', reason: c.user.username, auto: false });
  return { ok: true };
});

/* ---------- exceptions ---------- */
r('GET', '/api/exceptions', 'viewer', c => {
  const st = c.query.status || 'open';
  return all(c.db, `SELECT e.*,k.code container_code,rd.code reader FROM exceptions e LEFT JOIN containers k ON k.id=e.container_id LEFT JOIN readers rd ON rd.id=e.reader_id ${st === 'all' ? '' : 'WHERE e.status=?'} ORDER BY e.id DESC LIMIT 500`, ...(st === 'all' ? [] : [st]));
}, { csv: 'exceptions' });
r('POST', '/api/exceptions/:id/resolve', 'manager', c => E.resolveException(ectx(c), int(c.params.id, 'id'), c.body));
r('POST', '/api/sweep', 'manager', c => E.sweep(ectx(c)));

/* ---------- audits ---------- */
const expectedSet = (db, g, loc) => all(db, `SELECT id,code FROM containers WHERE godown_id=? AND status IN ('in_stock','allocated','packed') ${loc ? 'AND location_id=?' : ''}`, g, ...(loc ? [loc] : []));
r('GET', '/api/audits', 'viewer', c => all(c.db, 'SELECT a.*,g.name godown,(SELECT code FROM locations WHERE id=a.location_id) location FROM audits a JOIN godowns g ON g.id=a.godown_id ORDER BY a.id DESC LIMIT 100'));
r('POST', '/api/audits', 'manager', c => {
  const g = exists(c.db, 'godowns', int(c.body.godown_id, 'godown_id'), 'Godown');
  if (one(c.db, `SELECT 1 x FROM audits WHERE godown_id=? AND status='open'`, g)) throw new HttpError(409, 'An audit is already open for this godown');
  let loc = null;
  if (c.body.location_code) { loc = one(c.db, 'SELECT id FROM locations WHERE code=? AND godown_id=?', E.norm(c.body.location_code), g); if (!loc) bad('Location not found in this godown'); }
  const number = nextNo(c.db, 'AUD', 'AUD-');
  return { id: run(c.db, 'INSERT INTO audits(number,godown_id,location_id,started_at) VALUES(?,?,?,?)', number, g, loc?.id ?? null, new Date(c.now).toISOString()).lastInsertRowid, number };
});
function auditView(db, id) {
  const a = one(db, 'SELECT a.*,g.name godown,(SELECT code FROM locations WHERE id=a.location_id) location FROM audits a JOIN godowns g ON g.id=a.godown_id WHERE a.id=?', id);
  if (!a) throw new HttpError(404, 'Audit not found');
  const exp = expectedSet(db, a.godown_id, a.location_id), seen = new Set(all(db, 'SELECT container_id FROM audit_scans WHERE audit_id=?', id).map(x => x.container_id));
  a.expected_now = exp.length; a.scanned = seen.size;
  a.missing = exp.filter(x => !seen.has(x.id)).map(x => x.code);
  const expIds = new Set(exp.map(x => x.id));
  a.extra = [...seen].filter(x => !expIds.has(x)).length;
  return a;
}
r('GET', '/api/audits/:id', 'viewer', c => auditView(c.db, int(c.params.id, 'id')));
r('POST', '/api/audits/:id/scan', 'operator', c => {
  const id = int(c.params.id, 'id'), a = auditView(c.db, id);
  if (a.status !== 'open') throw new HttpError(409, 'Audit is closed');
  if (!Array.isArray(c.body.codes) || c.body.codes.length > 5000) bad('codes must be a list of up to 5000');
  let found = 0, unknown = 0;
  for (const raw of c.body.codes) {
    const x = one(c.db, 'SELECT id FROM containers WHERE code=?', E.norm(raw));
    if (!x) { unknown++; continue; }
    run(c.db, 'INSERT OR IGNORE INTO audit_scans(audit_id,container_id) VALUES(?,?)', id, x.id); found++;
  }
  const v = auditView(c.db, id);
  return { found, unknown, scanned: v.scanned, missing: v.missing.length };
});
r('POST', '/api/audits/:id/close', 'manager', c => {
  const id = int(c.params.id, 'id'), a = auditView(c.db, id);
  if (a.status !== 'open') throw new HttpError(409, 'Audit is already closed');
  const post = !!c.body.post_adjustments, ctx = ectx(c);
  const exp = a.expected_now, miss = a.missing.length;
  if (post) {
    for (const code of a.missing) {
      const k = one(c.db, 'SELECT * FROM containers WHERE code=?', code);
      E.setC(ctx, k.id, { status: 'adjusted_out', godown_id: null, location_id: null, order_id: null });
      E.move(ctx, k, 'audit_adjust', { from: a.godown_id, ref: a.number });
      E.raise(ctx, { type: 'AUDIT_VARIANCE', severity: 'medium', container_id: k.id, ref_type: 'audit', ref_id: id, detail: `${code} not found in ${a.godown} during ${a.number}` });
    }
    for (const x of all(c.db, 'SELECT k.* FROM audit_scans s JOIN containers k ON k.id=s.container_id WHERE s.audit_id=?', id)) {
      if (x.status === 'in_stock' && x.godown_id !== a.godown_id) { E.move(ctx, x, 'audit_found', { from: x.godown_id, to: a.godown_id, ref: a.number }); E.setC(ctx, x.id, { godown_id: a.godown_id, location_id: null, loc_confirmed: 0 }); }
    }
  }
  const accuracy = exp ? Math.round((exp - miss) / exp * 1000) / 10 : 100;
  run(c.db, `UPDATE audits SET status='closed',closed_at=?,expected=?,found=?,accuracy=? WHERE id=?`, new Date(c.now).toISOString(), exp, exp - miss, accuracy, id);
  return { expected: exp, found: exp - miss, missing: miss, accuracy, adjusted: post };
});

/* ---------- dashboard & reports ---------- */
r('GET', '/api/dashboard', 'viewer', c => {
  const db = c.db, S = settings(db), cnt = (sql, ...p) => one(db, sql, ...p).n, since = c.now - 864e5;
  const status = Object.fromEntries(all(db, 'SELECT status,COUNT(*) n FROM containers GROUP BY status').map(x => [x.status, x.n]));
  const scans = Object.fromEntries(all(db, 'SELECT result,COUNT(*) n FROM scan_events WHERE ts>=? GROUP BY result', since).map(x => [x.result, x.n]));
  const good = (scans.ok || 0), badn = (scans.rejected || 0) + (scans.unknown || 0);
  const today = E.day(c.now);
  return {
    stock_qty: one(db, `SELECT IFNULL(SUM(qty),0) n FROM containers WHERE status='in_stock'`).n,
    containers: status, scans24h: scans, read_quality: good + badn ? Math.round(good / (good + badn) * 1000) / 10 : null,
    open_exceptions: all(db, `SELECT type,COUNT(*) n FROM exceptions WHERE status='open' GROUP BY type`),
    orders: Object.fromEntries(all(db, 'SELECT status,COUNT(*) n FROM so GROUP BY status').map(x => [x.status, x.n])),
    by_godown: all(db, `SELECT g.name godown,COUNT(c.id) n FROM godowns g LEFT JOIN containers c ON c.godown_id=g.id AND c.status IN ('in_stock','allocated','packed','verified') GROUP BY g.id ORDER BY g.id`),
    expiring_30: cnt(`SELECT COUNT(*) n FROM containers WHERE status='in_stock' AND expiry BETWEEN ? AND ?`, today, E.day(c.now + 30 * 864e5)),
    expired: cnt(`SELECT COUNT(*) n FROM containers WHERE status='in_stock' AND expiry<?`, today),
    low_stock: all(db, `SELECT i.name,i.reorder_level,(SELECT COUNT(*) FROM containers WHERE item_id=i.id AND status='in_stock') available FROM items i WHERE i.active=1 AND i.reorder_level>0 AND available<i.reorder_level`),
    out_with_customers: status.dispatched || 0, overdue_days: S.return_overdue_days
  };
});
r('GET', '/api/tag-economics', 'viewer', c => {
  const db = c.db, S = settings(db), n = (sql, ...p) => one(db, sql, ...p).n;
  const repl = n('SELECT COUNT(*) n FROM tag_history'), tags = n('SELECT COUNT(*) n FROM containers') + repl, lost = n(`SELECT COUNT(*) n FROM containers WHERE status='lost'`);
  const returns = n(`SELECT COUNT(*) n FROM movements WHERE type='return'`), trips = n('SELECT IFNULL(SUM(cycles),0) n FROM containers');
  const spend = tags * S.tag_cost + (lost + repl) * S.tag_handling_cost;
  return {
    tags_issued: tags, tags_replaced: repl, tags_lost: lost, trips_dispatched: trips, trips_returned: returns, out_now: n(`SELECT COUNT(*) n FROM containers WHERE status='dispatched'`),
    recovery_rate_pct: returns + lost ? Math.round(returns / (returns + lost) * 1000) / 10 : null,
    avg_trips_per_tag: tags ? Math.round(trips / tags * 100) / 100 : null, tag_replacement_rate_pct: trips ? Math.round(repl / trips * 10000) / 100 : null,
    observed_loss_per_trip_pct: trips ? Math.round(lost / trips * 10000) / 100 : null,
    tag_cost: S.tag_cost, tag_spend_inr: spend, tag_cost_per_trip_inr: trips ? Math.round(spend / trips * 100) / 100 : null,
    note: 'Observed from live data. Early figures are unreliable until several hundred trips have been recorded.'
  };
});
const REPORTS = {
  stock: db => all(db, `SELECT i.sku,i.name item,g.name godown,COUNT(*) containers,SUM(c.qty) quantity,i.unit,MIN(c.expiry) earliest_expiry FROM containers c JOIN items i ON i.id=c.item_id JOIN godowns g ON g.id=c.godown_id WHERE c.status IN ('in_stock','allocated','packed','verified') GROUP BY i.id,g.id ORDER BY i.name,g.name`),
  expiry: (db, c) => all(db, `${cSelect} WHERE c.status IN ('in_stock','allocated','packed') AND c.expiry<=? ORDER BY c.expiry`, E.day(c.now + (Number(c.query.days) || 90) * 864e5)),
  containers: db => all(db, cSelect + ' ORDER BY c.id LIMIT 20000'),
  out_with_customers: db => all(db, `${cSelect} WHERE c.status='dispatched' ORDER BY c.updated_at`),
  movements: db => all(db, `SELECT m.ts,c.code,m.type,m.ref,fg.name from_godown,tg.name to_godown FROM movements m JOIN containers c ON c.id=m.container_id LEFT JOIN godowns fg ON fg.id=m.from_godown LEFT JOIN godowns tg ON tg.id=m.to_godown ORDER BY m.id DESC LIMIT 20000`),
  exceptions: db => all(db, `SELECT e.ts,e.type,e.severity,e.status,e.detail,e.resolved_note,e.resolved_at FROM exceptions e ORDER BY e.id DESC LIMIT 20000`),
  scans: db => all(db, `SELECT datetime(s.ts/1000,'unixepoch') time,r.code reader,s.code,s.result,s.detail FROM scan_events s JOIN readers r ON r.id=s.reader_id ORDER BY s.id DESC LIMIT 20000`),
  orders: db => all(db, soSelect + ' ORDER BY s.id DESC LIMIT 5000'),
  by_customer: db => all(db, `SELECT cu.name customer,COUNT(*) containers_out,MIN(c.updated_at) oldest_dispatch,CAST(julianday('now')-julianday(MIN(c.updated_at)) AS INTEGER) oldest_days FROM containers c JOIN customers cu ON cu.id=c.customer_id WHERE c.status='dispatched' GROUP BY cu.id ORDER BY containers_out DESC`),
  tag_replacements: db => all(db, `SELECT h.ts,h.old_code,h.new_code,h.reason,i.name item FROM tag_history h JOIN containers c ON c.id=h.container_id LEFT JOIN items i ON i.id=c.item_id ORDER BY h.id DESC LIMIT 20000`),
  read_quality: db => all(db, `SELECT r.code reader,r.zone,SUM(s.result='ok') good,SUM(s.result IN ('rejected','unknown')) problems,SUM(s.result='duplicate') repeats,ROUND(100.0*SUM(s.result='ok')/NULLIF(SUM(s.result IN ('ok','rejected','unknown')),0),1) good_pct FROM scan_events s JOIN readers r ON r.id=s.reader_id GROUP BY r.id ORDER BY r.code`),
  arrivals: db => all(db, arrSelect + ' ORDER BY a.id DESC LIMIT 5000'),
  reorder: db => all(db, `SELECT i.sku,i.name,i.reorder_level,(SELECT COUNT(*) FROM containers WHERE item_id=i.id AND status='in_stock') available FROM items i WHERE i.active=1 ORDER BY i.name`)
};
r('GET', '/api/reports/:name', 'viewer', c => { const f = REPORTS[c.params.name]; if (!f) throw new HttpError(404, 'Unknown report'); return f(c.db, c); }, { csv: 'report' });

r('GET', '/api/analytics', 'viewer', c => {
  const db = c.db, d30 = new Date(c.now - 30 * 864e5).toISOString();
  return {
    movements_per_day: all(db, `SELECT substr(ts,1,10) day,type,COUNT(*) n FROM movements WHERE ts>=? GROUP BY 1,2 ORDER BY 1`, d30),
    read_quality: REPORTS.read_quality(db),
    top_suppliers: all(db, `SELECT s.name supplier,COUNT(*) containers_received FROM grn_lines gl JOIN grns g ON g.id=gl.grn_id JOIN po p ON p.id=g.po_id JOIN suppliers s ON s.id=p.supplier_id WHERE gl.ts>=? GROUP BY s.id ORDER BY 2 DESC LIMIT 10`, d30),
    top_customers: all(db, `SELECT cu.name customer,COUNT(*) containers_dispatched FROM movements m JOIN containers c ON c.id=m.container_id JOIN so s ON s.number=m.ref JOIN customers cu ON cu.id=s.customer_id WHERE m.type='dispatch' AND m.ts>=? GROUP BY cu.id ORDER BY 2 DESC LIMIT 10`, d30),
    exceptions_by_type: all(db, `SELECT type,COUNT(*) n,SUM(status='open') still_open FROM exceptions WHERE ts>=? GROUP BY type ORDER BY n DESC`, d30),
    avg_days_out: one(db, `SELECT ROUND(AVG(julianday(r.ts)-julianday(d.ts)),1) days FROM movements r JOIN movements d ON d.container_id=r.container_id AND d.type='dispatch' AND d.id=(SELECT MAX(id) FROM movements WHERE container_id=r.container_id AND type='dispatch' AND id<r.id) WHERE r.type='return'`).days,
    stock_age: all(db, `SELECT CASE WHEN expiry<date('now') THEN 'expired' WHEN expiry<=date('now','+30 day') THEN '0-30 days' WHEN expiry<=date('now','+90 day') THEN '31-90 days' WHEN expiry<=date('now','+180 day') THEN '91-180 days' ELSE 'over 180 days' END bucket,COUNT(*) containers,ROUND(SUM(qty),1) quantity FROM containers WHERE status='in_stock' GROUP BY 1`)
  };
});

function match(method, path) {
  for (const rt of routes) {
    if (rt.method !== method) continue;
    const m = rt.re.exec(path);
    if (m) { const params = {}; rt.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); }); return { rt, params }; }
  }
  return null;
}
module.exports = { match, tx };
