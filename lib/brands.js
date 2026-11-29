'use strict';
/* Brand and margin suggestions. Plain rules and the customer's own order history: no AI service is used.
   An item belongs to a brand and a "group" (the same product from different brands, e.g. GARAM MASALA 100G).
   When an order is punched, a better-margin brand of the same group is suggested, but only if the customer is open to it. */
const { one, all, run, settings, HttpError } = require('./db');
const B = require('./billing');

const r2 = n => Math.round(n * 100) / 100;
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const brandsOf = S => String(S.brand_list || '').split(',').map(s => s.trim()).filter(Boolean);

/* Finds a listed brand as a whole word in the item name. */
function detectBrand(name, list) {
  for (const b of list) if (new RegExp('(^|[^A-Za-z0-9])' + esc(b) + '($|[^A-Za-z0-9])', 'i').test(name)) return b;
  return null;
}
const groupOf = (name, brand) => String(name).replace(new RegExp('(^|[^A-Za-z0-9])' + esc(brand) + '(?=$|[^A-Za-z0-9])', 'i'), ' ').replace(/[^A-Za-z0-9.]+/g, ' ').trim().toUpperCase().replace(/\s+/g, ' ') || null;

/* Fills brand and group for items that have none. Never overwrites what a person typed. */
function autofill(db, only) {
  const list = brandsOf(settings(db)); let n = 0;
  for (const it of all(db, `SELECT id,name,brand,grp FROM items WHERE active=1${only ? ' AND id=?' : ''}`, ...(only ? [only] : []))) {
    const brand = it.brand || detectBrand(it.name, list);
    const grp = it.grp || (brand ? groupOf(it.name, brand) : null);
    if (brand !== it.brand || grp !== it.grp) { run(db, 'UPDATE items SET brand=?,grp=? WHERE id=?', brand, grp, it.id); n++; }
  }
  return n;
}

/* What we know about this customer and this product group. Staff answers beat what is learned from history. */
function preference(db, customer_id, grp) {
  const S = settings(db), cust = one(db, 'SELECT brand_mode FROM customers WHERE id=?', customer_id) || {};
  const row = one(db, 'SELECT * FROM cust_brand_pref WHERE customer_id=? AND grp=?', customer_id, grp);
  if (row) return { mode: row.mode, why: row.mode === 'open' ? 'You noted this customer takes other brands for this product' : 'This customer wants only ' + (row.brand || 'their usual brand') + ' for this product' };
  if (cust.brand_mode === 'open') return { mode: 'open', why: 'This customer is marked as open to any brand' };
  if (cust.brand_mode === 'fixed') return { mode: 'fixed', why: 'This customer is marked as fixed on brands' };
  const hist = all(db, `SELECT i.brand, COUNT(*) n FROM so_lines l JOIN so s ON s.id=l.so_id JOIN items i ON i.id=l.item_id WHERE s.customer_id=? AND i.grp=? AND i.brand IS NOT NULL AND s.status!='cancelled' AND s.created_at>=? GROUP BY i.brand`, customer_id, grp, new Date(Date.now() - 365 * 864e5).toISOString());
  if (hist.length >= 2) return { mode: 'open', why: 'This customer has bought ' + hist.map(h => h.brand).join(' and ') + ' before' };
  if (hist.length === 1 && hist[0].n >= S.brand_fixed_after) return { mode: 'fixed', why: `This customer has bought only ${hist[0].brand}, ${hist[0].n} times` };
  return { mode: 'unknown', why: 'No history yet. Ask the customer once, and the answer is remembered' };
}

const stockOf = (db, id) => one(db, `SELECT COUNT(*) n FROM containers WHERE status='in_stock' AND item_id=?`, id).n;
const rateOf = (db, customer_id, it) => { const p = B.priceFor(db, customer_id, it); return p.rate * (1 - (p.discount_pct || 0) / 100); };

/* Returns better-margin brands for one order line, or says why there is nothing to suggest. */
function suggest(db, { customer_id, item_id, qty, role }) {
  const S = settings(db), none = (reason, mode) => ({ suggest: false, mode: mode || null, reason });
  if (!S.brand_suggest) return none('Brand suggestions are switched off');
  const it = one(db, 'SELECT * FROM items WHERE id=?', item_id);
  if (!it) throw new HttpError(404, 'Item not found');
  if (!it.brand || !it.grp) return none('This item has no brand or product group');
  if (!(it.cost_price > 0)) return none('This item has no cost price');
  const pref = preference(db, customer_id, it.grp);
  if (pref.mode === 'fixed') return none(pref.why, 'fixed');
  if (pref.mode === 'unknown' && S.brand_unknown === 'skip') return none(pref.why, 'unknown');
  const curRate = rateOf(db, customer_id, it), cur = curRate - it.cost_price, curPct = curRate > 0 ? cur / curRate * 100 : 0;
  if (!(curRate > 0)) return none('This item has no selling price');
  const opts = [];
  for (const a of all(db, 'SELECT * FROM items WHERE active=1 AND grp=? AND brand IS NOT NULL AND brand!=? AND cost_price>0', it.grp, it.brand)) {
    const rate = rateOf(db, customer_id, a); if (!(rate > 0)) continue;
    const m = rate - a.cost_price, pct = m / rate * 100, stock = stockOf(db, a.id);
    if (m <= 0 || stock <= 0 || pct - curPct < S.brand_min_gain_pts || m <= cur) continue;
    opts.push({ item_id: a.id, name: a.name, brand: a.brand, stock, enough: stock >= (qty || 1), rate: r2(rate), margin: r2(m), margin_pct: r2(pct), gain: r2(m - cur), gain_pts: r2(pct - curPct) });
  }
  if (!opts.length) return none('No better-margin brand is in stock', pref.mode);
  opts.sort((x, y) => y.gain - x.gain);
  const top = opts.slice(0, 3), seeNumbers = ['manager', 'admin'].includes(role);
  return {
    suggest: true, mode: pref.mode, why: pref.why, current: { item_id: it.id, name: it.name, brand: it.brand, ...(seeNumbers ? { rate: r2(curRate), margin: r2(cur), margin_pct: r2(curPct) } : {}) },
    options: top.map(o => seeNumbers ? o : { item_id: o.item_id, name: o.name, brand: o.brand, stock: o.stock, enough: o.enough }),
    message: `${top[0].brand} earns you more than ${it.brand} on this product.`
  };
}

/* The person at the counter records what the customer said. This is how the system learns. */
function feedback(ctx, { customer_id, item_id, answer }) {
  const db = ctx.db, S = settings(db), it = one(db, 'SELECT * FROM items WHERE id=?', item_id);
  if (!it || !it.grp) throw new HttpError(400, 'This item has no product group');
  if (!['accepted', 'declined', 'fixed'].includes(answer)) throw new HttpError(400, 'Answer must be accepted, declined or fixed');
  const now = new Date(ctx.now).toISOString(), row = one(db, 'SELECT * FROM cust_brand_pref WHERE customer_id=? AND grp=?', customer_id, it.grp);
  let mode, declines = row ? row.declines : 0;
  if (answer === 'accepted') { mode = 'open'; declines = 0; }
  else if (answer === 'fixed') { mode = 'fixed'; }
  else { declines++; mode = declines >= S.brand_decline_limit ? 'fixed' : (row ? row.mode : 'open'); }
  run(db, `INSERT INTO cust_brand_pref(customer_id,grp,mode,brand,declines,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(customer_id,grp) DO UPDATE SET mode=excluded.mode,brand=COALESCE(excluded.brand,brand),declines=excluded.declines,updated_at=excluded.updated_at`, customer_id, it.grp, mode, it.brand, declines, now);
  run(db, 'INSERT INTO brand_events(ts,customer_id,item_id,answer,user_id) VALUES(?,?,?,?,?)', ctx.now, customer_id, item_id, answer, ctx.user_id ?? null);
  return { mode, declines };
}

/* How often suggestions were taken. Gives a manager a simple view of whether this is working. */
function summary(db) {
  const rows = all(db, `SELECT answer, COUNT(*) n FROM brand_events WHERE ts>=? GROUP BY answer`, Date.now() - 30 * 864e5), o = { accepted: 0, declined: 0, fixed: 0 };
  for (const r of rows) o[r.answer] = r.n;
  return { days: 30, ...o, items_ready: one(db, 'SELECT COUNT(*) n FROM items WHERE active=1 AND brand IS NOT NULL AND grp IS NOT NULL AND cost_price>0').n, items_total: one(db, 'SELECT COUNT(*) n FROM items WHERE active=1').n };
}

module.exports = { detectBrand, groupOf, autofill, preference, suggest, feedback, summary, brandsOf };
