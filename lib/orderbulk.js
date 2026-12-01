'use strict';
/* Orders for many customers from one sheet. Columns: Customer name, Customer no., SKU Code, SKU Name, Qty (and, if wanted, Delivery date).
   Every row must agree with the master data: the number must belong to the named customer and the SKU code must belong to the named item.
   The preview and the real run use this same code, so what you check is exactly what is created. */
const crypto = require('node:crypto');
const { one, all, run, nextNo, settings, HttpError } = require('./db');
const B = require('./billing');
const E = require('./engine');

const key = s => String(s == null ? '' : s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
const COLS = {
  cname: ['customername', 'customer', 'party', 'partyname', 'customername1'],
  cno: ['customerno', 'customernumber', 'customernum', 'customerphone', 'customermobile', 'mobileno', 'mobile', 'phone', 'phoneno', 'customerid', 'customercode'],
  sku: ['skucode', 'sku', 'itemcode', 'productcode'],
  sname: ['skuname', 'itemname', 'item', 'productname', 'product', 'skudescription', 'description'],
  qty: ['qty', 'quantity', 'orderqty', 'orderquantity'],
  date: ['deliverydate', 'deldate', 'date', 'deliveryon'],
  note: ['note', 'remarks', 'remark']
};
const LABEL = { cname: 'Customer name', cno: 'Customer no.', sku: 'SKU Code', sname: 'SKU Name', qty: 'Qty' };
const digits = v => String(v == null ? '' : v).replace(/\.0+$/, '').replace(/\D/g, '').slice(-10);

function mapHeaders(rows) {
  const have = new Set(); for (const r of rows.slice(0, 50)) for (const k of Object.keys(r || {})) have.add(key(k));
  const col = {}; for (const [f, names] of Object.entries(COLS)) { const hit = names.find(n => have.has(n)); if (hit) col[f] = hit; }
  const miss = Object.keys(LABEL).filter(f => !col[f]);
  if (miss.length) throw new HttpError(400, 'The sheet is missing: ' + miss.map(f => LABEL[f]).join(', ') + '. The first row must have the columns Customer name, Customer no., SKU Code, SKU Name, Qty.');
  return col;
}
function parseDate(v) {
  const t = String(v || '').trim(); if (!t) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t); if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t);
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return y + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0'); }
  return undefined;
}

function check(ctx, rows, o = {}) {
  const db = ctx.db, col = mapHeaders(rows), S = settings(db), today = E.day(ctx.now);
  const custs = all(db, 'SELECT id,name,phone,credit_limit FROM customers'), byPhone = new Map(), byName = new Map();
  for (const c of custs) { const p = digits(c.phone); if (p) (byPhone.get(p) || byPhone.set(p, []).get(p)).push(c); const k = key(c.name); (byName.get(k) || byName.set(k, []).get(k)).push(c); }
  const items = all(db, 'SELECT id,sku,name,unit,unit_qty,sale_price FROM items WHERE active=1'), bySku = new Map(items.map(i => [i.sku.toUpperCase(), i])), byItemName = new Map();
  for (const i of items) { const k = key(i.name); if (!byItemName.has(k)) byItemName.set(k, i); }
  const groups = new Map(), problems = [];
  const gget = (id, label, number) => { const k = id || 'x:' + key(label) + '|' + digits(number); if (!groups.has(k)) groups.set(k, { customer_id: id || null, name: label, number: digits(number), rows: new Map(), problems: [], warnings: [], dates: new Set(), notes: new Set() }); return groups.get(k); };
  const bad = (g, row, message) => { g.problems.push({ row, message }); problems.push({ row, customer: g.name, message }); };
  let seen = 0;
  rows.forEach((raw, n) => {
    const o2 = {}; for (const [k, v] of Object.entries(raw || {})) o2[key(k)] = v == null ? '' : String(v).trim();
    const nm = o2[col.cname], no = o2[col.cno], sku = o2[col.sku], sn = o2[col.sname], qt = o2[col.qty];
    if (!nm && !no && !sku && !sn && !qt) return;
    seen++; const row = n + 2;
    /* Customer: the number and the name must point to the same customer. */
    let c = null, g, cerr = '';
    if (!nm) cerr = 'Customer name is empty';
    else if (no && !digits(no)) cerr = `Customer no. "${no}" is not a number`;
    else if (no) {
      const hits = byPhone.get(digits(no)) || [];
      if (!hits.length) cerr = `Customer no. ${digits(no)} is not in the customer list`;
      else { c = hits.find(x => key(x.name) === key(nm)); if (!c) cerr = `Customer no. ${digits(no)} belongs to "${hits[0].name}", but the sheet says "${nm}"`; }
    } else {
      const hits = byName.get(key(nm)) || [];
      if (hits.length === 1) c = hits[0]; else cerr = hits.length ? `"${nm}" matches ${hits.length} customers. Add the Customer no.` : `Customer "${nm}" is not in the customer list`;
    }
    g = gget(c && c.id, c ? c.name : nm, no);
    if (c && !no && !g.warnings.includes('No customer number in the sheet. Matched by name.')) g.warnings.push('No customer number in the sheet. Matched by name.');
    if (cerr) { bad(g, row, cerr); return; }
    /* Item: the SKU code and the SKU name must point to the same item. */
    let it = null, ierr = '';
    if (!sku) ierr = 'SKU Code is empty';
    else { it = bySku.get(sku.toUpperCase()); if (!it) { const alt = sn && byItemName.get(key(sn)); ierr = `SKU ${sku} is not in the item list` + (alt ? `. Did you mean ${alt.sku} (${alt.name})?` : ''); } }
    if (it && sn && key(sn) !== key(it.name) && !o.allowNameDiff) ierr = `SKU ${it.sku} is "${it.name}", but the sheet says "${sn}"`;
    if (ierr) { bad(g, row, ierr); return; }
    const q = Number(String(qt).replace(/,/g, ''));
    if (!(q > 0) || q > 100000) { bad(g, row, `Qty "${qt}" must be a number above 0`); return; }
    const d = col.date ? parseDate(o2[col.date]) : null;
    if (d === undefined) { bad(g, row, `Delivery date "${o2[col.date]}" is not a date. Use DD/MM/YYYY`); return; }
    if (d && d < today) { bad(g, row, `Delivery date ${d} is in the past`); return; }
    if (d) g.dates.add(d); if (col.note && o2[col.note]) g.notes.add(o2[col.note]);
    const ln = g.rows.get(it.id);
    if (ln) { ln.qty += q; ln.rows.push(row); if (!g.warnings.some(w => w.startsWith('SKU ' + it.sku + ' '))) g.warnings.push(`SKU ${it.sku} appears more than once. Quantities added together.`); }
    else g.rows.set(it.id, { item: it, qty: q, rows: [row] });
  });
  if (!seen) throw new HttpError(400, 'No order rows found in the sheet');
  const out = [];
  for (const g of groups.values()) {
    if (g.dates.size > 1) g.problems.push({ row: 0, message: 'This customer has more than one delivery date. Use one date per customer.' }), problems.push({ row: 0, customer: g.name, message: 'More than one delivery date for ' + g.name });
    const date = o.deliveryDate || [...g.dates][0] || null;
    const lines = [...g.rows.values()].map(l => { const p = g.customer_id ? B.priceFor(db, g.customer_id, l.item) : { rate: 0 }, rate = p.rate * (1 - (p.discount_pct || 0) / 100); return { item_id: l.item.id, sku: l.item.sku, item: l.item.name, unit: l.item.unit, qty: l.qty, rows: l.rows, rate: rate > 0 ? Math.round(rate * 100) / 100 : null, amount: rate > 0 ? Math.round(rate * l.qty * 100) / 100 : null }; }).sort((a, b) => a.rows[0] - b.rows[0]);
    const sig = g.customer_id ? crypto.createHash('sha256').update(JSON.stringify([g.customer_id, date, lines.map(l => [l.item_id, l.qty]).sort((a, b) => a[0] - b[0])])).digest('hex').slice(0, 32) : null;
    const dup = sig && one(db, `SELECT number FROM so WHERE sig=? AND status NOT IN ('dispatched','cancelled') ORDER BY id DESC LIMIT 1`, sig);
    const np = lines.filter(l => !l.rate).length; if (np) g.warnings.push(`${np} item(s) have no price for this customer. The invoice cannot be made until a price is set.`);
    out.push({ customer_id: g.customer_id, name: g.name, number: g.number, delivery_date: date, note: [...g.notes].join('; ') || null, lines, problems: g.problems, warnings: g.warnings, sig, status: g.problems.length ? 'problem' : dup ? 'duplicate' : 'ready', duplicate_of: dup ? dup.number : null, est_total: Math.round(lines.reduce((s, l) => s + (l.amount || 0), 0) * 100) / 100 });
  }
  out.sort((a, b) => (a.status === 'problem' ? 0 : 1) - (b.status === 'problem' ? 0 : 1) || a.name.localeCompare(b.name));
  const count = s => out.filter(x => x.status === s).length;
  return { customers: out, problems, summary: { rows: seen, customers: out.length, ready: count('ready'), with_problems: count('problem'), duplicates: count('duplicate'), lines: out.reduce((s, x) => s + x.lines.length, 0), est_total: Math.round(out.filter(x => x.status === 'ready').reduce((s, x) => s + x.est_total, 0) * 100) / 100, no_price: out.filter(x => x.status === 'ready').reduce((s, x) => s + x.lines.filter(l => !l.rate).length, 0) } };
}

function createSO(ctx, x, batch_id, godown_id) {
  const t = new Date(ctx.now).toISOString(), number = nextNo(ctx.db, 'SO', 'SO-');
  const id = run(ctx.db, 'INSERT INTO so(number,customer_id,godown_id,note,delivery_date,created_at,updated_at,batch_id,sig) VALUES(?,?,?,?,?,?,?,?,?)', number, x.customer_id, godown_id || null, x.note, x.delivery_date, t, t, batch_id, x.sig).lastInsertRowid;
  for (const l of x.lines) run(ctx.db, 'INSERT INTO so_lines(so_id,item_id,qty,req_qty) VALUES(?,?,?,?)', id, l.item_id, l.item_unit_qty > 0 ? Math.max(1, Math.ceil(l.qty / l.item_unit_qty)) : Math.max(1, Math.ceil(l.qty)), l.qty);
  if (settings(ctx.db).auto_allocate) E.allocateOrder(ctx, id);
  return { id, number };
}

/* opts: dryRun, onlyClean (create the customers that have no problem and leave the rest), allowNameDiff, deliveryDate, godown_id, name */
function bulk(ctx, rows, o = {}) {
  if (!Array.isArray(rows) || !rows.length) throw new HttpError(400, 'The sheet has no rows');
  if (rows.length > 5000) throw new HttpError(400, 'At most 5000 rows in one sheet');
  const r = check(ctx, rows, o);
  if (o.dryRun) return { ok: !r.summary.with_problems, dry_run: true, ...r };
  if (r.summary.with_problems && !o.onlyClean) return { ok: false, blocked: true, dry_run: false, created: [], ...r, message: 'Nothing was created, because some rows do not match. Fix them in the sheet and upload again, or create only the customers that are clean.' };
  const todo = r.customers.filter(x => x.status === 'ready');
  if (!todo.length) return { ok: false, blocked: true, created: [], ...r, message: r.summary.duplicates ? 'Nothing new to create. These orders are already entered.' : 'Nothing to create.' };
  const um = new Map(all(ctx.db, 'SELECT id,unit_qty FROM items').map(i => [i.id, i.unit_qty]));
  const hash = crypto.createHash('sha256').update(JSON.stringify(todo.map(x => x.sig).sort())).digest('hex');
  const batch = run(ctx.db, 'INSERT INTO order_batches(hash,name,created_at,user_id) VALUES(?,?,?,?)', hash, String(o.name || '').slice(0, 120) || null, new Date(ctx.now).toISOString(), ctx.user_id ?? null).lastInsertRowid;
  const created = [];
  for (const x of todo) { x.lines.forEach(l => { l.item_unit_qty = um.get(l.item_id) || 0; }); const s = createSO(ctx, x, batch, o.godown_id); x.status = 'created'; x.order_number = s.number; x.order_id = s.id; created.push({ id: s.id, number: s.number, customer: x.name, lines: x.lines.length, est_total: x.est_total }); }
  run(ctx.db, 'UPDATE order_batches SET orders=?,first_no=?,last_no=? WHERE id=?', created.length, created[0].number, created[created.length - 1].number, batch);
  return { ok: true, dry_run: false, created, batch_id: batch, ...r };
}
module.exports = { bulk, check };
