'use strict';
/* Where an order stands, in six plain steps, and the one thing to do next. Used by the orders list, the order page, the route and the today screen. */
const { one } = require('./db');

const STEPS = ['Order placed', 'Stock reserved', 'Packed', 'Dispatched', 'Invoiced', 'Paid'];
const invoiceOf = (db, so_id) => one(db, `SELECT id,number,status,total,paid,hold_reason FROM invoices WHERE so_id=? AND kind='invoice' AND status!='cancelled' ORDER BY id DESC LIMIT 1`, so_id) || null;

function stageOf(o, inv) {
  const S = (key, label, done, next, group) => ({ key, label, done, next, group });
  if (o.status === 'cancelled') return S('cancelled', 'Cancelled', 0, null, 'cancelled');
  if (inv && inv.status === 'issued') return inv.paid >= inv.total - 0.005 ? S('paid', 'Paid', 6, null, 'paid') : S('billed', 'Billed, payment due', 5, { act: 'pay', label: 'Record payment' }, 'unpaid');
  if (inv && inv.status === 'draft') return S('invoice_draft', 'Invoice draft', o.status === 'dispatched' ? 4 : 2, { act: 'invoice', label: 'Check and issue the invoice' }, o.status === 'dispatched' ? 'to_bill' : 'open');
  if (o.hold) return S('hold', 'On credit hold', 1, { act: 'hold', label: 'Review the credit hold' }, 'open');
  if (o.status === 'dispatched') return S('dispatched', 'Dispatched, not billed', 4, { act: 'bill', label: 'Create the invoice' }, 'to_bill');
  if (o.status === 'packed' || o.status === 'loading') return S('packed', 'Packed, ready to dispatch', 3, { act: 'dispatch', label: 'Dispatch the order' }, 'open');
  if (o.status === 'picking') return S('packing', 'Being packed', 2, { act: 'pack', label: 'Finish packing' }, 'open');
  if (o.status === 'allocated') return S('reserved', o.short ? 'Part of the stock is short' : 'Stock reserved', 2, { act: 'pack', label: 'Pack the order' }, 'open');
  return S('placed', 'Waiting for stock', 1, { act: 'stock', label: 'Check the stock or change the order' }, 'open');
}
module.exports = { STEPS, stageOf, invoiceOf };
