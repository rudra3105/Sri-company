'use strict';
/* Where an order stands and the one thing to do next. Used by the orders list, the order page, the route and the today screen. */
const { one } = require('./db');

const STEPS = ['Order placed', 'Draft invoice', 'Picked and packed', 'Invoice approved', 'Dispatch check', 'Gate pass', 'Delivered', 'Paid'];
const GROUPS = ['all', 'review', 'open', 'out', 'unpaid', 'paid', 'cancelled'];
const invoiceOf = (db, so_id) => one(db, `SELECT id,number,status,total,paid,hold_reason FROM invoices WHERE so_id=? AND kind='invoice' AND status!='cancelled' ORDER BY id DESC LIMIT 1`, so_id) || null;

/* o: an order row (status, hold, short, delivered_at, containers, verified, inv_note). inv: its invoice or null. */
function stageOf(o, inv) {
  const status = o.status, issued = !!(inv && inv.status === 'issued'), paid = issued && inv.paid >= inv.total - 0.005;
  const packed = ['packed', 'loading', 'dispatched'].includes(status), total = o.containers || 0;
  const checked = status === 'dispatched' || (total > 0 && (o.verified || 0) >= total);
  const flags = [status !== 'cancelled', !!inv, packed, issued, checked, status === 'dispatched', !!o.delivered_at, paid];
  let done = flags.findIndex(f => !f); if (done < 0) done = flags.length;
  const S = (key, label, next, group) => ({ key, label, done, flags, next, group });
  if (status === 'cancelled') return S('cancelled', 'Cancelled', null, 'cancelled');
  if (status === 'dispatched') {
    if (!o.delivered_at) return S('out', 'Out for delivery', { act: 'deliver', label: 'Mark delivered' }, 'out');
    return paid ? S('paid', 'Delivered and paid', null, 'paid') : S('delivered', 'Delivered, payment due', { act: 'pay', label: 'Record payment' }, 'unpaid');
  }
  if (o.hold) return S('hold', 'On credit hold', { act: 'hold', label: 'Review the credit hold' }, 'open');
  if (status === 'new') return S('placed', 'Waiting for stock', { act: 'stock', label: 'Check the stock or change the order' }, 'open');
  if (!packed) return S('picking', status === 'picking' ? 'Being picked' : (o.short ? 'Being picked (part short)' : 'Waiting for the picker'), { act: 'pick', label: 'See the pick task' }, 'open');
  if (!inv) return S('noinvoice', 'Packed, no invoice yet', { act: 'draft', label: 'Create the draft invoice' }, 'open');
  if (!issued) return S('review', 'Packed, invoice to approve', { act: 'approve', label: 'Review and approve the invoice' }, 'review');
  return checked ? S('gate', 'Ready for the gate pass', { act: 'gate', label: 'Pass the gate' }, 'open') : S('ready', 'Approved, ready for the dispatch check', { act: 'check', label: 'Do the dispatch check' }, 'open');
}
module.exports = { STEPS, GROUPS, stageOf, invoiceOf };
