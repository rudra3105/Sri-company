/* The simple way to use the software: a today screen, one place to punch orders, a clear order history, and one next step on every order.
   Plugs in after route.js. English only. */
(prev => { window.WMS_EXT = K => { prev && prev(K); extSimple(K); }; })(window.WMS_EXT);
function extSimple(K) {
'use strict';
const { $, esc, api, toast, bt, bd, opts, can, go, render, dialog, yes, V, A, F, M, MODULES, PARENT, CH, IN } = K;
const inr0 = n => '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN');
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const key = s => String(s == null ? '' : s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
const dmy = d => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';
const mod = id => MODULES.find(m => m[0] === id);

/* ---------- short menu, with a switch to the full one ---------- */
mod('out')[2].unshift(['punch', 'New order']);
const FULL = MODULES.map(m => [m[0], m[1], m[2].map(t => t.slice())]);
const fm = id => FULL.find(m => m[0] === id);
const simpleMenu = () => [
  ['home', 'Today', [['today', 'Today']]],
  ['orders', 'Orders', [['punch', 'New order'], ['orders', 'Order history'], ['route', 'Delivery route']]],
  ['work', 'Warehouse', [['w_pick', 'Pack'], ['w_dispatch', 'Dispatch'], ['w_receive', 'Receive stock'], ['w_putaway', 'Put away'], ['w_return', 'Returns']]],
  ['bill', 'Billing', fm('bill')[2]],
  ['stock', 'Stock', [['stock', 'Stock'], ['receiving', 'Supplier arrivals'], ['pos', 'Purchase orders']]],
  ...(fm('set') ? [['set', 'Setup', fm('set')[2]]] : [])
];
let simple = true; try { simple = localStorage.getItem('wms_menu') !== 'full'; } catch (e) {}
function applyMenu() { MODULES.length = 0; MODULES.push(...(simple ? simpleMenu() : FULL)); M.menu = simple ? 'simple' : 'full'; }
applyMenu();
A.menu = () => { simple = !simple; try { localStorage.setItem('wms_menu', simple ? 'simple' : 'full'); } catch (e) {} applyMenu(); render(true); };

/* ---------- shared pieces ---------- */
const AUTO = '<span class="chip auto">Automatic</span>', YOU = '<span class="chip you">You do this</span>';
const go1 = (v, t, cls = 'btn') => `<button class="${cls}" data-act="go" data-v="${v}">${t}</button>`;
const TONE = { placed: 'pending', reserved: 'pending', packing: 'pending', packed: 'pending', hold: 'high', dispatched: 'pending', invoice_draft: 'pending', billed: 'pending', paid: 'done', cancelled: 'high' };
const stageChip = o => bt(TONE[o.stage] || 'neutral', o.stage_label);
/* The one button that moves an order forward. */
function nextBtn(o, cls = 'btn sm') {
  const n = o.next; if (!n) return '';
  const inv = o.invoice, a = { pay: `data-act="paycust" data-a="${o.customer_id}"`, invoice: `data-act="open" data-v="invoice" data-a="${inv && inv.id}"`, bill: `data-act="billnow" data-a="${o.id}"`, dispatch: `data-act="godispatch" data-a="${o.id}"`, pack: `data-act="gopack" data-a="${o.id}"`, stock: `data-act="open" data-v="order" data-a="${o.id}"`, hold: `data-act="open" data-v="order" data-a="${o.id}"` }[n.act];
  if (!can('operator') && n.act !== 'stock') return '';
  return `<button class="${cls}" ${a}>${esc(n.label)}</button>`;
}
const needsM = (id, st) => { M.w = Object.assign({ results: [], rack: '' }, M.w || {}, { order: String(id) }); };
A.gopack = d => { needsM(d.a); go('w_pick'); };
A.godispatch = d => { needsM(d.a); go('w_dispatch'); };
A.billnow = async d => {
  const r = await api('POST', `/api/orders/${d.a}/bill`);
  if (r.error) return toast(r.error, true);
  toast(r.existing ? 'The invoice already exists' : r.issued ? `Invoice ${r.number} issued` : 'Invoice drafted. Check it and press Issue.'); go('invoice', r.id);
};
A.quickship = async d => {
  if (!await yes('This marks the order as loaded and dispatched without scanning each container, and creates the invoice. Use it only when the goods have really left the godown.', { ok: 'Dispatch and invoice' })) return;
  try {
    const r = await api('POST', `/api/orders/${d.a}/dispatch-bill`);
    if (r.error) return toast(r.error, true);
    toast(r.issued ? `Dispatched. Invoice ${r.number} issued.` : 'Dispatched. Invoice drafted: check it and press Issue.'); go('invoice', r.id);
  } catch (x) { toast(/No containers/.test(x.message) ? 'No stock is set aside for this order, so it cannot be dispatched. You can still bill it with "Bill now".' : x.message, true); }
};

/* ---------- today ---------- */
const step = (n, title, who, big, label, body, btns) => `<div class="stepc"><div class="stepc-h"><span class="stepn">${n}</span><b>${title}</b></div>${who}<div class="stepbig">${big}</div><div class="muted">${label}</div>${body ? `<div class="stepx">${body}</div>` : ''}<div class="stepb">${btns}</div></div>`;
V.today = async () => {
  const r = await api('GET', '/api/today'), s = r.steps;
  const att = r.attention.length ? `<div class="card"><h3>Needs you</h3>${r.attention.map(a => `<div class="attn ${a.tone}"><span><b>${a.count}</b> ${esc(a.text)}</span>${can('operator') ? go1(a.view, esc(a.button), 'btn sm') : ''}</div>`).join('')}</div>` : '<div class="card okc"><h3>✓ All good. Nothing needs you right now.</h3></div>';
  return `<h2>Today</h2><p class="lead">From order to payment. Each step says whether the software does it by itself or you do it.</p>
  ${att}
  <div class="steps5">
  ${step(1, 'Orders come in', YOU, s.orders.today, 'orders punched today', `Website orders arrive by themselves (${s.orders.web} waiting). Phone, WhatsApp and Excel orders are punched by you.`, go1('punch', 'New order'))}
  ${step(2, 'Stock is set aside', AUTO, s.stock.reserved, 'orders with stock reserved', s.stock.short ? `<b class="bad">${s.stock.short} order(s) are short of stock</b>` : 'The oldest stock is used first.', go1('orders', 'Order history', 'btn g'))}
  ${step(3, 'Pack and load', YOU, s.pack.to_pack, 'orders to pack', `Packed and waiting to be dispatched: <b>${s.pack.ready}</b>. Dispatched today: <b>${s.pack.dispatched_today}</b>.`, go1('w_pick', 'Pack') + go1('w_dispatch', 'Dispatch', 'btn g'))}
  ${step(4, 'Delivery', AUTO, s.deliver.stops, 'customers to deliver to', s.deliver.no_position ? `<b class="bad">${s.deliver.no_position} of them have no map position, so they are not on the route yet</b>` : 'The route is made from the godown by itself.', go1('route', 'Delivery route', 'btn g'))}
  ${step(5, 'Invoice and payment', `${AUTO} ${YOU}`, inr0(s.money.outstanding), 'still to collect' + (s.money.overdue ? ` (${inr0(s.money.overdue)} overdue)` : ''), `The invoice is made when the order is dispatched (${s.money.to_bill} waiting, ${s.money.drafts} draft to check). Payments are recorded by you.`, go1('pay', 'Record payment') + go1('orders', 'Order history', 'btn g'))}
  </div>`;
};
const dash0 = V.dashboard; V.dashboard = (...a) => simple ? V.today(...a) : dash0(...a);

/* ---------- order history ---------- */
const GROUPS = [['all', 'All'], ['open', 'In progress'], ['to_bill', 'To invoice'], ['unpaid', 'Payment due'], ['paid', 'Paid'], ['cancelled', 'Cancelled']];
M.oh = M.oh || { stage: 'open', q: '', from: '', to: '' };
V.orders = async () => {
  const o = M.oh, qs = new URLSearchParams({ stage: o.stage }); if (o.q) qs.set('q', o.q); if (o.from) qs.set('from', o.from); if (o.to) qs.set('to', o.to);
  const [rows, cnt] = await Promise.all([api('GET', '/api/orders?' + qs), api('GET', '/api/orders/counts')]);
  return `<h2>Order history</h2><p class="lead">Every order, where it stands, its invoice, and the next step. Press the button on the right to move an order forward.</p>
  <p class="noprint">${can('operator') ? go1('punch', 'New order') : ''}</p>
  <div class="tabsrow noprint">${GROUPS.map(([k, l]) => `<button class="pill ${o.stage === k ? 'on' : ''}" data-act="ohstage" data-s="${k}">${l} <span class="n">${cnt[k] ?? 0}</span></button>`).join('')}</div>
  <form class="card noprint" data-form="ohq"><div class="row"><div><label>Search order number or customer</label><input name="q" value="${esc(o.q)}"></div><div><label>From</label><input type="date" name="from" value="${esc(o.from)}"></div><div><label>To</label><input type="date" name="to" value="${esc(o.to)}"></div><button class="btn">Search</button><button type="button" class="btn g" data-act="ohclear">Clear</button></div></form>
  <div class="card">${K.table([['Order', r => `<b>${esc(r.number)}</b><br><small class="muted">${esc(dmy(r.created_at))}${r.source === 'web' ? ' · website' : ''}</small>`], ['Customer', r => esc(r.customer)], ['Deliver by', r => esc(dmy(r.delivery_date))], ['Value', r => `<span class="num">${r.value ? inr0(r.value) : ''}</span>`], ['Stage', r => stageChip(r) + (r.short ? ' ' + bt('high', 'short') : '')], ['Invoice', r => r.invoice ? `<button class="btn g sm" data-act="open" data-v="invoice" data-a="${r.invoice.id}">${esc(r.invoice.number || 'Draft')}</button><br><small class="muted">${inr0(r.invoice.total)}${r.invoice.status === 'issued' ? ' · paid ' + inr0(r.invoice.paid) : ''}</small>` : '<small class="muted">none yet</small>'], ['Next step', r => nextBtn(r) || '<small class="muted">Nothing to do</small>'], ['', r => `<button class="btn g sm" data-act="open" data-v="order" data-a="${r.id}">Open</button>`]], rows, null, 'No orders here. Change the filter above, or punch a new order.')}</div>`;
};
A.ohstage = d => { M.oh.stage = d.s; render(); };
A.ohclear = () => { M.oh = { stage: 'all', q: '', from: '', to: '' }; render(); };
F.ohq = async fd => { M.oh = Object.assign(M.oh, { q: fd.get('q') || '', from: fd.get('from') || '', to: fd.get('to') || '', stage: (fd.get('q') || fd.get('from') || fd.get('to')) ? 'all' : M.oh.stage }); render(); };

/* ---------- order page: where it stands and what to do ---------- */
const GUIDE = {
  placed: 'No stock is set aside for this order yet, because the stock is short or has not been received. Change the quantities below, or receive stock under Stock, Supplier arrivals. You can also bill the order now without dispatching.',
  reserved: 'Stock is set aside. The warehouse now picks and packs it: open Warehouse, Pack, and scan each container. If you are testing without scanners, use "Dispatch and invoice without scanning".',
  packing: 'Packing has started. Finish scanning the containers, or use "Dispatch and invoice without scanning".',
  packed: 'Everything is packed. Scan the containers at the gate to dispatch, or use "Dispatch and invoice without scanning".',
  hold: 'This customer is over the credit limit, so the order is on hold. Record their payment, or approve it under Billing, Autopilot.',
  dispatched: 'The order is out. The invoice is made and issued by itself within a minute when every check passes. You can create it right now with "Create the invoice".',
  invoice_draft: 'A draft invoice exists. Open it, check it, and press Issue.',
  billed: 'The invoice is issued. When the customer pays, press "Record payment".',
  paid: 'Everything is done: delivered, invoiced and paid.',
  cancelled: 'This order was cancelled.'
};
const order0 = V.order;
V.order = async id => {
  const html = await order0(id), o = await api('GET', '/api/orders/' + id), inv = o.invoice;
  const dots = o.steps.map((l, i) => `<li class="${i < o.done ? 'done' : i === o.done ? 'cur' : ''}"><span>${i < o.done ? '✓' : i + 1}</span>${esc(l)}</li>`).join('');
  const ship = can('manager') && ['placed', 'reserved', 'packing', 'packed'].includes(o.stage) ? `<button class="btn g" data-act="quickship" data-a="${id}">Dispatch and invoice without scanning</button>` : '';
  const billNow = can('operator') && ['placed', 'reserved', 'packing', 'packed'].includes(o.stage) ? `<button class="btn g" data-act="billnow" data-a="${id}">Bill now, dispatch later</button>` : '';
  const invLine = inv ? `<p>Invoice <b>${esc(inv.number || 'Draft')}</b>: ${inr(inv.total)}${inv.status === 'issued' ? ', paid ' + inr(inv.paid) : ' (draft)'} <button class="btn g sm" data-act="open" data-v="invoice" data-a="${inv.id}">Open invoice</button>${inv.hold_reason && inv.status === 'draft' ? `<br><small class="muted">Waiting because: ${esc(inv.hold_reason)}</small>` : ''}</p>` : '';
  const nb = o.next ? nextBtn({ ...o, id: o.id, customer_id: o.customer_id }, 'btn') : '';
  return `<div class="card flowc"><ol class="track">${dots}</ol><h3>${o.next ? 'Next: ' + esc(o.next.label) : esc(o.stage_label)}</h3><p>${esc(GUIDE[o.stage] || '')}${o.stage === 'hold' && o.hold_reason ? ' ' + esc(o.hold_reason) : ''}</p>${invLine}<p class="noprint">${nb} ${ship} ${billNow}</p></div>` + html;
};

/* ---------- order punch ---------- */
let ITEMS = [], CUST = [];
const ibySku = () => new Map(ITEMS.map(i => [i.sku.toUpperCase(), i])), ibyName = () => new Map(ITEMS.map(i => [key(i.name), i]));
const itemOf = t => { t = String(t || '').trim(); if (!t) return null; const sku = t.split(' — ')[0].trim().toUpperCase(); return ibySku().get(sku) || ibyName().get(key(t.split(' — ').slice(1).join(' — ') || t)) || null; };
const custOf = t => {
  t = String(t || '').trim(); if (!t) return null; const m = /·\s*(\d{6,})\s*$/.exec(t), ph = m ? m[1] : (/^\d{10}$/.test(t) ? t : '');
  return (ph && CUST.find(c => String(c.phone || '').replace(/\D/g, '').slice(-10) === ph)) || CUST.find(c => key(c.name) === key(t.replace(/·.*$/, ''))) || null;
};
const rowHtml = del => `<div class="qrow"><input class="qitem" list="dl_items" placeholder="Type the SKU or item name" autocomplete="off" aria-label="Item"><input class="qqty" type="number" min="0" step="any" placeholder="Qty" aria-label="Quantity"><span class="qunit muted"></span><span class="qamt"></span><button type="button" class="btn g sm" data-act="${del || 'qdel'}" aria-label="Remove this item">✕</button></div>`;
const dlItems = () => `<datalist id="dl_items">${ITEMS.map(i => `<option value="${esc(i.sku + ' — ' + i.name)}"></option>`).join('')}</datalist>`;
const dlCust = () => `<datalist id="dl_cust">${CUST.map(c => `<option value="${esc(c.name + (c.phone ? ' · ' + c.phone : ''))}"></option>`).join('')}</datalist>`;
let qTimer = 0;
V.punch = async () => {
  if (!can('operator')) return '<div class="note">Only staff can punch orders.</div>';
  const [it, cu, cnt] = await Promise.all([api('GET', '/api/items'), api('GET', '/api/customers'), api('GET', '/api/orders/counts')]);
  ITEMS = it.filter(i => i.active !== 0); CUST = cu; M.q = { cust: null };
  const bulk = await K.bulkCard();
  return `<h2>New order</h2><p class="lead">Orders reach you in three ways. Use the one that matches. After you save, the order is stock-reserved by itself and appears in Order history with its next step.</p>
  <div class="card"><h3>1. Phone or WhatsApp order ${YOU}</h3>
  <form data-form="orderquick" autocomplete="off">${dlItems()}${dlCust()}
  <div class="row"><div><label>Customer</label><input name="customer" list="dl_cust" placeholder="Type the name or number, then pick from the list" id="qcust"></div><div><label>Deliver by</label><input type="date" name="delivery_date"></div><div><label>Order came by</label><select name="src"><option>Phone</option><option>WhatsApp</option><option>Visit</option></select></div></div>
  <p id="qcinfo" class="muted"></p><p><button type="button" class="btn g" data-act="qrepeat">Repeat last order</button></p>
  <div id="qrows">${rowHtml()}</div><p id="qsum" class="qsum muted"></p><p><button class="btn" id="qsave" disabled>Save order</button></p></form></div>
  <div class="card"><h3>2. Excel sheet ${YOU}</h3><p class="muted">One sheet can hold the orders of many customers. Upload it below.</p></div>${bulk}
  <div class="card"><h3>3. Customer website ${AUTO}</h3><p>Customers order on the website themselves and the order appears in Order history. Nothing to do.</p></div>
  <p><button class="btn g" data-act="go" data-v="orders">Go to Order history (${cnt.all} orders)</button></p>`;
};
const qForm = () => $('form[data-form="orderquick"]');
const qRows = () => [...document.querySelectorAll('#qrows .qrow')];
async function qRefresh() {
  const f = qForm(); if (!f) return; const c = custOf(f.elements.customer.value); M.q.cust = c;
  $('#qcinfo').innerHTML = f.elements.customer.value.trim() ? (c ? `✓ <b>${esc(c.name)}</b>${c.delivery_time ? ' · delivers by ' + esc(c.delivery_time) : ''}${c.contact_person ? ' · ' + esc(c.contact_person) : ''}` : '<span class="bad">Customer not found. Pick one from the list.</span>') : '';
  const rs = qRows(), valid = [], seen = new Set(); let bad = false;
  rs.forEach(r => {
    const t = r.querySelector('.qitem').value.trim(), q = Number(r.querySelector('.qqty').value), it = itemOf(t); r._it = it; r._q = q;
    r.querySelector('.qitem').classList.toggle('badin', !!t && !it); r.querySelector('.qunit').textContent = it ? it.unit : ''; r.querySelector('.qamt').textContent = '';
    if (t && !it) bad = true;
    if (it && seen.has(it.id)) { bad = true; r.querySelector('.qamt').innerHTML = '<span class="bad">Added twice</span>'; } else if (it) seen.add(it.id);
    if (it && q > 0 && !r.querySelector('.qamt .bad')) valid.push(r);
  });
  const last = rs[rs.length - 1]; if (last && last.querySelector('.qitem').value.trim() && rs.length < 60) $('#qrows').insertAdjacentHTML('beforeend', rowHtml());
  let total = 0, noprice = 0;
  if (c && valid.length) {
    try {
      const m = await api('POST', '/api/orders/match', { customer_id: c.id, rows: valid.map(r => ({ SKU: r._it.sku, Qty: r._q })) });
      valid.forEach(r => { const l = m.lines.find(x => x.item_id === r._it.id), a = r.querySelector('.qamt'); if (l && l.rate) { a.textContent = inr(l.rate * r._q); total += l.rate * r._q; } else { a.innerHTML = '<span class="bad">No price</span>'; noprice++; } });
    } catch (e) { /* the price is only a help */ }
  }
  $('#qsum').innerHTML = valid.length ? `${valid.length} item(s)${total ? ' · ' + inr0(total) + ' before GST' : ''}${noprice ? ` · <b class="bad">${noprice} have no price, so the invoice cannot be made until a price is set</b>` : ''}` : '';
  $('#qsave').disabled = !(c && valid.length && !bad);
}
const qSoon = () => { clearTimeout(qTimer); qTimer = setTimeout(() => qRefresh().catch(x => toast(x.message, true)), 350); };
IN.push(e => { if (e.target.closest && e.target.closest('form[data-form="orderquick"]')) qSoon(); });
CH.push(e => { if (e.target.closest && e.target.closest('form[data-form="orderquick"]')) qSoon(); });
A.qdel = () => { const r = window.event.target.closest('.qrow'); if (qRows().length > 1) r.remove(); else r.querySelectorAll('input').forEach(i => { i.value = ''; }); qSoon(); };
A.qrepeat = async () => {
  const c = M.q && M.q.cust; if (!c) return toast('Choose the customer first', true);
  const r = await api('GET', `/api/customers/${c.id}/last-order`); if (!r.order) return toast('This customer has no earlier order', true);
  $('#qrows').innerHTML = r.lines.map(() => rowHtml()).join('') + rowHtml();
  qRows().forEach((row, i) => { const l = r.lines[i]; if (l) { row.querySelector('.qitem').value = l.sku + ' — ' + l.name; row.querySelector('.qqty').value = l.qty; } });
  toast('Filled from ' + r.order.number); await qRefresh();
};
F.orderquick = async fd => {
  await qRefresh(); const c = M.q.cust; if (!c) throw new Error('Choose the customer');
  const lines = qRows().filter(r => r._it && r._q > 0).map(r => ({ item_id: r._it.id, req_qty: r._q }));
  if (!lines.length) throw new Error('Add at least one item');
  const r = await api('POST', '/api/orders', { customer_id: c.id, delivery_date: fd.get('delivery_date') || undefined, note: fd.get('src') + ' order', lines });
  toast(r.number + ' created'); go('order', r.id);
};

/* ---------- change an order ---------- */
const order1 = V.order;
V.order = async id => {
  const html = await order1(id), o = await api('GET', '/api/orders/' + id);
  if (!can('operator') || !['new', 'allocated'].includes(o.status)) return html;
  if (!ITEMS.length) { const it = await api('GET', '/api/items'); ITEMS = it.filter(i => i.active !== 0); }
  const qty = l => l.req_qty || (l.unit_qty > 0 ? l.qty * l.unit_qty : l.qty);
  return html + `<form class="card noprint" data-form="orderedit" data-id="${id}">${dlItems()}<h3>Change this order</h3><p class="muted">You can change it until packing starts. Stock is set aside again by itself.</p>
  <div id="erows">${o.lines.map(l => `<div class="qrow"><input class="qitem" value="${esc(l.sku + ' — ' + l.item)}" list="dl_items" aria-label="Item"><input class="qqty" type="number" min="0" step="any" value="${esc(qty(l))}" aria-label="Quantity"><span class="qunit muted">${esc(l.unit || '')}</span><span class="qamt"></span><button type="button" class="btn g sm" data-act="edel" aria-label="Remove">✕</button></div>`).join('')}${rowHtml('edel')}</div>
  <div class="row"><div><label>Deliver by</label><input type="date" name="delivery_date" value="${esc(o.delivery_date || '')}"></div></div><p><button class="btn">Save changes</button></p></form>`;
};
A.edel = () => { window.event.target.closest('.qrow').remove(); };
F.orderedit = async (fd, f) => {
  const lines = [...f.querySelectorAll('.qrow')].map(r => ({ it: itemOf(r.querySelector('.qitem').value), q: Number(r.querySelector('.qqty').value), t: r.querySelector('.qitem').value.trim() })).filter(x => x.t || x.q);
  for (const l of lines) if (!l.it) throw new Error(`"${l.t}" is not an item. Pick from the list.`);
  await api('PATCH', '/api/orders/' + f.dataset.id, { lines: lines.map(l => ({ item_id: l.it.id, qty: l.q })), delivery_date: fd.get('delivery_date') || '' });
  toast('Order changed'); render();
};

/* ---------- the route: what to do next ---------- */
const route0 = V.route;
V.route = async () => {
  const html = await route0(), date = (M.route && M.route.date) || new Date().toLocaleDateString('en-CA'), r = await api('GET', '/api/route?date=' + date);
  const orders = r.stops.concat(r.no_location || []).flatMap(s => s.orders || []), n = k => orders.filter(o => o.stage === k).length;
  const toPack = n('reserved') + n('packing') + n('placed'), packed = n('packed');
  const li = (ok, text, btn) => `<li class="${ok ? 'done' : 'cur'}"><span>${ok ? '✓' : '•'}</span><div>${text}${btn ? '<div class="stepb">' + btn + '</div>' : ''}</div></li>`;
  const guide = `<div class="card flowc"><h3>What to do with this route</h3><ol class="todo">
  ${li(!r.no_location.length, r.no_location.length ? `<b>${r.no_location.length} customer(s) have no map position.</b> Enter their position in the list at the bottom of this page. They are left out of the route until then.` : 'Every customer on the route has a position.')}
  ${li(!toPack && orders.length > 0, toPack ? `<b>${toPack} order(s) still need packing.</b>` : orders.length ? 'Every order is packed.' : 'No open orders.', toPack ? go1('w_pick', 'Go to packing', 'btn sm') : '')}
  ${li(false, `Print the run sheet, load the vehicle with the <b>last stop first</b>, then scan each order at the gate (Warehouse, Dispatch)${packed ? ` (${packed} ready)` : ''}.`, go1('w_dispatch', 'Go to dispatch', 'btn sm') + `<button class="btn g sm" data-act="print">Print run sheet</button>`)}
  ${li(false, 'When an order is dispatched it leaves this list and moves to <b>Dispatched today</b> below. Its invoice is created and issued by itself, then you record the payment when money comes in.')}</ol></div>`;
  const done = r.dispatched && r.dispatched.length ? `<div class="card"><h3>Dispatched today (${r.dispatched.length})</h3>${K.table([['Order', o => `<b>${esc(o.number)}</b>`], ['Customer', o => esc(o.customer)], ['Stage', o => stageChip(o)], ['Invoice', o => o.invoice ? esc(o.invoice.number || 'Draft') + ' · ' + inr0(o.invoice.total) : '<small class="muted">not yet</small>'], ['Next step', o => nextBtn({ ...o, customer_id: o.customer_id }) || '<small class="muted">Nothing to do</small>'], ['', o => `<button class="btn g sm" data-act="open" data-v="order" data-a="${o.id}">Open</button>`]], r.dispatched)}</div>` : '';
  return html.replace('<form class="card noprint" data-form="routeq">', guide + '<form class="card noprint" data-form="routeq">') + done;
};
}
