'use strict';
/* The "today" screen: where every order stands in five plain steps, and the few things that need a person. */
const { one, settings } = require('./db');
const B = require('./billing');
const ST = require('./stages');

function today(db, now) {
  const n = (sql, ...p) => one(db, sql, ...p).n, S = settings(db), d = B.day(now), open = `status NOT IN ('dispatched','cancelled')`;
  const o = B.outstanding(db, now), tomorrowStart = new Date(d + 'T00:00:00').toISOString();
  const by = {}; for (const o of require('./db').all(db, `SELECT id,status,hold,short FROM so WHERE created_at>=? ORDER BY id DESC LIMIT 3000`, new Date(now - 90 * 864e5).toISOString())) { const k = ST.stageOf(o, ST.invoiceOf(db, o.id)).key; by[k] = (by[k] || 0) + 1; }
  const steps = {
    orders: { open: n(`SELECT COUNT(*) n FROM so WHERE ${open}`), today: n('SELECT COUNT(*) n FROM so WHERE created_at>=?', tomorrowStart), web: n(`SELECT COUNT(*) n FROM so WHERE source='web' AND status IN ('new','allocated')`) },
    stock: { reserved: n(`SELECT COUNT(*) n FROM so WHERE status='allocated' AND short=0`), short: n(`SELECT COUNT(*) n FROM so WHERE short=1 AND ${open}`), waiting: n(`SELECT COUNT(*) n FROM so WHERE status='new' AND ${open}`) },
    pack: { to_pack: (by.reserved || 0) + (by.packing || 0), ready: by.packed || 0, dispatched_today: n(`SELECT COUNT(*) n FROM so WHERE status='dispatched' AND dispatched_at>=?`, tomorrowStart) },
    deliver: { stops: n(`SELECT COUNT(DISTINCT customer_id) n FROM so WHERE ${open} AND hold=0 AND (delivery_date IS NULL OR delivery_date<=?)`, d), no_position: n(`SELECT COUNT(DISTINCT s.customer_id) n FROM so s JOIN customers c ON c.id=s.customer_id WHERE s.${open} AND s.hold=0 AND c.lat IS NULL`) },
    money: { to_bill: by.dispatched || 0, unpaid: by.billed || 0, drafts: n(`SELECT COUNT(*) n FROM invoices WHERE status='draft'`), issued_today: n(`SELECT COUNT(*) n FROM invoices WHERE status='issued' AND kind='invoice' AND date=?`, d), outstanding: B.r2(o.reduce((s, x) => s + x.balance, 0)), overdue: B.r2(o.reduce((s, x) => s + x.overdue, 0)) }
  };
  const noPrice = n(`SELECT COUNT(DISTINCT l.item_id) n FROM so_lines l JOIN so s ON s.id=l.so_id JOIN items i ON i.id=l.item_id WHERE s.${open} AND IFNULL(i.sale_price,0)<=0 AND i.id NOT IN (SELECT item_id FROM price_list)`);
  const A = (text, count, view, button, tone = 'medium') => count > 0 ? { text, count, view, button, tone } : null;
  const attention = [
    A('decision(s) waiting for you', n(`SELECT COUNT(*) n FROM decisions WHERE status='pending'`), 'autopilot', 'Decide', 'high'),
    A('order(s) short of stock', steps.stock.short, 'orders', 'See orders', 'high'),
    A('customer(s) with an order but no map position', steps.deliver.no_position, 'route', 'Add position'),
    A('item(s) in open orders have no price', noPrice, 'set_prices', 'Set prices'),
    A('draft invoice(s) to check', steps.money.drafts, 'inv_list', 'Check'),
    A('e-invoice or e-way bill problem(s)', n(`SELECT COUNT(*) n FROM invoices WHERE status='issued' AND (einv_status='failed' OR ewb_status='failed')`), 'inv_list', 'Fix', 'high'),
    A('website sign-up(s) waiting for approval', require('./shop').pending(db), 'set_web', 'Approve'),
    A('serious alert(s) in the godown', n(`SELECT COUNT(*) n FROM exceptions WHERE status='open' AND severity='high'`), 'exceptions', 'See alerts', 'high')
  ].filter(Boolean);
  return { date: d, steps, attention, auto: { allocate: !!S.auto_allocate, dispatch: !!S.auto_dispatch, invoice: !!S.ap_auto_invoice, issue: !!S.ap_auto_issue } };
}
module.exports = { today };
