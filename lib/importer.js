'use strict';
/* Bulk import of master data and opening stock. All or nothing: if any row has a problem, nothing is saved. */
const crypto = require('node:crypto');
const { one, all, run, nextNo, tx, sha256, HttpError, ensureManualReaders } = require('./db');
const E = require('./engine');
const G = require('./geo');

const ZONES = ['DOCK_IN', 'DOCK_OUT', 'PACK', 'RETURN', 'RACK', 'ENCODE', 'MOBILE'];
const KINDS = ['rfid_fixed', 'rfid_gate', 'rfid_handheld', 'rfid_encoder', 'manual'];
class Rollback extends Error { constructor(r) { super('rollback'); this.result = r; } }

/* Column names that clients commonly use are accepted as they are, so their own Excel sheets import without editing. */
const ALIAS = { customer_type: 'cust_type', customertype: 'cust_type', customer_group: 'cust_type', price_group: 'cust_type', skucode: 'sku', sku_code: 'sku', cost: 'cost_price', purchase_price: 'cost_price', buying_price: 'cost_price', purchase_rate: 'cost_price', brand_name: 'brand', product_group: 'grp', group: 'grp', uom: 'unit', unit_of_measure: 'unit', number: 'phone', mobile: 'phone', mobile_no: 'phone', phone_number: 'phone', contact: 'phone', google_location: 'map_location', location_link: 'map_location', del_time: 'delivery_time', delivery_slot: 'delivery_time', price: 'sale_price', rate: 'sale_price', selling_price: 'sale_price', hsn_code: 'hsn', gst: 'gst_rate', gst_percent: 'gst_rate', 'gst_%': 'gst_rate', item: 'name', item_name: 'name', product: 'name', product_name: 'name', customer_name: 'name', customer: 'name', gst_no: 'gstin', gst_number: 'gstin', sku_code: 'sku', item_code: 'sku', pin: 'pincode', pin_code: 'pincode', state: 'state_code' };
const clean = row => { const o = {}; for (const [k, v] of Object.entries(row || {})) { const key = String(k).trim().toLowerCase().replace(/[\s-]+/g, '_'); o[ALIAS[key] || key] = v == null ? '' : String(v).trim(); } return o; };
const UOM = { kgs: 'kg', kg: 'kg', kilo: 'kg', pcs: 'pcs', pc: 'pcs', nos: 'pcs', btl: 'btl', bot: 'btl', bottle: 'btl', can: 'can', tin: 'tin', pkt: 'pkt', pkts: 'pkt', packet: 'pkt', jar: 'jar', ctn: 'ctn', carton: 'ctn', lit: 'ltr', ltr: 'ltr', litre: 'ltr', l: 'ltr', gm: 'g', gms: 'g', g: 'g', box: 'box' };
const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];
/* Accepts 16:00, 16:00:00, 4:00 PM, 4:00:00 PM or an Excel day fraction such as 0.6667. */
function normTime(v) {
  v = String(v || '').trim(); if (!v) return null;
  let m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?$/.exec(v);
  if (m) { let h = Number(m[1]); const mi = Number(m[2]), ap = (m[3] || '').toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0; if (h > 23 || mi > 59) throw new Error(`"delivery_time" ${v} is not a valid time`); return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0'); }
  if (/^0?\.\d+$|^0$|^1$/.test(v)) { const mins = Math.round(Number(v) * 1440); return String(Math.floor(mins / 60) % 24).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0'); }
  throw new Error(`"delivery_time" ${v} is not a valid time. Use a time such as 16:00`);
}
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const need = (r, k) => { if (!r[k]) throw new Error(`"${k}" is empty`); return r[k]; };
const whole = (v, k, min = 0) => { const n = Number(v); if (!Number.isInteger(n) || n < min) throw new Error(`"${k}" must be a whole number${min ? ' of at least ' + min : ''}`); return n; };
const dec = (v, k) => { const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(`"${k}" must be a number`); return n; };

function godownId(ctx, name, create) {
  let g = one(ctx.db, 'SELECT id FROM godowns WHERE lower(name)=lower(?)', name);
  if (!g && create) { g = { id: run(ctx.db, 'INSERT INTO godowns(name) VALUES(?)', name).lastInsertRowid }; ensureManualReaders(ctx.db); }
  if (!g) throw new Error(`godown "${name}" does not exist. Import locations first, or add the godown in Setup`);
  return g.id;
}

const KIND = {
  suppliers: { cols: ['name'], row(ctx, r) { const n = need(r, 'name'); if (one(ctx.db, 'SELECT 1 x FROM suppliers WHERE lower(name)=lower(?)', n)) return 'skip'; run(ctx.db, 'INSERT INTO suppliers(name) VALUES(?)', n); } },
  customer_locations: { cols: ['name', 'location'], row(ctx, r, out) {
    const n = need(r, 'name'), nk = s => String(s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
    if (!ctx._cmap) { ctx._cmap = new Map(); for (const c of all(ctx.db, 'SELECT id,name FROM customers')) ctx._cmap.set(nk(c.name), c.id); }
    const id = ctx._cmap.get(nk(n));
    if (!id) { out.push({ name: n, result: 'not a customer, left out' }); return 'skip'; }
    const text = r.location || r.map_location || ''; if (!text) return 'skip';
    const p = G.parseLocation(text);
    if (p) run(ctx.db, `UPDATE customers SET map_location=?,lat=?,lng=?,geo_src='sheet' WHERE id=?`, text.slice(0, 200), p.lat, p.lng, id);
    else run(ctx.db, 'UPDATE customers SET map_location=? WHERE id=?', text.slice(0, 200), id);
    out.push({ name: n, result: p ? 'exact position saved' : 'place name saved, position still needed' });
  } },
  customers: { cols: ['name', 'phone', 'address', 'contact_person', 'map_location', 'delivery_time', 'gstin', 'pincode', 'credit_days', 'credit_limit', 'city', 'state_code', 'cust_type'], row(ctx, r) {
    const n = need(r, 'name'); if (one(ctx.db, 'SELECT 1 x FROM customers WHERE lower(name)=lower(?)', n)) return 'skip';
    const g = (r.gstin || '').toUpperCase(); if (g && !GSTIN.test(g)) throw new Error(`GSTIN "${r.gstin}" is not in the correct format`);
    const cp = r.contact_person && r.contact_person !== '-' ? r.contact_person : null;
    const sc = g ? g.slice(0, 2) : (/^[0-9]{2}$/.test(r.state_code || '') ? r.state_code : null);
    run(ctx.db, 'INSERT INTO customers(name,phone,address,contact_person,map_location,delivery_time,gstin,state_code,pincode,credit_days,credit_limit,city,cust_type) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', n, r.phone || null, r.address || null, cp, r.map_location || null, normTime(r.delivery_time), g || null, sc, r.pincode || null, r.credit_days ? whole(r.credit_days, 'credit_days') : null, r.credit_limit ? dec(r.credit_limit, 'credit_limit') : 0, r.city || null, r.cust_type ? r.cust_type.toUpperCase().slice(0, 40) : null);
  } },
  locations: { cols: ['godown', 'code', 'capacity'], row(ctx, r) {
    const code = E.norm(need(r, 'code')), g = godownId(ctx, need(r, 'godown'), true);
    if (one(ctx.db, 'SELECT 1 x FROM locations WHERE code=?', code)) return 'skip';
    run(ctx.db, 'INSERT INTO locations(godown_id,code,capacity) VALUES(?,?,?)', g, code, r.capacity ? whole(r.capacity, 'capacity') : 0);
  } },
  items: { cols: ['sku', 'name', 'unit', 'category', 'hsn', 'gst_rate', 'sale_price', 'container_type', 'unit_qty', 'shelf_days', 'reorder_level', 'default_supplier', 'reorder_qty'], row(ctx, r) {
    const name = need(r, 'name'), unit = r.unit ? (UOM[r.unit.toLowerCase()] || r.unit.toLowerCase().slice(0, 10)) : 'kg';
    const type = (r.container_type || (['btl', 'jar'].includes(unit) ? 'glass' : ['kg', 'ltr', 'g'].includes(unit) ? 'steel' : 'other')).toLowerCase();
    if (!['steel', 'glass', 'other'].includes(type)) throw new Error('"container_type" must be steel, glass or other');
    if (r.sku ? one(ctx.db, 'SELECT 1 x FROM items WHERE sku=?', r.sku.toUpperCase()) : one(ctx.db, 'SELECT 1 x FROM items WHERE lower(name)=lower(?)', name)) return 'skip';
    const sku = r.sku ? r.sku.toUpperCase() : nextNo(ctx.db, 'SKU', 'SKU-');
    if (r.hsn && !/^[0-9]{4,8}$/.test(r.hsn)) throw new Error('"hsn" must be 4 to 8 digits');
    const gst = r.gst_rate === '' || r.gst_rate === undefined ? null : Number(String(r.gst_rate).replace('%', ''));
    if (gst !== null && !GST_RATES.includes(gst)) throw new Error('"gst_rate" must be one of ' + GST_RATES.join(', '));
    let sup = null;
    if (r.default_supplier) { sup = one(ctx.db, 'SELECT id FROM suppliers WHERE lower(name)=lower(?)', r.default_supplier); if (!sup) throw new Error(`supplier "${r.default_supplier}" does not exist. Import suppliers first`); }
    run(ctx.db, 'INSERT INTO items(sku,name,shelf_days,container_type,reorder_level,unit,unit_qty,default_supplier_id,reorder_qty,category,hsn,gst_rate,sale_price) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', sku, name, r.shelf_days ? whole(r.shelf_days, 'shelf_days', 1) : 365, type, r.reorder_level ? whole(r.reorder_level, 'reorder_level') : 0, unit, r.unit_qty ? dec(r.unit_qty, 'unit_qty') : 0, sup ? sup.id : null, r.reorder_qty ? whole(r.reorder_qty, 'reorder_qty') : 0, r.category || null, r.hsn || null, gst, r.sale_price ? dec(r.sale_price, 'sale_price') : 0);
  } },
  item_prices: { cols: ['sku', 'name', 'hsn', 'gst_rate', 'sale_price', 'cost_price', 'brand', 'grp', 'category', 'unit'], row(ctx, r) {
    const it = r.sku ? one(ctx.db, 'SELECT * FROM items WHERE sku=?', r.sku.toUpperCase()) : one(ctx.db, 'SELECT * FROM items WHERE lower(name)=lower(?)', need(r, 'name'));
    if (!it) throw new Error(`item "${r.sku || r.name}" not found. Import the item first`);
    if (r.hsn && !/^[0-9]{4,8}$/.test(r.hsn)) throw new Error('"hsn" must be 4 to 8 digits');
    const gst = r.gst_rate === '' || r.gst_rate === undefined ? undefined : Number(String(r.gst_rate).replace('%', ''));
    if (gst !== undefined && !GST_RATES.includes(gst)) throw new Error('"gst_rate" must be one of ' + GST_RATES.join(', '));
    run(ctx.db, 'UPDATE items SET hsn=COALESCE(?,hsn),gst_rate=COALESCE(?,gst_rate),sale_price=CASE WHEN ? IS NULL THEN sale_price ELSE ? END,category=COALESCE(?,category),unit=COALESCE(?,unit) WHERE id=?', r.hsn || null, gst === undefined ? null : gst, r.sale_price ? dec(r.sale_price, 'sale_price') : null, r.sale_price ? dec(r.sale_price, 'sale_price') : null, r.category || null, r.unit ? (UOM[r.unit.toLowerCase()] || r.unit.toLowerCase().slice(0, 10)) : null, it.id);
    if (r.cost_price) run(ctx.db, 'UPDATE items SET cost_price=? WHERE id=?', dec(r.cost_price, 'cost_price'), it.id);
    if (r.brand) run(ctx.db, 'UPDATE items SET brand=? WHERE id=?', r.brand.slice(0, 40), it.id);
    if (r.grp) run(ctx.db, 'UPDATE items SET grp=? WHERE id=?', r.grp.toUpperCase().slice(0, 80), it.id);
    require('./brands').autofill(ctx.db, it.id);
  } },
  price_list: { cols: ['cust_type', 'sku', 'price'], row(ctx, r) {
    const ct = need(r, 'cust_type').toUpperCase().slice(0, 40), it = r.sku ? one(ctx.db, 'SELECT id FROM items WHERE sku=?', r.sku.toUpperCase()) : null;
    if (!it) throw new Error(`item "${r.sku}" not found. Import the item first`);
    const price = dec(r.price || r.sale_price || need(r, 'price'), 'price');
    run(ctx.db, 'INSERT INTO price_list(cust_type,item_id,price) VALUES(?,?,?) ON CONFLICT(cust_type,item_id) DO UPDATE SET price=excluded.price', ct, it.id, price);
  } },
  customer_details: { cols: ['name', 'gstin', 'address', 'city', 'pincode', 'phone', 'contact_person', 'delivery_time', 'credit_days', 'credit_limit', 'map_location'], row(ctx, r) {
    const c = one(ctx.db, 'SELECT * FROM customers WHERE lower(name)=lower(?)', need(r, 'name'));
    if (!c) throw new Error(`customer "${r.name}" not found. Import the customer first`);
    const g = (r.gstin || '').toUpperCase(); if (g && !GSTIN.test(g)) throw new Error(`GSTIN "${r.gstin}" is not in the correct format`);
    run(ctx.db, 'UPDATE customers SET gstin=COALESCE(?,gstin),state_code=CASE WHEN ? IS NULL THEN state_code ELSE ? END,address=COALESCE(?,address),pincode=COALESCE(?,pincode),phone=COALESCE(?,phone),contact_person=COALESCE(?,contact_person),delivery_time=COALESCE(?,delivery_time),credit_days=COALESCE(?,credit_days),credit_limit=COALESCE(?,credit_limit),map_location=COALESCE(?,map_location),city=COALESCE(?,city) WHERE id=?', g || null, g || null, g ? g.slice(0, 2) : null, r.address || null, r.pincode || null, r.phone || null, r.contact_person || null, normTime(r.delivery_time), r.credit_days ? whole(r.credit_days, 'credit_days') : null, r.credit_limit ? dec(r.credit_limit, 'credit_limit') : null, r.map_location || null, r.city || null, c.id);
  } },
  readers: { cols: ['code', 'godown', 'zone', 'kind', 'rack_location'], row(ctx, r, out) {
    const code = E.norm(need(r, 'code')), zone = need(r, 'zone').toUpperCase(), kind = need(r, 'kind').toLowerCase();
    if (!ZONES.includes(zone)) throw new Error('"zone" must be one of ' + ZONES.join(', '));
    if (!KINDS.includes(kind)) throw new Error('"kind" must be one of ' + KINDS.join(', '));
    if (zone === 'MOBILE' && !['rfid_handheld', 'manual'].includes(kind)) throw new Error('A MOBILE reader must be rfid_handheld or manual');
    if (kind === 'manual' && zone !== 'MOBILE') throw new Error('A manual reader must use the MOBILE zone');
    const g = godownId(ctx, need(r, 'godown'), false);
    if (one(ctx.db, 'SELECT 1 x FROM readers WHERE code=?', code)) return 'skip';
    let loc = null;
    if (r.rack_location) { loc = one(ctx.db, 'SELECT id FROM locations WHERE code=? AND godown_id=?', E.norm(r.rack_location), g); if (!loc) throw new Error(`rack location "${r.rack_location}" not found in that godown`); }
    const key = crypto.randomBytes(24).toString('hex');
    run(ctx.db, 'INSERT INTO readers(code,godown_id,zone,kind,location_id,key_hash) VALUES(?,?,?,?,?,?)', code, g, zone, kind, loc?.id ?? null, sha256(key));
    out.push({ code, api_key: key });
  } },
  stock: { cols: ['sku', 'godown', 'location', 'containers', 'batch_no', 'expiry', 'kg_per_container'], row(ctx, r, out) {
    const it = one(ctx.db, 'SELECT * FROM items WHERE sku=?', need(r, 'sku').toUpperCase());
    if (!it) throw new Error(`item "${r.sku}" does not exist. Import items first`);
    const g = godownId(ctx, need(r, 'godown'), false), n = whole(need(r, 'containers'), 'containers', 1);
    if (n > 2000) throw new Error('at most 2000 containers per row');
    let loc = null;
    if (r.location) { loc = one(ctx.db, 'SELECT id FROM locations WHERE code=? AND godown_id=?', E.norm(r.location), g); if (!loc) throw new Error(`location "${r.location}" not found in that godown`); }
    if (r.expiry && !/^\d{4}-\d{2}-\d{2}$/.test(r.expiry)) throw new Error('"expiry" must be YYYY-MM-DD');
    const expiry = r.expiry || E.day(ctx.now + it.shelf_days * 864e5), batch = r.batch_no || 'OPEN-' + E.day(ctx.now).replace(/-/g, ''), kg = r.kg_per_container ? dec(r.kg_per_container, 'kg_per_container') : it.unit_qty;
    for (let i = 0; i < n; i++) {
      const code = 'SRI-' + (Number(nextNo(ctx.db, 'TAG', '').replace(/^0+/, '')) + 100000).toString(36).toUpperCase().padStart(6, '0');
      const id = run(ctx.db, `INSERT INTO containers(code,item_id,container_type,batch_no,expiry,qty,status,godown_id,location_id,loc_confirmed,created_at,updated_at) VALUES(?,?,?,?,?,?,'in_stock',?,?,0,?,?)`, code, it.id, it.container_type, batch, expiry, kg, g, loc?.id ?? null, E.iso(ctx.now), E.iso(ctx.now)).lastInsertRowid;
      E.move(ctx, { id }, 'opening_stock', { to: g, loc: loc?.id, ref: 'Opening stock import' });
      out.push({ code, sku: it.sku, item: it.name, godown: r.godown, location: r.location || '', batch_no: batch, expiry });
    }
  } }
};

function run_import(ctx, kind, rows, dryRun) {
  const k = KIND[kind];
  if (!k) throw new HttpError(404, 'Unknown import type');
  if (!Array.isArray(rows) || !rows.length) throw new HttpError(400, 'No rows to import');
  if (rows.length > 20000) throw new HttpError(400, 'At most 20000 rows at a time');
  const errors = [], out = [];
  let created = 0, skipped = 0;
  try {
    tx(ctx.db, () => {
      rows.forEach((raw, i) => {
        try { const res = k.row(ctx, clean(raw), out); if (res === 'skip') skipped++; else created++; }
        catch (e) { errors.push({ row: i + 2, message: e.message }); }
      });
      if (kind === 'items' && !errors.length && !dryRun) require('./brands').autofill(ctx.db);
      if (errors.length || dryRun) throw new Rollback({ ok: !errors.length, dry_run: !!dryRun, created, skipped, errors, created_items: errors.length ? [] : out });
    });
  } catch (e) { if (e instanceof Rollback) return e.result; throw e; }
  return { ok: true, dry_run: false, created, skipped, errors: [], created_items: out };
}
module.exports = { run_import, KIND };
