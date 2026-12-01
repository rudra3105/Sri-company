'use strict';
/* Matches the rows of an uploaded order sheet (SKU or item name, plus quantity) to items, before the order is created. */
const { all } = require('./db');
const B = require('./billing');

const key = s => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '');
const SKU_COLS = ['sku', 'skucode', 'itemcode', 'code', 'itemsku', 'productcode', 'sku_code'];
const NAME_COLS = ['name', 'itemname', 'item', 'product', 'productname', 'description', 'particulars', 'itemdescription'];
const QTY_COLS = ['qty', 'quantity', 'orderqty', 'orderquantity', 'qtykg', 'qtypcs', 'kg', 'kgs', 'units', 'nos', 'pcs', 'order'];
const pick = (o, cols) => { for (const c of cols) if (o[c] !== undefined && String(o[c]).trim() !== '') return String(o[c]).trim(); return ''; };
const tokens = s => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

function matchLines(db, customer_id, rows) {
  if (!Array.isArray(rows) || !rows.length) throw Object.assign(new Error('The sheet has no rows'), { status: 400 });
  if (rows.length > 500) throw Object.assign(new Error('At most 500 rows in one order sheet'), { status: 400 });
  const items = all(db, 'SELECT id,sku,name,unit,unit_qty,sale_price FROM items WHERE active=1');
  const bySku = new Map(items.map(i => [i.sku.toUpperCase(), i])), byName = new Map();
  for (const i of items) { const k = key(i.name); if (!byName.has(k)) byName.set(k, i); }
  const itemToks = items.map(i => ({ i, t: new Set(tokens(i.name)) }));
  const out = [], merged = new Map();
  rows.forEach((raw, n) => {
    const o = {}; for (const [k, v] of Object.entries(raw || {})) o[key(k)] = v;
    const sku = pick(o, SKU_COLS), name = pick(o, NAME_COLS), qtyTxt = pick(o, QTY_COLS);
    if (!sku && !name && !qtyTxt) return;
    const line = { row: n + 2, sku, name, qty_text: qtyTxt };
    const q = Number(String(qtyTxt).replace(/,/g, ''));
    let it = sku ? bySku.get(sku.toUpperCase()) : null;
    if (!it && name) it = byName.get(key(name));
    if (!it && sku) it = byName.get(key(sku));
    if (!it && name && key(name).length >= 4) {
      const want = tokens(name), hit = itemToks.filter(x => want.every(w => x.t.has(w)));
      if (hit.length === 1) it = hit[0].i; else line.suggestions = hit.slice(0, 3).map(x => x.i.name);
    }
    if (!it) { line.status = 'noitem'; line.problem = 'No item with this SKU or name'; out.push(line); return; }
    if (!(q > 0) || q > 100000) { Object.assign(line, { item_id: it.id, item: it.name, status: 'badqty', problem: 'Quantity must be a number above 0' }); out.push(line); return; }
    const prev = merged.get(it.id);
    if (prev) { prev.qty += q; prev.rows.push(n + 2); return; }
    const p = B.priceFor(db, customer_id, it), rate = p.rate * (1 - (p.discount_pct || 0) / 100);
    Object.assign(line, { item_id: it.id, item: it.name, sku: it.sku, unit: it.unit, qty: q, rate: rate > 0 ? Math.round(rate * 100) / 100 : null, rows: [n + 2], status: rate > 0 ? 'ok' : 'noprice', problem: rate > 0 ? '' : 'No price set for this customer' });
    merged.set(it.id, line); out.push(line);
  });
  if (!out.length) throw Object.assign(new Error('No order lines found. The first row must be the column names, such as SKU and Qty.'), { status: 400 });
  const good = out.filter(l => l.status === 'ok' || l.status === 'noprice');
  return { lines: out, matched: good.length, problems: out.length - good.length, no_price: out.filter(l => l.status === 'noprice').length, total: Math.round(good.reduce((s, l) => s + (l.rate || 0) * l.qty, 0) * 100) / 100 };
}
module.exports = { matchLines };
