'use strict';
const sqlite = require('./sqlite');
const crypto = require('node:crypto');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS seq(name TEXT PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS godowns(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS locations(id INTEGER PRIMARY KEY, godown_id INTEGER NOT NULL REFERENCES godowns(id), code TEXT UNIQUE NOT NULL, capacity INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS readers(id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, godown_id INTEGER NOT NULL REFERENCES godowns(id), zone TEXT NOT NULL, kind TEXT NOT NULL, location_id INTEGER, key_hash TEXT, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL, shelf_days INTEGER NOT NULL DEFAULT 365, container_type TEXT NOT NULL DEFAULT 'steel', reorder_level INTEGER NOT NULL DEFAULT 0, unit TEXT NOT NULL DEFAULT 'kg', unit_qty REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS customers(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, phone TEXT, address TEXT);
CREATE TABLE IF NOT EXISTS po(id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, supplier_id INTEGER NOT NULL, godown_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS po_lines(id INTEGER PRIMARY KEY, po_id INTEGER NOT NULL, item_id INTEGER NOT NULL, qty INTEGER NOT NULL, batch_no TEXT, expiry TEXT);
CREATE TABLE IF NOT EXISTS grns(id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, po_id INTEGER NOT NULL, godown_id INTEGER NOT NULL, created_at TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0, arrival_id INTEGER);
CREATE TABLE IF NOT EXISTS arrivals(id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, po_id INTEGER NOT NULL, supplier_id INTEGER NOT NULL, godown_id INTEGER NOT NULL, vehicle_no TEXT, driver TEXT, invoice_no TEXT, note TEXT, arrived_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'arrived', verified_at TEXT, extra_untagged INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS grn_lines(id INTEGER PRIMARY KEY, grn_id INTEGER NOT NULL, container_id INTEGER NOT NULL, ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS containers(id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, item_id INTEGER, container_type TEXT NOT NULL, batch_no TEXT, expiry TEXT, qty REAL NOT NULL DEFAULT 0, tag_verified INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, godown_id INTEGER, location_id INTEGER, loc_confirmed INTEGER NOT NULL DEFAULT 0, po_id INTEGER, po_line_id INTEGER, order_id INTEGER, transfer_id INTEGER, customer_id INTEGER, cycles INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_c_status ON containers(status);
CREATE INDEX IF NOT EXISTS ix_c_item ON containers(item_id, godown_id, status);
CREATE INDEX IF NOT EXISTS ix_c_order ON containers(order_id);
CREATE INDEX IF NOT EXISTS ix_c_transfer ON containers(transfer_id);
CREATE TABLE IF NOT EXISTS so(id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, customer_id INTEGER NOT NULL, godown_id INTEGER, status TEXT NOT NULL DEFAULT 'new', short INTEGER NOT NULL DEFAULT 0, note TEXT, delivery_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, dispatched_at TEXT);
CREATE TABLE IF NOT EXISTS so_lines(id INTEGER PRIMARY KEY, so_id INTEGER NOT NULL, item_id INTEGER NOT NULL, qty INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dispatch_notes(id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, so_id INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS transfers(id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, from_godown INTEGER NOT NULL, to_godown INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'allocated', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scan_events(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, reader_id INTEGER NOT NULL, code TEXT NOT NULL, result TEXT NOT NULL, detail TEXT, container_id INTEGER);
CREATE INDEX IF NOT EXISTS ix_scan ON scan_events(reader_id, code, ts);
CREATE TABLE IF NOT EXISTS movements(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, container_id INTEGER NOT NULL, type TEXT NOT NULL, from_godown INTEGER, to_godown INTEGER, location_id INTEGER, ref TEXT, user_id INTEGER);
CREATE INDEX IF NOT EXISTS ix_mv ON movements(container_id);
CREATE TABLE IF NOT EXISTS exceptions(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, type TEXT NOT NULL, severity TEXT NOT NULL, ref_type TEXT, ref_id INTEGER, container_id INTEGER, reader_id INTEGER, detail TEXT, status TEXT NOT NULL DEFAULT 'open', resolved_by INTEGER, resolved_note TEXT, resolved_at TEXT);
CREATE INDEX IF NOT EXISTS ix_ex ON exceptions(status);
CREATE TABLE IF NOT EXISTS audits(id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, godown_id INTEGER NOT NULL, location_id INTEGER, status TEXT NOT NULL DEFAULT 'open', started_at TEXT NOT NULL, closed_at TEXT, expected INTEGER, found INTEGER, accuracy REAL);
CREATE TABLE IF NOT EXISTS tag_history(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, container_id INTEGER NOT NULL, old_code TEXT NOT NULL, new_code TEXT NOT NULL, reason TEXT NOT NULL, user_id INTEGER);
CREATE INDEX IF NOT EXISTS ix_th ON tag_history(old_code);
CREATE TABLE IF NOT EXISTS rfid_tests(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, tester TEXT, container_type TEXT NOT NULL, fill_state TEXT NOT NULL, tag_model TEXT NOT NULL, tag_position TEXT, attempts INTEGER NOT NULL, successes INTEGER NOT NULL, note TEXT);
CREATE TABLE IF NOT EXISTS audit_scans(audit_id INTEGER NOT NULL, container_id INTEGER NOT NULL, PRIMARY KEY(audit_id, container_id));
CREATE TABLE IF NOT EXISTS automation_state(job TEXT PRIMARY KEY, last_run INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS invoices(id INTEGER PRIMARY KEY, number TEXT UNIQUE, kind TEXT NOT NULL DEFAULT 'invoice', customer_id INTEGER NOT NULL, so_id INTEGER, ref_invoice_id INTEGER, date TEXT NOT NULL, due_date TEXT, place_of_supply TEXT, supply TEXT NOT NULL DEFAULT 'intra', status TEXT NOT NULL DEFAULT 'draft', taxable REAL NOT NULL DEFAULT 0, cgst REAL NOT NULL DEFAULT 0, sgst REAL NOT NULL DEFAULT 0, igst REAL NOT NULL DEFAULT 0, round_off REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, paid REAL NOT NULL DEFAULT 0, einv_status TEXT NOT NULL DEFAULT 'na', irn TEXT, ack_no TEXT, ack_date TEXT, qr TEXT, einv_error TEXT, ewb_status TEXT NOT NULL DEFAULT 'na', ewb_no TEXT, ewb_date TEXT, ewb_valid TEXT, ewb_error TEXT, vehicle_no TEXT, transporter_id TEXT, distance_km INTEGER NOT NULL DEFAULT 0, note TEXT, source TEXT NOT NULL DEFAULT 'manual', hold_reason TEXT, created_at TEXT NOT NULL, issued_at TEXT);
CREATE INDEX IF NOT EXISTS ix_inv_cu ON invoices(customer_id, status);
CREATE TABLE IF NOT EXISTS cust_brand_pref(customer_id INTEGER NOT NULL, grp TEXT NOT NULL, mode TEXT NOT NULL, brand TEXT, declines INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY(customer_id,grp));
CREATE TABLE IF NOT EXISTS brand_events(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, customer_id INTEGER NOT NULL, item_id INTEGER NOT NULL, answer TEXT NOT NULL, user_id INTEGER);
CREATE TABLE IF NOT EXISTS web_users(id INTEGER PRIMARY KEY, customer_id INTEGER, phone TEXT UNIQUE NOT NULL, name TEXT NOT NULL, business TEXT, email TEXT, gstin TEXT, address TEXT, city TEXT, pincode TEXT, salt TEXT NOT NULL, hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, last_login TEXT);
CREATE TABLE IF NOT EXISTS pick_tasks(id INTEGER PRIMARY KEY, so_id INTEGER NOT NULL, assignee_id INTEGER, status TEXT NOT NULL DEFAULT 'unassigned', priority TEXT NOT NULL DEFAULT 'normal', created_at TEXT NOT NULL, assigned_at TEXT, assigned_by INTEGER, due_at TEXT, started_at TEXT, done_at TEXT);
CREATE INDEX IF NOT EXISTS pick_tasks_so ON pick_tasks(so_id);
CREATE INDEX IF NOT EXISTS pick_tasks_st ON pick_tasks(status,assignee_id);
CREATE TABLE IF NOT EXISTS order_batches(id INTEGER PRIMARY KEY, hash TEXT NOT NULL, name TEXT, created_at TEXT NOT NULL, user_id INTEGER, orders INTEGER NOT NULL DEFAULT 0, first_no TEXT, last_no TEXT);
CREATE TABLE IF NOT EXISTS price_list(cust_type TEXT NOT NULL, item_id INTEGER NOT NULL, price REAL NOT NULL, PRIMARY KEY(cust_type,item_id));
CREATE TABLE IF NOT EXISTS web_sessions(token_hash TEXT PRIMARY KEY, web_user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invoice_lines(id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL, item_id INTEGER, description TEXT NOT NULL, hsn TEXT, qty REAL NOT NULL, unit TEXT, rate REAL NOT NULL, discount_pct REAL NOT NULL DEFAULT 0, taxable REAL NOT NULL DEFAULT 0, gst_rate REAL NOT NULL DEFAULT 0, cgst REAL NOT NULL DEFAULT 0, sgst REAL NOT NULL DEFAULT 0, igst REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_il_inv ON invoice_lines(invoice_id);
CREATE INDEX IF NOT EXISTS ix_il_item ON invoice_lines(item_id);
CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, invoice_id INTEGER, date TEXT NOT NULL, amount REAL NOT NULL, mode TEXT NOT NULL DEFAULT 'bank', ref TEXT, note TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_pay_cu ON payments(customer_id);
CREATE TABLE IF NOT EXISTS decisions(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, kind TEXT NOT NULL, ref_type TEXT, ref_id INTEGER, action TEXT NOT NULL, reason TEXT, status TEXT NOT NULL DEFAULT 'done', auto INTEGER NOT NULL DEFAULT 1, data TEXT, resolved_at TEXT, resolved_by TEXT);
CREATE INDEX IF NOT EXISTS ix_dec ON decisions(status, kind);
CREATE TABLE IF NOT EXISTS gsp_log(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, api TEXT NOT NULL, ref TEXT, ok INTEGER NOT NULL, request TEXT, response TEXT);
CREATE TABLE IF NOT EXISTS automation_log(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, job TEXT NOT NULL, detail TEXT);
`;

const DEFAULTS = {
  pick_auto_assign: '1', pick_base_sec: '90', pick_sec_per_container: '45', inv_auto_approve: '0', gate_requires_invoice: '1',
  company_name: 'Sri Company', dedupe_seconds: '5', auto_allocate: '1', auto_dispatch: '0', auto_putaway: '1',
  require_pack: '1', missed_read_minutes: '10', transfer_missing_hours: '24', return_overdue_days: '60',
  min_shelf_days: '0', tag_cost: '10', tag_handling_cost: '3', read_rate_target: '99.5',
  auto_issue_tags: '1', auto_verify_arrival: '0', arrival_close_minutes: '120', auto_expiry_alert: '1', expiry_alert_days: '30',
  auto_reorder: '1', reorder_cover: '2', cycle_count_days: '0', auto_backup: '1', backup_keep: '14', alert_webhook_url: '',
  company_gstin: '', company_address: '', company_state_code: '36', company_pincode: '', company_phone: '', company_email: '', company_bank: '', invoice_terms: 'Payment Terms - Payment is due within 30-45 days from date of Invoice (or as agreed upon at the time of contract in written), whichever is earlier, per Section 15 of the MSMED Act, 2006.\nMSME Status - We are Udyam-Registered: *UDYAM-TS-02-0021978* (Small Enterprise). Payments are governed by Sections 15, 16 & 23 of the MSMED Act, 2006, notwithstanding any contrary terms.\nTaxes - All applicable taxes (GST/TCS/etc.) are charged as per prevailing government regulations and reflected on the face of this invoice.\nDeductions - No deductions/set-offs permitted are meant to be done, except those mandated by law (TDS/TCS), which must be reported with supporting certificates.\nTitle & Delivery - Title and ownership of Goods / services shall pass to the buyer upon full receipt of payment. Delivery is meant to be done as per agreed PO/service agreement.\nReturns & Claims - For Quantity discrepancies, claims must be raised on the same day of delivery whereas for Quality issues claims shall be raised within 7 days of delivery. All claims must be in writing.\nInterest on Late Payment - Delayed payment attracts interest at 2% per month, or three times the RBI bank rate (compounded monthly) under Section 16, MSMED Act, 2006, whichever is higher, from the due date (as agreed between the parties) until payment.\nJurisdiction - All disputes are subject to the Jurisdiction of Hyderabad courts only, without prejudice to recourse before the MSE Facilitation Council under Section 18.\nE&OE - Post-IRN corrections will be made only via credit/debit note or IRP amendment, not manual alteration. We reserve the right to correct any typographical or calculation errors.\nQueries - For any clarification regarding this invoice, please contact: 9390216694', invoice_certify: 'I/We hereby certify that food/foods mentioned in this invoice is/are warranted to be of the nature & quality which it/these purports/ purported to be.', company_city: 'Hyderabad', bank_name: '', bank_branch: '', bank_account: '', bank_ifsc: '', pos_no: '', invoice_prefix: '', invoice_start_no: '0',
  default_gst_rate: '5', default_credit_days: '15', einvoice_enabled: '0', einvoice_min_total: '0', ewb_enabled: '1', ewb_threshold: '50000', default_distance_km: '15',
  web_enabled: '1', web_auto_approve: '0', web_prices_public: '0', web_min_order: '0', web_lead_days: '1', web_days_ahead: '7', web_tagline: 'Quality ingredients for bakeries, cafes and restaurants, delivered to your door.', web_cod_note: 'Pay in cash to our delivery person when your order arrives.', brand_suggest: '1', brand_list: 'MDH,Badshah,Everest,Catch', brand_unknown: 'suggest', brand_min_gain_pts: '2', brand_fixed_after: '4', brand_decline_limit: '2', gsp_mode: 'test', gsp_provider: 'cleartax', gsp_host: '', gsp_token: '', gsp_name: '', gsp_einv_url: '', gsp_ewb_url: '', gsp_client_id: '', gsp_client_secret: '', gsp_user: '', gsp_password: '',
  depot_name: 'Sri Company Godown', depot_lat: '17.290956', depot_lng: '78.410477', route_start_time: '08:00', route_speed_kmph: '22', route_stop_minutes: '10', route_road_factor: '1.3', route_max_stops: '30', geo_provider: 'off', geo_key: '',
  autopilot: 'auto', ap_auto_invoice: '1', ap_auto_issue: '1', ap_credit_hold: '1', ap_price_jump_pct: '25', ap_forecast_days: '30', ap_lead_days: '3', ap_slow_days: '45', ap_prep_minutes: '120', ap_auto_amount_limit: '200000'
};
const STRING_KEYS = new Set(['company_name', 'alert_webhook_url', 'company_gstin', 'company_address', 'company_state_code', 'company_pincode', 'company_phone', 'company_email', 'company_bank', 'invoice_terms', 'web_tagline', 'web_cod_note', 'brand_list', 'brand_unknown', 'invoice_certify', 'company_city', 'bank_name', 'bank_branch', 'bank_account', 'bank_ifsc', 'pos_no', 'invoice_prefix', 'gsp_mode', 'gsp_provider', 'gsp_host', 'gsp_token', 'gsp_name', 'gsp_einv_url', 'gsp_ewb_url', 'gsp_client_id', 'gsp_client_secret', 'gsp_user', 'gsp_password', 'autopilot', 'depot_name', 'route_start_time', 'geo_provider', 'geo_key']);
const NUMERIC = new Set(Object.keys(DEFAULTS).filter(k => !STRING_KEYS.has(k)));

const one = (db, sql, ...p) => db.prepare(sql).get(...p);
const all = (db, sql, ...p) => db.prepare(sql).all(...p);
const run = (db, sql, ...p) => db.prepare(sql).run(...p);

function open(file) {
  const db = sqlite.open(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(SCHEMA);
  const cols = t => all(db, `PRAGMA table_info(${t})`).map(c => c.name);
  for (const [t, c, def] of [['users', 'picker', 'INTEGER NOT NULL DEFAULT 0'], ['users', 'pick_xp', 'INTEGER NOT NULL DEFAULT 0'], ['so', 'inv_note', 'TEXT'], ['so', 'delivered_at', 'TEXT'], ['so', 'delivered_by', 'TEXT'], ['so', 'received_by', 'TEXT'], ['pick_tasks', 'allowed_sec', 'INTEGER'], ['pick_tasks', 'on_time', 'INTEGER'], ['pick_tasks', 'xp_delta', 'INTEGER'], ['so', 'source', "TEXT NOT NULL DEFAULT 'staff'"], ['so', 'payment_method', "TEXT NOT NULL DEFAULT 'credit'"], ['so', 'web_user_id', 'INTEGER'], ['so', 'ship_address', 'TEXT'], ['so', 'delivery_slot', 'TEXT'], ['so', 'customer_note', 'TEXT'], ['so', 'est_total', 'REAL'], ['so_lines', 'req_qty', 'REAL'], ['items', 'image', 'TEXT'], ['items', 'web_visible', 'INTEGER NOT NULL DEFAULT 1'], ['items', 'web_desc', 'TEXT'], ['invoices', 'pay_mode', 'TEXT'], ['invoices', 'created_by', 'TEXT'], ['customers', 'city', 'TEXT'], ['customers', 'cust_type', 'TEXT'], ['items', 'cost_price', 'REAL'], ['items', 'brand', 'TEXT'], ['items', 'grp', 'TEXT'], ['customers', 'brand_mode', "TEXT NOT NULL DEFAULT 'auto'"], ['items', 'default_supplier_id', 'INTEGER'], ['items', 'default_godown_id', 'INTEGER'], ['items', 'reorder_qty', 'INTEGER NOT NULL DEFAULT 0'], ['po', 'source', "TEXT NOT NULL DEFAULT 'manual'"], ['audits', 'source', "TEXT NOT NULL DEFAULT 'manual'"], ['scan_events', 'zone', 'TEXT'], ['items', 'category', 'TEXT'], ['items', 'hsn', 'TEXT'], ['items', 'gst_rate', 'REAL'], ['items', 'sale_price', 'REAL NOT NULL DEFAULT 0'], ['customers', 'contact_person', 'TEXT'], ['customers', 'map_location', 'TEXT'], ['customers', 'delivery_time', 'TEXT'], ['customers', 'gstin', 'TEXT'], ['customers', 'state_code', 'TEXT'], ['customers', 'pincode', 'TEXT'], ['customers', 'credit_days', 'INTEGER'], ['customers', 'credit_limit', 'REAL NOT NULL DEFAULT 0'], ['so', 'hold', 'INTEGER NOT NULL DEFAULT 0'], ['so', 'hold_reason', 'TEXT'], ['so', 'batch_id', 'INTEGER'], ['so', 'sig', 'TEXT'], ['customers', 'lat', 'REAL'], ['customers', 'lng', 'REAL'], ['customers', 'geo_src', 'TEXT'], ['customers', 'email', 'TEXT'], ['customers', 'delivery_notes', 'TEXT'], ['customers', 'service_min', 'INTEGER'], ['customers', 'area', 'TEXT'], ['customers', 'alt_phone', 'TEXT']])
    if (!cols(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
  for (const [k, v] of Object.entries(DEFAULTS)) run(db, 'INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)', k, v);
  ensureManualReaders(db);
  return db;
}
/* Every godown gets a built-in "manual" reader, so people can scan with a barcode scanner, a phone camera or the keyboard. */
function ensureManualReaders(db) {
  for (const g of all(db, 'SELECT id FROM godowns')) run(db, `INSERT OR IGNORE INTO readers(code,godown_id,zone,kind,key_hash) VALUES(?,?,'MOBILE','manual',NULL)`, 'MANUAL-G' + g.id, g.id);
}
const MODES = {
  manual: { auto_dispatch: 0, auto_verify_arrival: 0, require_pack: 1 },
  automatic: { auto_dispatch: 1, auto_verify_arrival: 1, require_pack: 1 }
};
function workMode(db) {
  const S = settings(db);
  for (const [m, p] of Object.entries(MODES)) if (Object.entries(p).every(([k, v]) => S[k] === v)) return m;
  return 'custom';
}
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
}
function settings(db) {
  const o = {};
  for (const r of all(db, 'SELECT key,value FROM settings')) o[r.key] = NUMERIC.has(r.key) ? Number(r.value) : r.value;
  return o;
}
function nextNo(db, name, prefix) {
  run(db, 'INSERT OR IGNORE INTO seq(name,n) VALUES(?,0)', name);
  run(db, 'UPDATE seq SET n=n+1 WHERE name=?', name);
  const n = one(db, 'SELECT n FROM seq WHERE name=?', name).n;
  return prefix + String(n).padStart(5, '0');
}
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
module.exports = { open, tx, settings, nextNo, one, all, run, HttpError, sha256, DEFAULTS, STRING_KEYS, ensureManualReaders, MODES, workMode };
