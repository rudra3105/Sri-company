'use strict';
/* Billing: GST invoices, credit and debit notes, payments, outstanding and GST reports.
   Money is kept in rupees rounded to 2 decimals at every line, and each invoice is rounded to the nearest rupee. */
const { one, all, run, settings, HttpError, tx } = require('./db');
const G = require('./gsp');

const r2 = G.r2;
const day = ms => new Date(ms).toISOString().slice(0, 10);
const addDays = (d, n) => day(Date.parse(d + 'T00:00:00Z') + n * 864e5);
const bad = (m, s = 400) => { throw new HttpError(s, m); };
const RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];
const PREFIX = { invoice: 'INV', credit: 'CN', debit: 'DN' };
const fy = d => { const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)), a = m >= 4 ? y : y - 1; return String(a).slice(2) + String(a + 1).slice(2); };

/* Rate to use: the price list for the customer's type, otherwise what this customer paid last time, otherwise the item's list price. */
function priceFor(db, customer_id, item) {
  const ct = one(db, 'SELECT cust_type FROM customers WHERE id=?', customer_id);
  if (ct && ct.cust_type) { const pl = one(db, 'SELECT price FROM price_list WHERE cust_type=? AND item_id=?', ct.cust_type, item.id); if (pl && pl.price > 0) return { rate: pl.price, discount_pct: 0, source: 'price list ' + ct.cust_type }; }
  const last = one(db, `SELECT l.rate,l.discount_pct FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.customer_id=? AND l.item_id=? AND i.kind='invoice' AND i.status IN ('issued','draft') AND l.rate>0 ORDER BY i.id DESC LIMIT 1`, customer_id, item.id);
  if (last) return { rate: last.rate, discount_pct: last.discount_pct, source: 'last price to this customer' };
  return { rate: item.sale_price || 0, discount_pct: 0, source: item.sale_price ? 'list price' : 'no price set' };
}

function supplyOf(S, cust) {
  const sc = cust.state_code || (cust.gstin ? cust.gstin.slice(0, 2) : S.company_state_code);
  return { place: sc, supply: sc === S.company_state_code ? 'intra' : 'inter' };
}

function computeLine(S, supply, l) {
  const qty = Number(l.qty), rate = Number(l.rate), dp = Number(l.discount_pct || 0);
  if (!(qty > 0)) bad(`Quantity of "${l.description}" must be more than 0`);
  if (!(rate >= 0)) bad(`Rate of "${l.description}" must be a number`);
  if (!(dp >= 0 && dp <= 100)) bad('Discount must be between 0 and 100');
  const gross = qty * rate, taxable = r2(gross - gross * dp / 100), gst = Number(l.gst_rate);
  if (!RATES.includes(gst)) bad(`GST rate of "${l.description}" must be one of ${RATES.join(', ')}`);
  const cg = supply === 'intra' ? r2(taxable * gst / 200) : 0, ig = supply === 'inter' ? r2(taxable * gst / 100) : 0;
  return { ...l, qty, rate, discount_pct: dp, taxable, gst_rate: gst, cgst: cg, sgst: cg, igst: ig, total: r2(taxable + cg + cg + ig) };
}

function prepareLines(db, S, cust, supply, input) {
  if (!Array.isArray(input) || !input.length) bad('Add at least one line');
  if (input.length > 200) bad('At most 200 lines on one invoice');
  return input.map(l => {
    let item = null;
    if (l.item_id) { item = one(db, 'SELECT * FROM items WHERE id=?', Number(l.item_id)); if (!item) bad('Item not found'); }
    const description = String(l.description || (item && item.name) || '').trim().slice(0, 200);
    if (!description) bad('Every line needs an item or a description');
    let rate = l.rate, dp = l.discount_pct;
    if ((rate === undefined || rate === '' || rate === null) && item) { const p = priceFor(db, cust.id, item); rate = p.rate; if (dp === undefined) dp = p.discount_pct; }
    const gst = l.gst_rate !== undefined && l.gst_rate !== '' && l.gst_rate !== null ? Number(l.gst_rate) : item && item.gst_rate !== null && item.gst_rate !== undefined ? item.gst_rate : S.default_gst_rate;
    return computeLine(S, supply, { item_id: item ? item.id : null, description, hsn: String(l.hsn || (item && item.hsn) || '').trim() || null, qty: l.qty, unit: l.unit || (item && item.unit) || 'pcs', rate: rate ?? 0, discount_pct: dp || 0, gst_rate: gst });
  });
}

function totals(lines) {
  const t = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
  for (const l of lines) for (const k of Object.keys(t)) t[k] += l[k];
  for (const k of Object.keys(t)) t[k] = r2(t[k]);
  const raw = t.taxable + t.cgst + t.sgst + t.igst, total = Math.round(raw);
  return { ...t, round_off: r2(total - raw), total };
}

function saveLines(db, id, lines) {
  run(db, 'DELETE FROM invoice_lines WHERE invoice_id=?', id);
  for (const l of lines) run(db, 'INSERT INTO invoice_lines(invoice_id,item_id,description,hsn,qty,unit,rate,discount_pct,taxable,gst_rate,cgst,sgst,igst,total) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, l.item_id, l.description, l.hsn, l.qty, l.unit, l.rate, l.discount_pct, l.taxable, l.gst_rate, l.cgst, l.sgst, l.igst, l.total);
  const t = totals(lines);
  run(db, 'UPDATE invoices SET taxable=?,cgst=?,sgst=?,igst=?,round_off=?,total=? WHERE id=?', t.taxable, t.cgst, t.sgst, t.igst, t.round_off, t.total, id);
  return t;
}

function createInvoice(ctx, b) {
  const S = settings(ctx.db), cust = one(ctx.db, 'SELECT * FROM customers WHERE id=?', Number(b.customer_id));
  if (!cust) bad('Choose a customer');
  const sp = supplyOf(S, cust), date = b.date || day(ctx.now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) bad('Date must be YYYY-MM-DD');
  let input = b.lines;
  if (b.so_id && !input) input = linesFromOrder(ctx.db, Number(b.so_id));
  const lines = prepareLines(ctx.db, S, cust, sp.supply, input);
  const id = run(ctx.db, 'INSERT INTO invoices(kind,customer_id,so_id,date,place_of_supply,supply,note,source,created_at,vehicle_no,transporter_id,distance_km) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    'invoice', cust.id, b.so_id ? Number(b.so_id) : null, date, sp.place, sp.supply, b.note ? String(b.note).slice(0, 300) : null, b.source || 'manual', new Date(ctx.now).toISOString(), b.vehicle_no || null, b.transporter_id || null, Number(b.distance_km) || 0).lastInsertRowid;
  if (b.so_id) run(ctx.db, 'UPDATE invoices SET pay_mode=(SELECT payment_method FROM so WHERE id=?) WHERE id=?', Number(b.so_id), id);
  run(ctx.db, 'UPDATE invoices SET created_by=? WHERE id=?', (b.source === 'auto' ? 'Autopilot' : (ctx.user_id && one(ctx.db, 'SELECT username u FROM users WHERE id=?', ctx.user_id)?.u)) || null, id);
  saveLines(ctx.db, id, lines);
  return { id };
}

/* An order line is a number of units of the item. For items packed in fixed-size containers the billed quantity is units x pack size. */
function linesFromOrder(db, so_id) {
  const so = one(db, 'SELECT * FROM so WHERE id=?', so_id);
  if (!so) bad('Order not found', 404);
  return all(db, 'SELECT l.item_id,l.qty,l.req_qty,i.unit_qty FROM so_lines l JOIN items i ON i.id=l.item_id WHERE l.so_id=?', so_id).map(l => ({ item_id: l.item_id, qty: l.req_qty || (l.unit_qty > 0 ? l.qty * l.unit_qty : l.qty) }));
}

function updateDraft(ctx, id, b) {
  const inv = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', id);
  if (!inv) bad('Invoice not found', 404);
  if (inv.status !== 'draft') bad('Only a draft can be edited. Issued invoices are changed with a credit note.', 409);
  const S = settings(ctx.db), cust = one(ctx.db, 'SELECT * FROM customers WHERE id=?', b.customer_id ? Number(b.customer_id) : inv.customer_id), sp = supplyOf(S, cust);
  const date = b.date || inv.date;
  run(ctx.db, 'UPDATE invoices SET customer_id=?,date=?,place_of_supply=?,supply=?,note=?,vehicle_no=?,transporter_id=?,distance_km=?,hold_reason=NULL WHERE id=?', cust.id, date, sp.place, sp.supply, b.note !== undefined ? (String(b.note).slice(0, 300) || null) : inv.note, b.vehicle_no !== undefined ? b.vehicle_no : inv.vehicle_no, b.transporter_id !== undefined ? b.transporter_id : inv.transporter_id, b.distance_km !== undefined ? Number(b.distance_km) || 0 : inv.distance_km, id);
  if (b.lines) saveLines(ctx.db, id, prepareLines(ctx.db, S, cust, sp.supply, b.lines));
  return { id };
}

/* Things that must be right before an invoice can be issued. */
function problems(ctx, inv, lines, cust) {
  const S = settings(ctx.db), p = [];
  if (!lines.length) p.push('No lines');
  for (const l of lines) { if (!(l.rate > 0)) p.push(`No price for "${l.description}"`); if (!l.hsn && S.einvoice_enabled) p.push(`No HSN code for "${l.description}"`); }
  if (needsEinvoice(S, inv, cust)) p.push(...G.missing(S, inv, cust, false));
  return p;
}
const needsEinvoice = (S, inv, cust) => !!S.einvoice_enabled && !!cust.gstin && S.einvoice_min_total <= inv.total + 0 && inv.kind !== 'na';
const needsEwb = (S, inv, cust) => !!S.ewb_enabled && inv.kind !== 'credit' && inv.total > S.ewb_threshold;

function numberFor(ctx, kind, date) {
  const name = PREFIX[kind] + '-' + fy(date), S = settings(ctx.db), custom = kind === 'invoice' && S.invoice_prefix;
  run(ctx.db, 'INSERT OR IGNORE INTO seq(name,n) VALUES(?,0)', name);
  if (custom && S.invoice_start_no > 1) run(ctx.db, 'UPDATE seq SET n=? WHERE name=? AND n<?', S.invoice_start_no - 1, name, S.invoice_start_no - 1);
  run(ctx.db, 'UPDATE seq SET n=n+1 WHERE name=?', name);
  const n = one(ctx.db, 'SELECT n FROM seq WHERE name=?', name).n, f = fy(date);
  return custom ? `${S.invoice_prefix}-${f.slice(0, 2)}-${f.slice(2)}-${n}` : `${PREFIX[kind]}/${f}/${String(n).padStart(5, '0')}`;
}

/* Step 1 of issuing, inside a transaction: check, number, and mark issued. The e-invoice is requested separately because it calls the outside world. */
function issueLocal(ctx, id, { force = false } = {}) {
  const inv = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', id), S = settings(ctx.db);
  if (!inv) bad('Invoice not found', 404);
  if (inv.status !== 'draft') bad('This invoice is already issued', 409);
  const lines = all(ctx.db, 'SELECT * FROM invoice_lines WHERE invoice_id=?', id), cust = one(ctx.db, 'SELECT * FROM customers WHERE id=?', inv.customer_id);
  const pr = problems(ctx, inv, lines, cust);
  if (pr.length) bad('Cannot issue yet: ' + pr.join('; '), 422);
  const credit = cust.credit_days ?? S.default_credit_days;
  const number = numberFor(ctx, inv.kind, inv.date), want = needsEinvoice(S, inv, cust);
  run(ctx.db, `UPDATE invoices SET status='issued',number=?,due_date=?,issued_at=?,einv_status=?,ewb_status=? WHERE id=?`, number, inv.pay_mode === 'cod' ? inv.date : addDays(inv.date, credit), new Date(ctx.now).toISOString(), want ? 'pending' : 'na', 'na', id);
  return { number, einvoice: want };
}

/* Step 2: ask the government system (through the GSP) for the IRN. Safe to call again after a failure. */
async function requestEinvoice(ctx, id) {
  const inv = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', id);
  if (!inv || inv.status !== 'issued') bad('Invoice is not issued', 409);
  if (inv.irn) return { irn: inv.irn };
  const lines = all(ctx.db, 'SELECT * FROM invoice_lines WHERE invoice_id=?', id), cust = one(ctx.db, 'SELECT * FROM customers WHERE id=?', inv.customer_id);
  const S = settings(ctx.db), wantEwb = needsEwb(S, inv, cust) && !!(inv.vehicle_no || inv.transporter_id);
  try {
    const r = await G.generateIrn(ctx, inv, lines, cust, { ewb: wantEwb });
    run(ctx.db, `UPDATE invoices SET einv_status='done',irn=?,ack_no=?,ack_date=?,qr=?,einv_error=NULL WHERE id=?`, r.Irn, r.AckNo, r.AckDt, r.SignedQRCode, id);
    if (r.EwbNo) run(ctx.db, `UPDATE invoices SET ewb_status='done',ewb_no=?,ewb_date=?,ewb_valid=?,ewb_error=NULL WHERE id=?`, String(r.EwbNo), r.EwbDt || null, r.EwbValidTill || null, id);
    return { irn: r.Irn };
  } catch (e) { run(ctx.db, `UPDATE invoices SET einv_status='failed',einv_error=? WHERE id=?`, String(e.message).slice(0, 300), id); throw e; }
}

async function requestEwb(ctx, id, b = {}) {
  let inv = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', id);
  if (!inv || inv.status !== 'issued') bad('Invoice is not issued', 409);
  if (inv.ewb_no) return { ewb_no: inv.ewb_no };
  const S = settings(ctx.db), cust = one(ctx.db, 'SELECT * FROM customers WHERE id=?', inv.customer_id);
  const veh = String(b.vehicle_no ?? inv.vehicle_no ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (veh && !/^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/.test(veh)) bad('Vehicle number looks wrong. Example: TS09AB1234');
  if (!veh && !(b.transporter_id ?? inv.transporter_id)) bad('Enter a vehicle number, or a transporter ID if the transporter will add the vehicle later', 422);
  run(ctx.db, 'UPDATE invoices SET vehicle_no=?,transporter_id=?,distance_km=? WHERE id=?', veh || null, b.transporter_id ?? inv.transporter_id ?? null, Number(b.distance_km ?? inv.distance_km) || S.default_distance_km, id);
  inv = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', id);
  const lines = all(ctx.db, 'SELECT * FROM invoice_lines WHERE invoice_id=?', id), pr = G.missing(S, inv, cust, true);
  if (pr.length) { run(ctx.db, `UPDATE invoices SET ewb_status='failed',ewb_error=? WHERE id=?`, pr.join('; ').slice(0, 300), id); bad('Cannot create the e-way bill: ' + pr.join('; '), 422); }
  if (lines.some(l => !l.hsn)) { const m = 'Every item needs an HSN code for an e-way bill'; run(ctx.db, `UPDATE invoices SET ewb_status='failed',ewb_error=? WHERE id=?`, m, id); bad(m, 422); }
  try {
    const r = await G.generateEwb(ctx, inv, lines, cust);
    run(ctx.db, `UPDATE invoices SET ewb_status='done',ewb_no=?,ewb_date=?,ewb_valid=?,ewb_error=NULL WHERE id=?`, r.ewayBillNo, r.ewayBillDate, r.validUpto, id);
    return { ewb_no: r.ewayBillNo, valid_upto: r.validUpto };
  } catch (e) { run(ctx.db, `UPDATE invoices SET ewb_status='failed',ewb_error=? WHERE id=?`, String(e.message).slice(0, 300), id); throw e; }
}

/* Issue, then e-invoice, then (when asked or required) the e-way bill. Returns what happened so the screen can show it. */
async function issue(ctx, id, opts = {}) {
  const base = { db: ctx.db, now: ctx.now, user_id: ctx.user_id };
  const first = tx(ctx.db, () => { const r = issueLocal(base, id, opts); settleCredit(base, id); return r; }), out = { number: first.number, einvoice: null, ewb: null, warnings: [] };
  if (opts.vehicle_no || opts.transporter_id) {
    const veh = String(opts.vehicle_no || '').trim().toUpperCase().replace(/\s+/g, '');
    if (veh && !/^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/.test(veh)) out.warnings.push('Vehicle number looks wrong, so no e-way bill was made. Example: TS09AB1234');
    else run(ctx.db, 'UPDATE invoices SET vehicle_no=?,transporter_id=?,distance_km=? WHERE id=?', veh || null, opts.transporter_id || null, Number(opts.distance_km) || settings(ctx.db).default_distance_km, id);
  }
  if (first.einvoice) { try { out.einvoice = (await requestEinvoice(base, id)).irn; } catch (e) { out.warnings.push('E-invoice failed: ' + e.message); } }
  const inv = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', id), S = settings(ctx.db), cust = one(ctx.db, 'SELECT * FROM customers WHERE id=?', inv.customer_id);
  if (inv.ewb_no) out.ewb = inv.ewb_no;
  else if (opts.ewb !== false && needsEwb(S, inv, cust) && (inv.vehicle_no || inv.transporter_id || opts.vehicle_no)) { try { out.ewb = (await requestEwb(base, id, opts)).ewb_no; } catch (e) { out.warnings.push('E-way bill failed: ' + e.message); } }
  else if (needsEwb(S, inv, cust)) out.warnings.push('An e-way bill is needed for this value. Add the vehicle number to create it.');
  return out;
}

async function cancel(ctx, id, reason) {
  const base = { db: ctx.db, now: ctx.now };
  const inv = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', id);
  if (!inv) bad('Invoice not found', 404);
  if (inv.status === 'cancelled') bad('Already cancelled', 409);
  if (inv.status === 'draft') { tx(ctx.db, () => { run(ctx.db, 'DELETE FROM invoice_lines WHERE invoice_id=?', id); run(ctx.db, 'DELETE FROM invoices WHERE id=?', id); }); return { deleted: true }; }
  if (inv.paid > 0) bad('This invoice has payments. Issue a credit note instead.', 409);
  if (inv.kind === 'invoice' && one(ctx.db, `SELECT 1 x FROM invoices WHERE ref_invoice_id=? AND status='issued'`, id)) bad('This invoice has a credit note. Cancel that first.', 409);
  if (!reason || String(reason).trim().length < 3) bad('Write a short reason for cancelling');
  if (inv.irn && (ctx.now - Date.parse(inv.issued_at)) > 24 * 3600e3) bad('An IRN can only be cancelled within 24 hours of issue. Issue a credit note instead.', 409);
  if (inv.ewb_no) await G.cancelEwb(base, inv, reason);
  if (inv.irn) await G.cancelIrn(base, inv, reason);
  run(ctx.db, `UPDATE invoices SET status='cancelled',einv_status=CASE WHEN irn IS NOT NULL THEN 'cancelled' ELSE einv_status END,ewb_status=CASE WHEN ewb_no IS NOT NULL THEN 'cancelled' ELSE ewb_status END,note=? WHERE id=?`, ((inv.note ? inv.note + ' | ' : '') + 'Cancelled: ' + reason).slice(0, 300), id);
  return { cancelled: true };
}

/* A credit note returns some or all of an issued invoice: goods back, price corrections, discounts. */
function createNote(ctx, ref_id, b, kind = 'credit') {
  const ref = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', ref_id);
  if (!ref || ref.kind !== 'invoice' || ref.status !== 'issued') bad('A note can only be raised against an issued invoice', 409);
  const S = settings(ctx.db), cust = one(ctx.db, 'SELECT * FROM customers WHERE id=?', ref.customer_id);
  const orig = all(ctx.db, 'SELECT * FROM invoice_lines WHERE invoice_id=?', ref_id);
  let input;
  if (Array.isArray(b.lines) && b.lines.length) {
    input = b.lines.map(x => {
      const o = orig.find(l => l.id === Number(x.line_id)); if (!o) bad('That line is not on the invoice');
      const prior = one(ctx.db, `SELECT IFNULL(SUM(l.qty),0) q FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.ref_invoice_id=? AND i.kind='credit' AND i.status='issued' AND l.description=? AND l.rate=?`, ref_id, o.description, o.rate).q;
      if (kind === 'credit' && Number(x.qty) + prior > o.qty + 1e-9) bad(`You can credit at most ${r2(o.qty - prior)} of "${o.description}"`);
      return { ...o, qty: Number(x.qty), rate: x.rate !== undefined && x.rate !== '' ? Number(x.rate) : o.rate };
    });
  } else input = orig.map(o => ({ ...o }));
  if (!b.reason || String(b.reason).trim().length < 3) bad('Write the reason for the note');
  const sp = supplyOf(S, cust), lines = input.map(l => computeLine(S, sp.supply, { item_id: l.item_id, description: l.description, hsn: l.hsn, qty: l.qty, unit: l.unit, rate: l.rate, discount_pct: l.discount_pct, gst_rate: l.gst_rate }));
  const date = b.date || day(ctx.now);
  const id = run(ctx.db, 'INSERT INTO invoices(kind,customer_id,so_id,ref_invoice_id,date,place_of_supply,supply,note,source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)', kind, ref.customer_id, ref.so_id, ref_id, date, sp.place, sp.supply, String(b.reason).slice(0, 300), b.source || 'manual', new Date(ctx.now).toISOString()).lastInsertRowid;
  saveLines(ctx.db, id, lines);
  return { id };
}
function settleCredit(ctx, noteId) {
  const n = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', noteId);
  if (n.kind !== 'credit') return;
  const ref = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', n.ref_invoice_id), bal = r2(ref.total - ref.paid), use = Math.min(bal, n.total);
  run(ctx.db, 'UPDATE invoices SET paid=? WHERE id=?', r2(ref.paid + use), ref.id);
  run(ctx.db, 'UPDATE invoices SET paid=? WHERE id=?', n.total, noteId);
  if (n.total > use) run(ctx.db, 'INSERT INTO payments(customer_id,invoice_id,date,amount,mode,ref,note,created_at) VALUES(?,?,?,?,?,?,?,?)', n.customer_id, null, n.date, r2(n.total - use), 'credit_note', n.number, 'Credit left after note ' + n.number, new Date(ctx.now).toISOString());
}

function recordPayment(ctx, b) {
  const cust = one(ctx.db, 'SELECT id FROM customers WHERE id=?', Number(b.customer_id));
  if (!cust) bad('Choose a customer');
  let amt = r2(Number(b.amount)); if (!(amt > 0)) bad('Amount must be more than 0');
  const date = b.date || day(ctx.now), mode = ['cash', 'bank', 'upi', 'cheque'].includes(b.mode) ? b.mode : 'bank', ref = b.ref ? String(b.ref).slice(0, 60) : null, ts = new Date(ctx.now).toISOString();
  const put = (inv, a) => { run(ctx.db, 'INSERT INTO payments(customer_id,invoice_id,date,amount,mode,ref,note,created_at) VALUES(?,?,?,?,?,?,?,?)', cust.id, inv, date, a, mode, ref, b.note ? String(b.note).slice(0, 200) : null, ts); if (inv) run(ctx.db, 'UPDATE invoices SET paid=? WHERE id=?', r2(one(ctx.db, 'SELECT paid FROM invoices WHERE id=?', inv).paid + a), inv); };
  const applied = [];
  if (b.invoice_id) {
    const inv = one(ctx.db, 'SELECT * FROM invoices WHERE id=? AND customer_id=?', Number(b.invoice_id), cust.id);
    if (!inv || inv.status !== 'issued' || inv.kind === 'credit') bad('That invoice cannot take a payment', 409);
    const bal = r2(inv.total - inv.paid); if (amt > bal + 0.001) bad(`That invoice has only ${bal} left to pay`);
    put(inv.id, amt); applied.push({ invoice: inv.number, amount: amt }); amt = 0;
  } else {
    for (const inv of all(ctx.db, `SELECT * FROM invoices WHERE customer_id=? AND status='issued' AND kind!='credit' AND total-paid>0.001 ORDER BY date,id`, cust.id)) {
      if (amt <= 0) break;
      const use = Math.min(amt, r2(inv.total - inv.paid)); put(inv.id, use); applied.push({ invoice: inv.number, amount: use }); amt = r2(amt - use);
    }
    if (amt > 0) put(null, amt);
  }
  return { applied, advance: amt };
}

function listInvoices(db, q) {
  const w = [], p = [];
  if (q.kind) { w.push('i.kind=?'); p.push(q.kind); }
  if (q.status) { w.push('i.status=?'); p.push(q.status); }
  if (q.customer_id) { w.push('i.customer_id=?'); p.push(Number(q.customer_id)); }
  if (q.so_id) { w.push('i.so_id=?'); p.push(Number(q.so_id)); }
  if (q.from) { w.push('i.date>=?'); p.push(q.from); }
  if (q.to) { w.push('i.date<=?'); p.push(q.to); }
  if (q.due === '1') { w.push(`i.status='issued' AND i.kind!='credit' AND i.total-i.paid>0.001 AND i.due_date<?`); p.push(day(Date.now())); }
  return all(db, `SELECT i.*,c.name customer,c.gstin,(i.total-i.paid) balance,(SELECT number FROM invoices r WHERE r.id=i.ref_invoice_id) ref_number FROM invoices i JOIN customers c ON c.id=i.customer_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY i.id DESC LIMIT 500`, ...p);
}

function detail(db, id) {
  const inv = one(db, 'SELECT i.*,c.name customer,c.gstin,c.address,c.city,c.pincode,c.phone,c.state_code,c.contact_person FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?', id);
  if (!inv) bad('Invoice not found', 404);
  inv.lines = all(db, 'SELECT * FROM invoice_lines WHERE invoice_id=? ORDER BY id', id);
  inv.payments = all(db, 'SELECT * FROM payments WHERE invoice_id=? ORDER BY id', id);
  inv.notes = all(db, 'SELECT id,number,kind,total,status,date FROM invoices WHERE ref_invoice_id=? ORDER BY id', id);
  inv.balance = r2(inv.total - inv.paid);
  inv.order = inv.so_id ? one(db, 'SELECT id,number FROM so WHERE id=?', inv.so_id) : null;
  const S = settings(db); inv.test_mode = S.gsp_mode === 'test';
  inv.company = { name: S.company_name, gstin: S.company_gstin, address: S.company_address, pincode: S.company_pincode, phone: S.company_phone, email: S.company_email, bank: S.company_bank, terms: S.invoice_terms, certify: S.invoice_certify, city: S.company_city, bank_name: S.bank_name, bank_branch: S.bank_branch, bank_account: S.bank_account, bank_ifsc: S.bank_ifsc, pos_no: S.pos_no, state_code: S.company_state_code };
  inv.problems = inv.status === 'draft' ? problems({ db, now: Date.now() }, inv, inv.lines, one(db, 'SELECT * FROM customers WHERE id=?', inv.customer_id)) : [];
  inv.needs_einvoice = needsEinvoice(S, inv, inv), inv.needs_ewb = needsEwb(S, inv, inv);
  return inv;
}

function outstanding(db, now = Date.now()) {
  const today = day(now);
  return all(db, `SELECT c.id,c.name,c.phone,c.contact_person,c.credit_limit,c.credit_days,
    IFNULL(SUM(CASE WHEN i.status='issued' AND i.kind!='credit' THEN i.total END),0) billed,
    IFNULL(SUM(CASE WHEN i.status='issued' AND i.kind!='credit' THEN i.paid END),0) paid,
    IFNULL(SUM(CASE WHEN i.status='issued' AND i.kind!='credit' THEN i.total-i.paid END),0) balance,
    IFNULL(SUM(CASE WHEN i.status='issued' AND i.kind!='credit' AND i.due_date<? THEN i.total-i.paid END),0) overdue,
    IFNULL(SUM(CASE WHEN i.status='issued' AND i.kind!='credit' AND i.due_date<? AND i.due_date>=? THEN i.total-i.paid END),0) d30,
    IFNULL(SUM(CASE WHEN i.status='issued' AND i.kind!='credit' AND i.due_date<? AND i.due_date>=? THEN i.total-i.paid END),0) d60,
    IFNULL(SUM(CASE WHEN i.status='issued' AND i.kind!='credit' AND i.due_date<? THEN i.total-i.paid END),0) d90,
    (SELECT IFNULL(SUM(amount),0) FROM payments p WHERE p.customer_id=c.id AND p.invoice_id IS NULL) advance,
    MIN(CASE WHEN i.status='issued' AND i.kind!='credit' AND i.total-i.paid>0.001 THEN i.due_date END) oldest_due
    FROM customers c LEFT JOIN invoices i ON i.customer_id=c.id GROUP BY c.id HAVING billed>0 OR advance>0 ORDER BY overdue DESC, balance DESC`,
    today, today, addDays(today, -30), addDays(today, -30), addDays(today, -60), addDays(today, -60)).map(r => ({ ...r, billed: r2(r.billed), paid: r2(r.paid), balance: r2(r.balance), overdue: r2(r.overdue), d30: r2(r.d30), d60: r2(r.d60), d90: r2(r.d90) }));
}

function customerBalance(db, customer_id) {
  return r2(one(db, `SELECT IFNULL(SUM(total-paid),0) b FROM invoices WHERE customer_id=? AND status='issued' AND kind!='credit'`, customer_id).b);
}

/* Sales register and GST totals. Credit notes count as negative. */
function gstReport(db, from, to) {
  const f = from || '0000-01-01', t = to || '9999-12-31', sign = "CASE WHEN i.kind='credit' THEN -1 ELSE 1 END";
  const rows = all(db, `SELECT i.number,i.date,i.kind,c.name customer,c.gstin,i.place_of_supply,i.supply,${sign}*i.taxable taxable,${sign}*i.cgst cgst,${sign}*i.sgst sgst,${sign}*i.igst igst,${sign}*i.total total,i.irn,i.ewb_no FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='issued' AND i.date>=? AND i.date<=? ORDER BY i.date,i.id`, f, t);
  const byRate = all(db, `SELECT l.gst_rate rate,SUM(${sign}*l.taxable) taxable,SUM(${sign}*l.cgst) cgst,SUM(${sign}*l.sgst) sgst,SUM(${sign}*l.igst) igst FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.status='issued' AND i.date>=? AND i.date<=? GROUP BY l.gst_rate ORDER BY l.gst_rate`, f, t);
  const byHsn = all(db, `SELECT IFNULL(l.hsn,'(missing)') hsn,l.unit,l.gst_rate rate,SUM(${sign}*l.qty) qty,SUM(${sign}*l.taxable) taxable,SUM(${sign}*(l.cgst+l.sgst+l.igst)) tax FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.status='issued' AND i.date>=? AND i.date<=? GROUP BY l.hsn,l.unit,l.gst_rate ORDER BY l.hsn`, f, t);
  const sum = k => r2(rows.reduce((s, r) => s + r[k], 0));
  return { from: from || null, to: to || null, count: rows.length, taxable: sum('taxable'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'), total: sum('total'), by_rate: byRate.map(r => ({ ...r, taxable: r2(r.taxable), cgst: r2(r.cgst), sgst: r2(r.sgst), igst: r2(r.igst) })), by_hsn: byHsn.map(r => ({ ...r, qty: r2(r.qty), taxable: r2(r.taxable), tax: r2(r.tax) })), register: rows };
}

module.exports = { priceFor, createInvoice, updateDraft, issue, issueLocal, requestEinvoice, requestEwb, cancel, createNote, settleCredit, recordPayment, listInvoices, detail, outstanding, customerBalance, gstReport, linesFromOrder, problems, needsEinvoice, needsEwb, supplyOf, prepareLines, saveLines, totals, day, addDays, r2 };
