'use strict';
/* The automatic flow of an order:
   order -> draft invoice (at once) -> picker (assigned by itself, with a countdown) -> admin approves the invoice (e-invoice)
   -> dispatch check against the invoice -> gate pass -> delivered -> paid.
   sync() is safe to call as often as needed; it does every step that needs no person. */
const { one, all, run, settings, HttpError } = require('./db');
const B = require('./billing');
const E = require('./engine');
const PK = require('./picking');
const ST = require('./stages');
const bad = (m, c = 400) => { throw new HttpError(c, m); };
const iso = ms => new Date(ms).toISOString();
const need = (unit_qty, qty) => Math.max(1, Math.ceil((unit_qty > 0 ? qty / unit_qty : qty) - 1e-9));

/* 1. A draft invoice for every open order, created when the order is placed. */
function draftInvoices(ctx) {
  const base = { db: ctx.db, now: ctx.now, user_id: ctx.user_id ?? null }, out = [];
  for (const so of all(ctx.db, `SELECT s.* FROM so s WHERE s.status NOT IN ('cancelled','dispatched') AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.so_id=s.id AND i.kind='invoice' AND i.status!='cancelled') ORDER BY s.id LIMIT 200`)) {
    try {
      const id = B.createInvoice(base, { customer_id: so.customer_id, so_id: so.id, source: 'auto', date: B.day(ctx.now) }).id;
      const why = require('./autopilot').guard(base, id);
      run(ctx.db, 'UPDATE invoices SET hold_reason=? WHERE id=?', why.length ? why.join('; ').slice(0, 300) : null, id);
      run(ctx.db, 'UPDATE so SET inv_note=NULL WHERE id=?', so.id); out.push(so.number);
    } catch (e) { run(ctx.db, 'UPDATE so SET inv_note=? WHERE id=?', String(e.message).slice(0, 300), so.id); }
  }
  return out;
}
/* The order changed: the draft follows it. An approved invoice is changed with a credit note instead. */
function redraft(ctx, so_id) {
  const inv = one(ctx.db, `SELECT id,status FROM invoices WHERE so_id=? AND kind='invoice' AND status!='cancelled' ORDER BY id DESC LIMIT 1`, so_id);
  if (inv && inv.status === 'draft') {
    const base = { db: ctx.db, now: ctx.now, user_id: ctx.user_id ?? null };
    // keep the prices the admin already typed for the same item
    const old = new Map(all(ctx.db, 'SELECT item_id,rate,discount_pct FROM invoice_lines WHERE invoice_id=? AND item_id IS NOT NULL AND rate>0', inv.id).map(l => [l.item_id, l]));
    B.updateDraft(base, inv.id, { lines: B.linesFromOrder(ctx.db, so_id).map(l => old.has(l.item_id) ? { ...l, rate: old.get(l.item_id).rate, discount_pct: old.get(l.item_id).discount_pct } : l) });
    const why = require('./autopilot').guard(base, inv.id); run(ctx.db, 'UPDATE invoices SET hold_reason=? WHERE id=?', why.length ? why.join('; ').slice(0, 300) : null, inv.id);
  }
}

/* 2. What the invoice says against what is in the containers. */
function reconcile(db, so_id) {
  const inv = ST.invoiceOf(db, so_id); if (!inv) return { invoice: null, rows: [], extras: 0 };
  const lines = all(db, `SELECT l.item_id,SUM(l.qty) qty,MIN(l.description) description,MIN(i.unit_qty) unit_qty,MIN(i.sku) sku,MIN(i.unit) unit FROM invoice_lines l LEFT JOIN items i ON i.id=l.item_id WHERE l.invoice_id=? AND l.item_id IS NOT NULL GROUP BY l.item_id`, inv.id);
  const have = all(db, `SELECT item_id,status,COUNT(*) n FROM containers WHERE order_id=? GROUP BY item_id,status`, so_id), on = new Set(lines.map(l => l.item_id));
  const rows = lines.map(l => {
    const mine = have.filter(h => h.item_id === l.item_id), cnt = f => mine.filter(f).reduce((s, h) => s + h.n, 0), expected = need(l.unit_qty, l.qty);
    const packed = cnt(h => ['packed', 'verified', 'dispatched'].includes(h.status)), verified = cnt(h => ['verified', 'dispatched'].includes(h.status));
    return { item_id: l.item_id, sku: l.sku, item: l.description, unit: l.unit, invoice_qty: l.qty, expected, allocated: cnt(() => true), packed, verified, ok: verified === expected };
  });
  const extras = have.filter(h => h.item_id && !on.has(h.item_id)).reduce((s, h) => s + h.n, 0);
  return { invoice: inv, rows, extras };
}
function gateCheck(db, so_id) {
  const so = one(db, 'SELECT * FROM so WHERE id=?', so_id); if (!so) bad('Order not found', 404);
  const S = settings(db), rc = reconcile(db, so_id), problems = [], inv = rc.invoice;
  const cs = all(db, 'SELECT status FROM containers WHERE order_id=?', so_id), notVer = cs.filter(c => !['verified', 'dispatched'].includes(c.status)).length;
  if (so.status === 'cancelled') problems.push('The order is cancelled');
  if (so.status === 'dispatched') problems.push('The order has already left');
  if (so.hold) problems.push('The order is on hold: ' + (so.hold_reason || 'approval needed'));
  if (S.gate_requires_invoice) {
    if (!inv) problems.push('There is no invoice yet');
    else if (inv.status !== 'issued') problems.push('The invoice is not approved yet');
  }
  if (!cs.length) problems.push('No containers are set aside for this order');
  else if (notVer) problems.push(`${notVer} container(s) have not been scanned at the gate yet`);
  if (inv) {
    for (const r of rc.rows) if (r.verified !== r.expected) problems.push(`${r.item}: the invoice needs ${r.expected} container(s), ${r.verified} scanned`);
    if (rc.extras) problems.push(`${rc.extras} container(s) scanned are not on the invoice`);
  }
  if (one(db, `SELECT 1 x FROM exceptions WHERE status='open' AND ref_type='order' AND ref_id=?`, so_id)) problems.push('There is an open alert on this order');
  return { ok: !problems.length, problems, rows: rc.rows, extras: rc.extras, invoice: inv, containers: { total: cs.length, verified: cs.length - notVer } };
}
/* 3. The gate: only an order that matches its approved invoice goes out. */
function gatePass(ctx, so_id, { force = false } = {}) {
  const g = gateCheck(ctx.db, so_id);
  if (!g.ok && !force) bad('The gate cannot let this order out: ' + g.problems.join('; '), 409);
  const dn = E.dispatchOrder(ctx, so_id, !!force);
  return { id: dn.id, number: dn.number, gate_pass: dn.number, forced: !g.ok };
}
function autoGate(ctx) {
  if (!settings(ctx.db).auto_dispatch) return [];
  const out = [];
  for (const so of all(ctx.db, `SELECT id,number FROM so WHERE status='loading' LIMIT 50`)) { if (gateCheck(ctx.db, so.id).ok) { try { gatePass(ctx, so.id); out.push(so.number); } catch (e) { /* stays for the gate staff */ } } }
  return out;
}
/* 4. Delivered. */
function delivered(ctx, so_id, b = {}) {
  const so = one(ctx.db, 'SELECT * FROM so WHERE id=?', so_id); if (!so) bad('Order not found', 404);
  if (so.status !== 'dispatched') bad('Only an order that has left the godown can be marked delivered', 409);
  if (so.delivered_at) return { already: true, delivered_at: so.delivered_at };
  const who = ctx.user_id && one(ctx.db, 'SELECT username u FROM users WHERE id=?', ctx.user_id)?.u;
  run(ctx.db, 'UPDATE so SET delivered_at=?,delivered_by=?,received_by=? WHERE id=?', iso(ctx.now), who || null, b.received_by ? String(b.received_by).slice(0, 80) : null, so_id);
  return { delivered_at: iso(ctx.now) };
}

function sync(ctx) {
  const out = { drafts: draftInvoices(ctx) };
  PK.sync(ctx.db, ctx.now, ctx.user_id ?? null);
  out.gate = autoGate(ctx);
  return out;
}

/* 5. The admin's approval: issue the invoice and ask for the e-invoice. */
async function approve(ctx, so_id, opts = {}) {
  const base = { db: ctx.db, now: ctx.now, user_id: ctx.user_id ?? null };
  let inv = ST.invoiceOf(ctx.db, so_id);
  if (!inv) { require('./db').tx(ctx.db, () => draftInvoices(base)); inv = ST.invoiceOf(ctx.db, so_id); }
  if (!inv) bad(one(ctx.db, 'SELECT inv_note n FROM so WHERE id=?', so_id)?.n || 'The invoice could not be drafted', 422);
  if (inv.status === 'issued') return { id: inv.id, number: inv.number, existing: true, warnings: [] };
  const r = await B.issue(base, inv.id, opts);
  require('./db').tx(ctx.db, () => autoGate(base));
  return { id: inv.id, number: r.number, einvoice: r.einvoice, ewb: r.ewb, warnings: r.warnings };
}
/* Optional: approve by itself when every check passes and the order is packed. Off by default; the admin reviews. */
async function autoApprove(ctx) {
  const S = settings(ctx.db), out = [];
  if (!S.inv_auto_approve) return out;
  const AP = require('./autopilot');
  for (const so of all(ctx.db, `SELECT s.id,s.number FROM so s WHERE s.status IN ('packed','loading') AND s.hold=0`)) {
    const inv = ST.invoiceOf(ctx.db, so.id); if (!inv || inv.status !== 'draft') continue;
    if (AP.guard({ db: ctx.db, now: ctx.now }, inv.id).length) continue;
    try { await approve({ db: ctx.db, now: ctx.now, user_id: null }, so.id); out.push(so.number + ' approved'); } catch (e) { /* the admin will see it */ }
  }
  return out;
}
/* For testing without scanners, and for a manager who needs to push an order through. Packs, scans, approves and passes the gate. */
async function quickShip(ctx, so_id) {
  const base = { db: ctx.db, now: ctx.now, user_id: ctx.user_id ?? null };
  require('./db').tx(ctx.db, () => {
    const so = one(ctx.db, 'SELECT * FROM so WHERE id=?', so_id); if (!so) bad('Order not found', 404);
    if (so.status === 'dispatched') bad('Already dispatched', 409);
    for (const c of all(ctx.db, 'SELECT * FROM containers WHERE order_id=?', so_id)) if (c.status !== 'verified') { E.setC(base, c.id, { status: 'verified' }); E.move(base, c, 'verified', { ref: 'quick dispatch ' + so.number }); }
    run(ctx.db, `UPDATE pick_tasks SET status='done',done_at=?,on_time=NULL,xp_delta=0 WHERE so_id=? AND status IN ('unassigned','assigned','picking')`, iso(ctx.now), so_id);
    if (!one(ctx.db, 'SELECT 1 x FROM containers WHERE order_id=?', so_id)) bad('No containers are set aside for this order, so it cannot be dispatched. Check the stock first.', 409);
    E.refreshOrder(base, so_id);
  });
  const a = await approve(base, so_id);
  const g = require('./db').tx(ctx.db, () => { const so = one(ctx.db, 'SELECT status FROM so WHERE id=?', so_id); return so.status === 'dispatched' ? { gate_pass: null } : gatePass(base, so_id); });
  return { ...a, ...g };
}

module.exports = { sync, draftInvoices, redraft, reconcile, gateCheck, gatePass, autoGate, delivered, approve, autoApprove, quickShip };
