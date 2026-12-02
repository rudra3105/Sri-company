'use strict';
/* Autopilot: decides routine questions by itself, explains every decision, and stops to ask when the stakes are higher.
   It uses plain rules and simple sales statistics (no black box), so each decision comes with a reason a person can check.
   Levels (Setup, Rules): off = does nothing, suggest = only proposes, auto = acts on safe decisions and asks about risky ones. */
const { one, all, run, settings, tx, HttpError } = require('./db');
const B = require('./billing');
const E = require('./engine');

const TZ = process.env.WMS_TZ || 'Asia/Kolkata';
const iso = ms => new Date(ms).toISOString();
const localMinutes = ms => { const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(ms); return Number(p.find(x => x.type === 'hour').value) % 24 * 60 + Number(p.find(x => x.type === 'minute').value); };
const localDay = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(ms);
const money = n => '₹' + Math.round(n).toLocaleString('en-IN');

function decide(ctx, d) {
  return run(ctx.db, 'INSERT INTO decisions(ts,kind,ref_type,ref_id,action,reason,status,auto,data) VALUES(?,?,?,?,?,?,?,?,?)', iso(ctx.now), d.kind, d.ref_type || null, d.ref_id || null, d.action, d.reason || null, d.status || 'done', d.auto === false ? 0 : 1, d.data ? JSON.stringify(d.data) : null).lastInsertRowid;
}
const pending = (db, kind, ref_type, ref_id) => one(db, `SELECT id FROM decisions WHERE kind=? AND status='pending' AND IFNULL(ref_type,'')=IFNULL(?,'') AND IFNULL(ref_id,0)=IFNULL(?,0)`, kind, ref_type || null, ref_id || null);
const recent = (db, kind, ref_type, ref_id, sinceIso) => one(db, `SELECT id FROM decisions WHERE kind=? AND IFNULL(ref_type,'')=IFNULL(?,'') AND IFNULL(ref_id,0)=IFNULL(?,0) AND ts>=?`, kind, ref_type || null, ref_id || null, sinceIso);

/* ---- 1. Credit control: stop an order for a customer who is over limit or badly overdue ---- */
function orderValue(db, so) {
  const S = settings(db); let v = 0;
  for (const l of B.linesFromOrder(db, so.id)) { const it = one(db, 'SELECT * FROM items WHERE id=?', l.item_id), p = B.priceFor(db, so.customer_id, it); v += l.qty * p.rate * (1 + (it.gst_rate ?? S.default_gst_rate) / 100); }
  return B.r2(v);
}
function creditCheck(ctx) {
  const S = settings(ctx.db), out = [];
  if (!S.ap_credit_hold) return out;
  for (const so of all(ctx.db, `SELECT s.*,c.name customer,c.credit_limit,c.credit_days FROM so s JOIN customers c ON c.id=s.customer_id WHERE s.status IN ('new','allocated','picking','packed') AND s.hold=0 AND s.payment_method!='cod'`)) {
    if (one(ctx.db, `SELECT 1 x FROM decisions WHERE kind='credit_hold' AND ref_type='order' AND ref_id=? AND status IN ('approved','pending')`, so.id)) continue;
    const bal = B.customerBalance(ctx.db, so.customer_id), val = orderValue(ctx.db, so);
    const overdue = one(ctx.db, `SELECT IFNULL(SUM(total-paid),0) o FROM invoices WHERE customer_id=? AND status='issued' AND kind!='credit' AND due_date<?`, so.customer_id, B.addDays(localDay(ctx.now), -Math.max(7, 0))).o;
    let why = null;
    if (so.credit_limit > 0 && bal + val > so.credit_limit) why = `${so.customer} owes ${money(bal)} and this order is about ${money(val)}, which is over the credit limit of ${money(so.credit_limit)}`;
    else if (overdue > 0 && so.credit_limit > 0) why = `${so.customer} has ${money(overdue)} overdue by more than a week`;
    if (!why) continue;
    if (S.autopilot === 'auto') {
      run(ctx.db, 'UPDATE so SET hold=1,hold_reason=? WHERE id=?', why, so.id);
      decide(ctx, { kind: 'credit_hold', ref_type: 'order', ref_id: so.id, action: `Held order ${so.number}`, reason: why + '. Approve to release it.', status: 'pending', data: { so_id: so.id } });
    } else decide(ctx, { kind: 'credit_warn', ref_type: 'order', ref_id: so.id, action: `Warning on order ${so.number}`, reason: why, status: 'pending', auto: false, data: { so_id: so.id } });
    out.push(`${so.number} ${S.autopilot === 'auto' ? 'held' : 'flagged'}`);
  }
  return out;
}

/* ---- 2. Invoice what has been dispatched; issue it when every check passes ---- */
function guard(ctx, invoiceId) {
  const S = settings(ctx.db), inv = one(ctx.db, 'SELECT * FROM invoices WHERE id=?', invoiceId), cust = one(ctx.db, 'SELECT * FROM customers WHERE id=?', inv.customer_id), lines = all(ctx.db, 'SELECT * FROM invoice_lines WHERE invoice_id=?', invoiceId);
  const why = [...B.problems(ctx, inv, lines, cust)];
  if (inv.total > S.ap_auto_amount_limit) why.push(`The total ${money(inv.total)} is above the automatic limit of ${money(S.ap_auto_amount_limit)}`);
  for (const l of lines) {
    if (!l.item_id) continue;
    const prev = one(ctx.db, `SELECT l2.rate FROM invoice_lines l2 JOIN invoices i ON i.id=l2.invoice_id WHERE i.customer_id=? AND l2.item_id=? AND i.status='issued' AND i.kind='invoice' ORDER BY i.id DESC LIMIT 1`, inv.customer_id, l.item_id);
    if (prev && prev.rate > 0 && Math.abs(l.rate - prev.rate) / prev.rate * 100 > S.ap_price_jump_pct) why.push(`${l.description} is ${l.rate} against ${prev.rate} last time`);
  }
  return why;
}
/* Drafts the invoice for one dispatched order and, when every check passes, issues it. Used by the automatic cycle and by the "Bill now" button. */
async function billOrder(ctx, so, o = {}) {
  const S = settings(ctx.db), base = { db: ctx.db, now: ctx.now, user_id: o.user_id ?? null };
  let id;
  try { id = tx(ctx.db, () => B.createInvoice(base, { customer_id: so.customer_id, so_id: so.id, source: o.source || 'auto', date: localDay(ctx.now) }).id); }
  catch (e) { decide(ctx, { kind: 'invoice_review', ref_type: 'order', ref_id: so.id, action: `Could not draft an invoice for ${so.number}`, reason: e.message, status: 'pending', auto: false, data: { so_id: so.id } }); return { error: e.message }; }
  const why = guard(base, id);
  if (S.autopilot === 'auto' && S.ap_auto_issue && o.canIssue !== false && !why.length) {
    const r = await B.issue(base, id, {});
    const inv = one(ctx.db, 'SELECT number,total FROM invoices WHERE id=?', id);
    decide(ctx, { kind: 'invoice', ref_type: 'invoice', ref_id: id, action: `Issued ${inv.number} for ${money(inv.total)}`, reason: `Order ${so.number} was dispatched and every check passed` + (r.einvoice ? '; e-invoice created' : '') + (r.ewb ? '; e-way bill created' : '') + (r.warnings.length ? '. Needs attention: ' + r.warnings.join(' ') : ''), data: { invoice_id: id } });
    return { id, issued: true, number: inv.number, warnings: r.warnings };
  }
  run(ctx.db, 'UPDATE invoices SET hold_reason=? WHERE id=?', (why.join('; ') || 'Waiting for approval').slice(0, 300), id);
  decide(ctx, { kind: 'invoice_review', ref_type: 'invoice', ref_id: id, action: `Check draft invoice for order ${so.number}`, reason: why.length ? why.join('; ') : 'Autopilot is set to suggest only', status: 'pending', auto: false, data: { invoice_id: id } });
  return { id, issued: false, why };
}
async function invoiceDispatched(ctx) {
  const S = settings(ctx.db), out = [];
  if (!S.ap_auto_invoice) return out;
  const since = iso(ctx.now - 3 * 864e5);
  for (const so of all(ctx.db, `SELECT s.* FROM so s WHERE s.status='dispatched' AND s.dispatched_at>=? AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.so_id=s.id AND i.kind='invoice' AND i.status!='cancelled')`, since)) {
    const r = await billOrder(ctx, so);
    if (r.error) continue;
    out.push(r.issued ? `${r.number} issued` : `draft for ${so.number} needs a check`);
  }
  return out;
}

/* ---- 3. Retry e-invoices and e-way bills that failed (network or portal trouble) ---- */
async function retryGovt(ctx) {
  const out = [], base = { db: ctx.db, now: ctx.now, user_id: null }, cutoff = iso(ctx.now - 5 * 60000);
  for (const inv of all(ctx.db, `SELECT * FROM invoices WHERE status='issued' AND einv_status IN ('pending','failed') AND irn IS NULL AND issued_at<?`, cutoff)) {
    const tries = one(ctx.db, `SELECT COUNT(*) n FROM gsp_log WHERE api='einvoice.generate' AND ref=?`, inv.number).n;
    if (tries >= 5) continue;
    const last = one(ctx.db, `SELECT ts FROM gsp_log WHERE api='einvoice.generate' AND ref=? ORDER BY id DESC LIMIT 1`, inv.number);
    if (last && last.ts > cutoff) continue;
    try { await B.requestEinvoice(base, inv.id); decide(ctx, { kind: 'retry', ref_type: 'invoice', ref_id: inv.id, action: `E-invoice created for ${inv.number} on retry`, reason: `Earlier attempt failed: ${inv.einv_error || 'unknown'}` }); out.push(inv.number); } catch (e) { /* stays failed; shown on the invoice */ }
  }
  return out;
}

/* ---- 4. Delivery planning from each customer's preferred time ---- */
function deliveryPlan(db, now = Date.now()) {
  const S = settings(db), nowMin = localMinutes(now), prep = S.ap_prep_minutes;
  return all(db, `SELECT s.id,s.number,s.status,s.hold,s.delivery_date,c.name customer,c.delivery_time,c.map_location,c.contact_person,c.phone,(SELECT COUNT(*) FROM so_lines l WHERE l.so_id=s.id) lines FROM so s JOIN customers c ON c.id=s.customer_id WHERE s.status NOT IN ('dispatched','cancelled') AND (s.delivery_date IS NULL OR s.delivery_date<=?) ORDER BY IFNULL(c.delivery_time,'99:99'),s.id`, localDay(now)).map(o => {
    const t = o.delivery_time ? Number(o.delivery_time.slice(0, 2)) * 60 + Number(o.delivery_time.slice(3)) : null, ready = ['packed', 'loading'].includes(o.status);
    let state = 'on_track', note = '';
    if (o.hold) { state = 'held'; note = 'On credit hold'; }
    else if (t !== null && nowMin > t && !ready) { state = 'late'; note = 'Past the delivery time and not ready'; }
    else if (t !== null && nowMin > t - prep && !ready) { state = 'at_risk'; note = `Should be packed by ${String(Math.floor((t - 30) / 60)).padStart(2, '0')}:${String((t - 30) % 60).padStart(2, '0')}`; }
    return { ...o, state, note };
  });
}
function deliveryRisk(ctx) {
  const out = [];
  for (const o of deliveryPlan(ctx.db, ctx.now)) {
    if (!['at_risk', 'late'].includes(o.state)) continue;
    if (recent(ctx.db, 'delivery_risk', 'order', o.id, localDay(ctx.now))) continue;
    E.raise(ctx, { type: 'DELIVERY_AT_RISK', severity: o.state === 'late' ? 'high' : 'medium', ref_type: 'order', ref_id: o.id, reader_id: null, detail: `${o.customer} expects delivery at ${o.delivery_time}. Order ${o.number} is ${o.status}. ${o.note}` });
    decide(ctx, { kind: 'delivery_risk', ref_type: 'order', ref_id: o.id, action: `Flagged ${o.number} as ${o.state === 'late' ? 'late' : 'at risk'}`, reason: `${o.customer} expects delivery at ${o.delivery_time}; the order is still ${o.status}` });
    out.push(o.number);
  }
  return out;
}

/* ---- 5. Reorder levels that follow real demand ---- */
function forecast(ctx) {
  const S = settings(ctx.db), days = S.ap_forecast_days, from = B.addDays(localDay(ctx.now), -days), out = [];
  for (const r of all(ctx.db, `SELECT l.item_id,SUM(CASE WHEN i.kind='credit' THEN -l.qty ELSE l.qty END) qty,COUNT(DISTINCT i.id) bills FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.status='issued' AND i.date>=? AND l.item_id IS NOT NULL GROUP BY l.item_id HAVING bills>=3 AND qty>0`, from)) {
    const it = one(ctx.db, 'SELECT * FROM items WHERE id=?', r.item_id), daily = r.qty / days, units = daily * (S.ap_lead_days + 2), level = Math.max(1, Math.ceil(units / (it.unit_qty > 0 ? it.unit_qty : 1)));
    if (it.reorder_level > 0 && Math.abs(level - it.reorder_level) / it.reorder_level <= 0.2) continue;
    if (it.reorder_level === level) continue;
    const why = `${it.name}: sold ${B.r2(r.qty)} ${it.unit} in ${days} days (${B.r2(daily)} a day). With ${S.ap_lead_days} days to restock plus 2 days of safety, the reorder level should be ${level}, not ${it.reorder_level}`;
    if (S.autopilot === 'auto') { run(ctx.db, 'UPDATE items SET reorder_level=? WHERE id=?', level, it.id); decide(ctx, { kind: 'reorder_level', ref_type: 'item', ref_id: it.id, action: `Reorder level of ${it.name} set to ${level}`, reason: why, data: { item_id: it.id, level, old: it.reorder_level } }); out.push(it.name); }
    else if (!pending(ctx.db, 'reorder_level', 'item', it.id)) { decide(ctx, { kind: 'reorder_level', ref_type: 'item', ref_id: it.id, action: `Suggest reorder level ${level} for ${it.name}`, reason: why, status: 'pending', auto: false, data: { item_id: it.id, level, old: it.reorder_level } }); out.push(it.name); }
  }
  return out;
}

/* ---- 6. Stock close to expiry: suggest who to offer it to ---- */
function nearExpiry(ctx) {
  const S = settings(ctx.db), limit = B.addDays(localDay(ctx.now), S.expiry_alert_days), out = [], since = iso(ctx.now - 14 * 864e5);
  for (const r of all(ctx.db, `SELECT c.item_id,c.batch_no,MIN(c.expiry) expiry,COUNT(*) n,i.name,i.unit FROM containers c JOIN items i ON i.id=c.item_id WHERE c.status='in_stock' AND c.expiry<=? GROUP BY c.item_id,c.batch_no`, limit)) {
    const key = r.item_id * 1000 + (r.batch_no ? r.batch_no.length : 0);
    if (recent(ctx.db, 'near_expiry', 'item', key, since)) continue;
    const buyers = all(ctx.db, `SELECT cu.name,cu.phone,SUM(l.qty) q FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id JOIN customers cu ON cu.id=i.customer_id WHERE l.item_id=? AND i.status='issued' AND i.kind='invoice' GROUP BY cu.id ORDER BY q DESC LIMIT 3`, r.item_id);
    decide(ctx, { kind: 'near_expiry', ref_type: 'item', ref_id: key, action: `Sell ${r.n} x ${r.name} (batch ${r.batch_no || '-'}) before ${r.expiry}`, reason: buyers.length ? `Past buyers: ${buyers.map(b => b.name).join(', ')}. Offer it first, with a discount if needed.` : 'No past buyers on record. Offer it to all customers.', status: 'pending', auto: false, data: { item_id: r.item_id, buyers } });
    out.push(r.name);
  }
  return out;
}

/* ---- 7. Payment reminders, written and ready to send ---- */
function collections(ctx) {
  const out = [], since = iso(ctx.now - 7 * 864e5);
  for (const c of B.outstanding(ctx.db, ctx.now).filter(x => x.overdue > 0)) {
    if (recent(ctx.db, 'collections', 'customer', c.id, since)) continue;
    const msg = `Hello ${c.contact_person && c.contact_person !== '-' ? c.contact_person : 'Sir/Madam'}, this is a gentle reminder from ${settings(ctx.db).company_name}. ${money(c.overdue)} is overdue on your account. Please arrange the payment at the earliest. Thank you.`;
    decide(ctx, { kind: 'collections', ref_type: 'customer', ref_id: c.id, action: `Remind ${c.name}: ${money(c.overdue)} overdue`, reason: `Oldest invoice was due ${c.oldest_due}`, status: 'pending', auto: false, data: { customer_id: c.id, phone: c.phone, message: msg } });
    out.push(c.name);
  }
  return out;
}

const STATE = (db, k) => one(db, 'SELECT last_run FROM automation_state WHERE job=?', k)?.last_run || 0;
const MARK = (db, k, now) => run(db, 'INSERT INTO automation_state(job,last_run) VALUES(?,?) ON CONFLICT(job) DO UPDATE SET last_run=excluded.last_run', k, now);

let running = false;
async function cycle(ctx, { force = false } = {}) {
  const S = settings(ctx.db);
  if (S.autopilot === 'off' && !force) return 'Autopilot is off';
  if (running) return 'Already running';
  running = true;
  try {
    const parts = [], add = (k, a) => { if (a && a.length) parts.push(`${k}: ${a.length}`); };
    const guardRun = async (k, f) => { try { add(k, await f()); } catch (e) { parts.push(`${k} failed: ${e.message}`); } };
    await guardRun('order pipeline', () => tx(ctx.db, () => { const r = require('./pipeline').sync({ db: ctx.db, now: Date.now(), user_id: null }); return [...r.drafts, ...r.gate.map(x => x + ' passed the gate')]; }));
    await guardRun('invoice approval', () => require('./pipeline').autoApprove(ctx));
    await guardRun('credit', () => tx(ctx.db, () => creditCheck(ctx)));
    await guardRun('invoices', () => invoiceDispatched(ctx));
    await guardRun('e-docs retried', () => retryGovt(ctx));
    await guardRun('customers located', () => require('./locate').locateCustomers(ctx));
    await guardRun('delivery risk', () => tx(ctx.db, () => deliveryRisk(ctx)));
    for (const [k, every, f] of [['ap_forecast', 6 * 3600e3, forecast], ['ap_expiry', 24 * 3600e3, nearExpiry], ['ap_collect', 24 * 3600e3, collections]]) {
      if (force || ctx.now - STATE(ctx.db, k) >= every) { await guardRun(k.replace('ap_', ''), () => tx(ctx.db, () => f(ctx))); MARK(ctx.db, k, ctx.now); }
    }
    const msg = parts.length ? parts.join('; ') : null;
    if (msg) run(ctx.db, 'INSERT INTO automation_log(ts,job,detail) VALUES(?,?,?)', iso(ctx.now), 'autopilot', msg);
    MARK(ctx.db, 'autopilot', ctx.now);
    return msg;
  } finally { running = false; }
}

/* A person's answer to a question the autopilot asked. */
async function resolve(ctx, id, answer, who) {
  const d = one(ctx.db, 'SELECT * FROM decisions WHERE id=?', id);
  if (!d) throw new HttpError(404, 'Decision not found');
  if (d.status !== 'pending') throw new HttpError(409, 'Already answered');
  const data = d.data ? JSON.parse(d.data) : {}, base = { db: ctx.db, now: ctx.now, user_id: null };
  let result = null;
  if (answer === 'approve') {
    if (d.kind === 'credit_hold') run(ctx.db, 'UPDATE so SET hold=0,hold_reason=NULL WHERE id=?', data.so_id);
    else if (d.kind === 'invoice_review') {
      if (data.invoice_id) { const inv = one(ctx.db, 'SELECT status FROM invoices WHERE id=?', data.invoice_id); if (inv && inv.status === 'draft') result = await B.issue(base, data.invoice_id, {}); }
      else if (data.so_id) { const nid = tx(ctx.db, () => B.createInvoice(base, { customer_id: one(ctx.db, 'SELECT customer_id c FROM so WHERE id=?', data.so_id).c, so_id: data.so_id, source: 'auto' }).id); result = await B.issue(base, nid, {}); }
    }
    else if (d.kind === 'reorder_level') run(ctx.db, 'UPDATE items SET reorder_level=? WHERE id=?', data.level, data.item_id);
  } else if (d.kind === 'credit_hold') { /* rejecting keeps the order held */ }
  run(ctx.db, 'UPDATE decisions SET status=?,resolved_at=?,resolved_by=? WHERE id=?', answer === 'approve' ? 'approved' : 'rejected', iso(ctx.now), who || null, id);
  return { ok: true, result };
}

function list(db, q = {}) {
  const w = [], p = [];
  if (q.status) { w.push('status=?'); p.push(q.status); }
  return all(db, `SELECT * FROM decisions ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC LIMIT 200`, ...p).map(d => ({ ...d, data: d.data ? JSON.parse(d.data) : null }));
}

module.exports = { billOrder, cycle, resolve, list, deliveryPlan, decide, creditCheck, forecast, orderValue, guard };
