'use strict';
/* The "today" screen: where every order stands in five plain steps, and the few things that need a person. */
const { one, settings } = require('./db');
const B = require('./billing');
const ST = require('./stages');
const PK = require('./picking');

function today(db, now) {
  const n = (sql, ...p) => one(db, sql, ...p).n, S = settings(db), d = B.day(now), open = `status NOT IN ('dispatched','cancelled')`;
  const o = B.outstanding(db, now), tomorrowStart = new Date(d + 'T00:00:00').toISOString();
  const by = {}; for (const o of require('./db').all(db, `SELECT s.id,s.status,s.hold,s.short,s.delivered_at,(SELECT COUNT(*) FROM containers WHERE order_id=s.id) containers,(SELECT COUNT(*) FROM containers WHERE order_id=s.id AND status IN ('verified','dispatched')) verified FROM so s WHERE s.created_at>=? ORDER BY s.id DESC LIMIT 3000`, new Date(now - 90 * 864e5).toISOString())) { const k = ST.stageOf(o, ST.invoiceOf(db, o.id)).key; by[k] = (by[k] || 0) + 1; }
  const steps = {
    orders: { open: n(`SELECT COUNT(*) n FROM so WHERE ${open}`), today: n('SELECT COUNT(*) n FROM so WHERE created_at>=?', tomorrowStart), web: n(`SELECT COUNT(*) n FROM so WHERE source='web' AND status IN ('new','allocated')`) },
    invoice: { drafts: n(`SELECT COUNT(*) n FROM invoices WHERE status='draft' AND kind='invoice' AND so_id IS NOT NULL`), blocked: n(`SELECT COUNT(*) n FROM so WHERE ${open} AND inv_note IS NOT NULL`), to_approve: by.review || 0, approved_today: n(`SELECT COUNT(*) n FROM invoices WHERE status='issued' AND kind='invoice' AND date=?`, d), auto_approve: !!S.inv_auto_approve },
    stock: { reserved: n(`SELECT COUNT(*) n FROM so WHERE status='allocated' AND short=0`), short: n(`SELECT COUNT(*) n FROM so WHERE short=1 AND ${open}`), waiting: n(`SELECT COUNT(*) n FROM so WHERE status='new' AND ${open}`) },
    pack: { pick: PK.counts(db, now), packed: (by.noinvoice || 0) + (by.review || 0) + (by.ready || 0) + (by.gate || 0) },
    dispatch: { to_check: by.ready || 0, to_gate: by.gate || 0, dispatched_today: n(`SELECT COUNT(*) n FROM so WHERE status='dispatched' AND dispatched_at>=?`, tomorrowStart), auto_gate: !!S.auto_dispatch },
    deliver: { out: by.out || 0, stops: n(`SELECT COUNT(DISTINCT customer_id) n FROM so WHERE ${open} AND hold=0 AND (delivery_date IS NULL OR delivery_date<=?)`, d), no_position: n(`SELECT COUNT(DISTINCT s.customer_id) n FROM so s JOIN customers c ON c.id=s.customer_id WHERE s.${open} AND s.hold=0 AND c.lat IS NULL`), delivered_today: n(`SELECT COUNT(*) n FROM so WHERE delivered_at>=?`, tomorrowStart) },
    money: { unpaid: by.delivered || 0, outstanding: B.r2(o.reduce((s, x) => s + x.balance, 0)), overdue: B.r2(o.reduce((s, x) => s + x.overdue, 0)) }
  };
  const noPrice = n(`SELECT COUNT(DISTINCT l.item_id) n FROM so_lines l JOIN so s ON s.id=l.so_id JOIN items i ON i.id=l.item_id WHERE s.${open} AND IFNULL(i.sale_price,0)<=0 AND i.id NOT IN (SELECT item_id FROM price_list)`);
  const A = (text, count, view, button, tone = 'medium') => count > 0 ? { text, count, view, button, tone } : null;
  const attention = [
    A('decision(s) waiting for you', n(`SELECT COUNT(*) n FROM decisions WHERE status='pending'`), 'autopilot', 'Decide', 'high'),
    A('order(s) short of stock', steps.stock.short, 'orders', 'See orders', 'high'),
    A('customer(s) with an order but no map position', steps.deliver.no_position, 'route', 'Add position'),
    A('item(s) in open orders have no price', noPrice, 'set_prices', 'Set prices'),
    A('order(s) are waiting for a picker', PK.counts(db, now).unassigned, 'w_tasks', 'Assign', 'high'),
    A('pick task(s) are late', PK.counts(db, now).overdue, 'w_tasks', 'See tasks', 'high'),
    A('packed order(s) need their invoice approved', steps.invoice.to_approve, 'orders', 'Review', 'high'),
    A('order(s) have no draft invoice, so a price or detail is missing', steps.invoice.blocked, 'orders', 'See orders'),
    A('order(s) are ready for the dispatch check', steps.dispatch.to_check, 'w_dispatch', 'Check'),
    A('e-invoice or e-way bill problem(s)', n(`SELECT COUNT(*) n FROM invoices WHERE status='issued' AND (einv_status='failed' OR ewb_status='failed')`), 'inv_list', 'Fix', 'high'),
    A('website sign-up(s) waiting for approval', require('./shop').pending(db), 'set_web', 'Approve'),
    A('serious alert(s) in the godown', n(`SELECT COUNT(*) n FROM exceptions WHERE status='open' AND severity='high'`), 'exceptions', 'See alerts', 'high')
  ].filter(Boolean);
  return { date: d, steps, attention, auto: { allocate: !!S.auto_allocate, gate: !!S.auto_dispatch, approve: !!S.inv_auto_approve, pick: !!S.pick_auto_assign } };
}
module.exports = { today };
