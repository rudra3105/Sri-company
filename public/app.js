(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LV = { viewer: 1, operator: 2, manager: 3, admin: 4 };
let token = null, me = null, view = 'dashboard', arg = null, M = {};
try { token = localStorage.getItem('wms_token'); } catch (e) {}

let busy = 0;
async function api(method, path, body) {
  busy++; document.body.classList.add('busy');
  try { return await api0(method, path, body); } finally { if (--busy <= 0) document.body.classList.remove('busy'); }
}
async function api0(method, path, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let d = {}; try { d = await r.json(); } catch (e) {}
  if (r.status === 401 && path !== '/api/login') { signOut(); throw new Error('Signed out. Sign in again.'); }
  if (!r.ok) throw new Error(d.error || 'Error ' + r.status);
  return d;
}
async function download(path, name) {
  const r = await fetch(path, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) return toast('Download failed', true);
  const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function toast(m, err) { const d = document.createElement('div'); d.className = 't' + (err ? ' err' : ''); d.textContent = m; $('#toast').append(d); setTimeout(() => d.remove(), err ? 7000 : 3500); }
const can = r => me && LV[me.role] >= LV[r];
const bd = s => `<span class="b s-${esc(s)}">${esc(String(s).replace(/_/g, ' '))}</span>`;
const bt = (cls, text) => `<span class="b s-${esc(cls)}">${esc(text)}</span>`;
const dt = s => s ? esc(String(s).replace('T', ' ').slice(0, 16)) : '';
const opts = (rows, v = 'id', l = 'name', blank) => (blank ? `<option value="">${esc(blank)}</option>` : '') + rows.map(r => `<option value="${esc(r[v])}">${esc(typeof l === 'function' ? l(r) : r[l])}</option>`).join('');
function table(cols, rows, rowAttr, empty) {
  if (!rows.length) return `<div class="empty">${esc(empty || 'Nothing here yet.')}</div>`;
  return `<div class="tw"><table><tr>${cols.map(c => `<th>${esc(c[0])}</th>`).join('')}</tr>${rows.map(r => `<tr ${rowAttr ? rowAttr(r) : ''}>${cols.map(c => `<td>${c[1](r)}</td>`).join('')}</tr>`).join('')}</table></div>`;
}
function enhance(root) {
  root.querySelectorAll('.tw > table').forEach(t => {
    const n = t.querySelectorAll('tr').length - 1;
    if (n >= 3) t.classList.add('sortable');
    if (n >= 12) { const i = document.createElement('input'); i.className = 'tfilter'; i.placeholder = 'Filter this list'; i.setAttribute('aria-label', 'Filter this list'); t.parentElement.before(i); }
  });
}
const cellVal = td => { const t = td.textContent.trim(); return /^[-\u20b9]?[\d,]*\.?\d+%?$/.test(t) ? parseFloat(t.replace(/[,\u20b9%]/g, '')) : t.toLowerCase(); };
function sortTable(th) {
  const t = th.closest('table'); if (!t.classList.contains('sortable')) return;
  const idx = [...th.parentElement.children].indexOf(th), dir = th.dataset.dir === 'asc' ? 'desc' : 'asc';
  t.querySelectorAll('th').forEach(x => { delete x.dataset.dir; }); th.dataset.dir = dir;
  const rows = [...t.querySelectorAll('tr')].slice(1);
  rows.sort((a, b) => { const x = cellVal(a.children[idx]), y = cellVal(b.children[idx]); const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }); return dir === 'asc' ? c : -c; });
  rows.forEach(r => t.append(r));
}
const lines3 = (itemsHtml) => `<div class="lines"><div class="row"><div><label>Item 1</label><select name="item0">${itemsHtml}</select></div><div><label>Containers</label><input name="qty0" type="number" min="1" value="" placeholder="0"></div></div></div><button type="button" class="btn g sm addline" data-act="addline">+ Add another item</button>`;
const readLines = fd => { const out = []; for (let i = 0; i < 12; i++) { const it = fd.get('item' + i), q = Number(fd.get('qty' + i)); if (it && q > 0) out.push({ item_id: Number(it), qty: q }); } return out; };

/* ---------- views ---------- */
const MODULES = [
  ['home', 'Home', [['dashboard', 'Dashboard']]],
  ['work', 'Work', [['w_receive', 'Receive'], ['w_putaway', 'Put away'], ['w_pick', 'Pick and pack'], ['w_dispatch', 'Dispatch'], ['w_return', 'Returns']]],
  ['in', 'Inbound', [['receiving', 'Arrivals'], ['pos', 'Purchase orders']]],
  ['out', 'Outbound', [['orders', 'Customer orders'], ['transfers', 'Transfers']]],
  ['inv', 'Inventory', [['stock', 'Stock'], ['containers', 'Containers and tags'], ['audits', 'Stock audits'], ['labels', 'Print labels']]],
  ['ctl', 'Control', [['exceptions', 'Exceptions'], ['automation', 'Automation'], ['reports', 'Reports'], ['analytics', 'Analytics']]],
  ['rfid', 'RFID', [['pilot', 'Pilot test'], ['profit', 'Profit model'], ['simulator', 'Scan simulator']]],
  ['set', 'Setup', [['set_import', 'Import data'], ['set_wh', 'Warehouses'], ['set_items', 'Items'], ['set_parties', 'Suppliers and customers'], ['set_readers', 'Readers'], ['set_users', 'Users'], ['set_rules', 'Rules']]]
];
const PARENT = { arrival: 'receiving', po: 'pos', grn: 'pos', order: 'orders', dn: 'orders', transfer: 'transfers', container: 'containers', audit: 'audits' };
const modOf = v => { v = PARENT[v] || v; return MODULES.find(m => m[2].some(t => t[0] === v)) || MODULES[0]; };
const FOLD = { arrival: 'Record vehicle arrival', po: 'New purchase order', order: 'New customer order',  transfer: 'New transfer', audit: 'Start a stock audit', pilot: 'Record a test', godown: 'Add godown', location: 'Add location', item: 'Add item', supplier: 'Add supplier', customer: 'Add customer', reader: 'Add reader', user: 'Add user', replacetag: 'Replace this tag' };
function fold(root) {
  root.querySelectorAll('form[data-form]').forEach(f => {
    const l = FOLD[f.dataset.form]; if (!l) return;
    const d = document.createElement('details'), s = document.createElement('summary'), b = document.createElement('div');
    d.className = 'fold'; s.textContent = l; b.className = 'fold-body'; f.classList.remove('card');
    const h = f.querySelector(':scope>h3'); if (h) h.remove();
    f.replaceWith(d); d.append(s, b); b.append(f);
  });
}
const bar = (n, mx) => `<svg class="bar" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label="${n} of ${mx}"><rect class="track" width="100" height="8"/><rect class="fill" width="${mx ? Math.max(n ? 2 : 0, Math.round(n / mx * 100)) : 0}" height="8"/></svg>`;
function hbars(rows) {
  if (!rows.length) return '<p class="muted">No data yet.</p>';
  const mx = Math.max(1, ...rows.map(r => r.value)), W = 760, lw = 110, vw = 60, bw = W - lw - vw, H = 32;
  return `<svg class="chart" viewBox="0 0 ${W} ${rows.length * H}" role="img" aria-label="${esc(rows.map(r => r.label + ' ' + r.value).join(', '))}">${rows.map((r, i) => { const y = i * H, w = r.value ? Math.max(4, Math.round(r.value / mx * bw)) : 0; return `<text x="0" y="${y + 20}">${esc(r.label)}</text><rect class="track" x="${lw}" y="${y + 7}" width="${bw}" height="16" rx="4"/><rect class="fill" x="${lw}" y="${y + 7}" width="${w}" height="16" rx="4"/><text class="val" x="${W}" y="${y + 20}" text-anchor="end">${esc(r.value.toLocaleString('en-IN'))}</text>`; }).join('')}</svg>`;
}
const V = {};

V.dashboard = async () => {
  const [d, te, w] = await Promise.all([api('GET', '/api/dashboard'), api('GET', '/api/tag-economics'), api('GET', '/api/worklist')]);
  const st = d.containers, n = k => st[k] || 0;
  const openN = d.open_exceptions.reduce((a, x) => a + x.n, 0);
  const stages = [['pending', 'Tagged'], ['in_stock', 'In stock'], ['allocated', 'Reserved'], ['packed', 'Packed'], ['verified', 'At dispatch gate'], ['dispatched', 'With customers'], ['empty', 'Returned']];
  const todo = w.todo.length ? `<ul class="attn">${w.todo.map(x => `<li><i class="dot s-${x.tone}"></i><button data-act="nav" data-v="${x.view}">${esc(x.label)}</button><span class="n">${x.count}</span></li>`).join('')}</ul>` : '<p class="muted">Nothing needs your attention. The system is handling everything.</p>';
  const feed = w.activity.length ? `<ul class="feed">${w.activity.map(x => `<li>${bd(x.result)} <code>${esc(x.code)}</code><span class="muted">${esc(x.reader)}, ${new Date(x.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></li>`).join('')}</ul>` : '<p class="muted">No scans yet. Scans from readers appear here as they happen.</p>';
  const undone = w.setup.filter(x => !x.done);
  const setup = undone.length && can('admin') ? `<div class="card setup"><h3>Get started: ${w.setup.length - undone.length} of ${w.setup.length} done</h3><ol class="steps">${w.setup.map(x => `<li class="${x.done ? 'done' : ''}"><span>${x.done ? '✓' : ''}</span>${esc(x.label)}${x.done ? `<small>${x.count} so far</small>` : ''}</li>`).join('')}</ol><button class="btn" data-act="nav" data-v="set_import">Import your data</button></div>` : '';
  return `<h2>Dashboard</h2>${setup}
  <div class="grid2"><div class="card"><h3>Today</h3>${todo}</div><div class="card"><h3>Live activity</h3>${feed}</div></div>
  <div class="stats"><div class="stat"><b>${Math.round(d.stock_qty).toLocaleString('en-IN')} kg</b><span>Stock on hand</span></div>
  <div class="stat ${openN ? 'bad' : ''}"><b>${openN}</b><span>Open exceptions</span></div>
  <div class="stat"><b>${d.read_quality ?? '-'}${d.read_quality != null ? '%' : ''}</b><span>Good reads, last 24 hours</span></div>
  <div class="stat"><b>${te.recovery_rate_pct ?? '-'}${te.recovery_rate_pct != null ? '%' : ''}</b><span>Containers recovered</span></div></div>
  <div class="card"><h3>Containers by stage</h3><div class="pipe">${stages.map(([k, l]) => `<button data-act="pipe" data-s="${k}"><b>${n(k).toLocaleString('en-IN')}</b><span>${l}</span></button>`).join('')}</div>
  <p class="muted sub">Between godowns: ${n('in_transit')}. Lost: ${n('lost')}. Removed by audit: ${n('adjusted_out')}.</p></div>
  <div class="card"><h3>Containers in each godown</h3>${hbars(d.by_godown.map(g => ({ label: g.godown, value: g.n })))}</div>`;
};

V.receiving = async () => {
  const [pos, sup, gd, it, arr] = await Promise.all([api('GET', '/api/po'), api('GET', '/api/suppliers'), api('GET', '/api/godowns'), api('GET', '/api/items'), api('GET', '/api/arrivals')]);
  const openPo = pos.filter(p => !['received', 'closed'].includes(p.status));
  return `<h2>Vehicle arrivals</h2>
  ${can('operator') ? `<form class="card" data-form="arrival"><h3>Supplier vehicle arrived</h3><p class="muted">Record the arrival against its purchase order. The system then checks what was ordered against what is actually scanned in.</p><div class="row"><div><label>Purchase order</label><select name="po_id">${opts(openPo, 'id', p => `${p.number}, ${p.supplier}, ${p.ordered} containers`)}</select></div><div><label>Vehicle no.</label><input name="vehicle_no"></div><div><label>Driver</label><input name="driver"></div><div><label>Supplier invoice no.</label><input name="invoice_no"></div></div><button class="btn">Record arrival</button></form>` : ''}
  <div class="card"><h3>Arrivals</h3>${table([['Arrival', r => `<b>${esc(r.number)}</b>`], ['PO', r => esc(r.po_number)], ['Supplier', r => esc(r.supplier)], ['Vehicle', r => esc(r.vehicle_no || '')], ['Invoice', r => esc(r.invoice_no || '')], ['Arrived', r => dt(r.arrived_at)], ['Status', r => bd(r.status)]], arr, r => `class="link" data-act="open" data-v="arrival" data-a="${r.id}"`)}</div>`;
};
V.pos = async () => {
  const [pos, sup, gd, it] = await Promise.all([api('GET', '/api/po'), api('GET', '/api/suppliers'), api('GET', '/api/godowns'), api('GET', '/api/items')]);
  return `<h2>Purchase orders</h2>  ${can('manager') ? `<form class="card" data-form="po"><h3>New purchase order</h3><div class="row"><div><label>Supplier</label><select name="supplier_id">${opts(sup)}</select></div><div><label>Receiving godown</label><select name="godown_id">${opts(gd)}</select></div></div>${lines3(opts(it, 'id', 'name', 'No item'))}<button class="btn">Create purchase order</button></form>` : ''}
  <div class="card"><h3>Purchase orders</h3>${table([['PO', r => `<b>${esc(r.number)}</b>`], ['Supplier', r => esc(r.supplier)], ['Godown', r => esc(r.godown)], ['Ordered', r => r.ordered], ['Tagged', r => r.tagged], ['Received', r => r.received], ['Status', r => bd(r.status)]], pos, r => `class="link" data-act="open" data-v="po" data-a="${r.id}"`)}</div>`;
};
V.arrival = async id => {
  const a = await api('GET', '/api/arrivals/' + id), done = a.status === 'verified';
  return `<p><button class="btn g sm" data-act="go" data-v="receiving">Back</button></p><h2>${esc(a.number)} ${bd(a.status)}</h2><p class="muted">${esc(a.supplier)}, ${esc(a.po_number)}, vehicle ${esc(a.vehicle_no || '-')}, driver ${esc(a.driver || '-')}, invoice ${esc(a.invoice_no || '-')}, at ${esc(a.godown)}</p>
  ${a.lines.some(l => l.untagged > 0) && !done ? '<div class="note">Tags are not issued for every ordered container. Open the purchase order and issue tags before the goods are scanned at the gate.</div>' : ''}
  <div class="card"><h3>Ordered against received (live)</h3>${table([['Item', r => esc(r.item)], ['Ordered', r => r.ordered], ['Tagged', r => r.tagged], ['Received', r => r.received], ['Short', r => r.short > 0 ? `<b class="b s-high">${r.short}</b>` : '0']], a.lines)}
  ${a.grns.map(g => `<button class="btn g sm" data-act="open" data-v="grn" data-a="${g.id}">${esc(g.number)}</button>`).join('')}</div>
  ${!done && can('operator') ? `<form class="card" data-form="arrverify" data-id="${a.id}"><h3>Finish checking this delivery</h3><div class="row"><div><label>Containers that arrived with no tag or order</label><input name="extra" type="number" min="0" value="0"></div><div><label>Note</label><input name="note"></div></div><button class="btn">Verify delivery</button></form>` : done ? `<div class="note">Verified ${dt(a.verified_at)}. ${a.extra_untagged ? a.extra_untagged + ' extra container(s) reported.' : 'No extra containers.'}</div>` : ''}`;
};
V.po = async id => {
  const p = await api('GET', '/api/po/' + id);
  return `<p><button class="btn g sm" data-act="go" data-v="pos">Back</button></p><h2>${esc(p.number)} ${bd(p.status)}</h2><p class="muted">${esc(p.supplier)}, receiving at ${esc(p.godown)}</p>
  <div class="card">${table([['Item', r => esc(r.item)], ['Ordered', r => r.qty], ['Tags issued', r => r.issued], ['Received', r => r.received], ['', r => can('manager') && r.issued < r.qty ? `<button class="btn sm" data-act="issue" data-po="${p.id}" data-line="${r.id}">Issue ${r.qty - r.issued} tags</button>` : '']], p.lines)}
  <p><button class="btn sm" data-act="labpo" data-a="${p.id}">Print labels</button> <button class="btn g sm" data-act="csv" data-path="/api/po/${p.id}/tags?format=csv" data-name="tags-${esc(p.number)}.csv">Download tag list (CSV)</button></p><div id="issued"></div></div>
  <div class="card"><h3>Goods receipt notes</h3>${table([['GRN', r => esc(r.number)], ['Created', r => dt(r.created_at)], ['', r => `<button class="btn g sm" data-act="open" data-v="grn" data-a="${r.id}">Open</button>`]], p.grns)}</div>`;
};
V.grn = async id => {
  const g = await api('GET', '/api/grns/' + id);
  return `<p class="noprint"><button class="btn g sm" data-act="back">Back</button> <button class="btn sm" data-act="print">Print</button></p><h2>Goods receipt note ${esc(g.number)}</h2><p>${esc(g.po_number)} from ${esc(g.supplier)}, received at ${esc(g.godown)}, ${dt(g.created_at)}</p>${table([['Tag', r => `<code>${esc(r.code)}</code>`], ['Item', r => esc(r.item)], ['Batch', r => esc(r.batch_no)], ['Expiry', r => esc(r.expiry)], ['Put away to', r => esc(r.location || '')]], g.lines)}<p>${g.lines.length} containers</p>`;
};

V.orders = async () => {
  const [os, cu, gd, it] = await Promise.all([api('GET', '/api/orders'), api('GET', '/api/customers'), api('GET', '/api/godowns'), api('GET', '/api/items')]);
  return `<h2>Orders</h2>${can('operator') ? `<form class="card" data-form="order"><h3>New customer order</h3><div class="row"><div><label>Customer</label><select name="customer_id">${opts(cu)}</select></div><div><label>Ship from</label><select name="godown_id">${opts(gd, 'id', 'name', 'Choose automatically')}</select></div><div><label>Delivery date</label><input name="delivery_date" type="date"></div></div>${lines3(opts(it, 'id', 'name', 'No item'))}<button class="btn">Create and allocate</button></form>` : ''}
  <div class="card">${table([['Order', r => `<b>${esc(r.number)}</b>`], ['Customer', r => esc(r.customer)], ['Godown', r => esc(r.godown || '')], ['Deliver by', r => esc(r.delivery_date || '')], ['Ordered', r => r.ordered], ['Allocated', r => r.containers], ['From', r => r.source === 'web' ? bt('new', 'Website') + ' ' + bt('neutral', 'COD') : '<small class="muted">Staff</small>'], ['Status', r => bd(r.status) + (r.short ? ' ' + bt('high', 'short') : '')]], os, r => `class="link" data-act="open" data-v="order" data-a="${r.id}"`)}</div>`;
};
V.order = async id => {
  const o = await api('GET', '/api/orders/' + id), live = !['dispatched', 'cancelled'].includes(o.status);
  return `<p class="noprint"><button class="btn g sm" data-act="go" data-v="orders">Back</button></p><h2>${esc(o.number)} ${bd(o.status)}</h2><p class="muted">${esc(o.customer)}${o.godown ? ', from ' + esc(o.godown) : ''}${o.delivery_date ? ', deliver by ' + esc(o.delivery_date) : ''}${o.short ? '. Not enough stock for the full order.' : ''}</p>${o.source === 'web' ? `<div class="note"><b>Website order, cash on delivery.</b> Collect the money on delivery and record it as a payment.${o.ship_address ? `<br>Deliver to: ${esc(o.ship_address)}` : ''}${o.delivery_slot ? `<br>Preferred time: ${esc(o.delivery_slot)}` : ''}${o.customer_note ? `<br>Customer note: ${esc(o.customer_note)}` : ''}</div>` : ''}
  ${o.status === 'allocated' || o.status === 'picking' ? '<div class="note">Walk the pick list below. Scanning at the packing station and then the dispatch gate completes the order automatically.</div>' : ''}
  <div class="card"><h3>Lines</h3>${table([['Item', r => esc(r.item)], ['Containers', r => r.qty]], o.lines)}
  <h3>Pick list (oldest expiry first)</h3>${table([['Location', r => esc(r.location || '-')], ['Tag', r => `<code>${esc(r.code)}</code>`], ['Item', r => esc(r.item)], ['Batch', r => esc(r.batch_no)], ['Expiry', r => esc(r.expiry)], ['State', r => bd(r.status)]], o.picks)}
  <div class="noprint">${live && can('manager') ? `<button class="btn g" data-act="alloc" data-a="${o.id}">Re-allocate</button><button class="btn d" data-act="cancel" data-a="${o.id}">Cancel order</button><button class="btn g" data-act="force" data-a="${o.id}">Confirm dispatch manually</button>` : ''}${o.note_id ? `<button class="btn" data-act="open" data-v="dn" data-a="${o.note_id}">Dispatch note</button>` : ''}</div></div>
  ${o.exceptions.length ? `<div class="card"><h3>Exceptions on this order</h3>${table([['Type', r => esc(r.type)], ['Detail', r => esc(r.detail)], ['Status', r => bd(r.status)]], o.exceptions)}</div>` : ''}`;
};
V.dn = async id => {
  const n = await api('GET', '/api/dispatch-notes/' + id);
  return `<p class="noprint"><button class="btn g sm" data-act="back">Back</button> <button class="btn sm" data-act="print">Print</button></p><h2>Dispatch note ${esc(n.number)}</h2><p>Order ${esc(n.order_number)} to ${esc(n.customer)}, from ${esc(n.godown || '')}, ${dt(n.created_at)}</p>${table([['Tag', r => `<code>${esc(r.code)}</code>`], ['Item', r => esc(r.item)], ['Batch', r => esc(r.batch_no)], ['Expiry', r => esc(r.expiry)]], n.lines)}<p>${n.lines.length} containers. Returnable containers must be brought back.</p>`;
};

V.transfers = async () => {
  const [ts, gd, it] = await Promise.all([api('GET', '/api/transfers'), api('GET', '/api/godowns'), api('GET', '/api/items')]);
  return `<h2>Transfers between godowns</h2>${can('manager') ? `<form class="card" data-form="transfer"><div class="row"><div><label>From</label><select name="from_godown">${opts(gd)}</select></div><div><label>To</label><select name="to_godown">${opts(gd)}</select></div></div>${lines3(opts(it, 'id', 'name', 'No item'), 2)}<button class="btn">Create transfer</button></form>` : ''}
  <div class="card">${table([['Transfer', r => `<b>${esc(r.number)}</b>`], ['From', r => esc(r.from_name)], ['To', r => esc(r.to_name)], ['Not yet received', r => r.pending_containers], ['Status', r => bd(r.status)]], ts, r => `class="link" data-act="open" data-v="transfer" data-a="${r.id}"`)}</div>`;
};
V.transfer = async id => {
  const t = await api('GET', '/api/transfers/' + id);
  return `<p><button class="btn g sm" data-act="go" data-v="transfers">Back</button></p><h2>${esc(t.number)} ${bd(t.status)}</h2><p class="muted">${esc(t.from_name)} to ${esc(t.to_name)}. Scan at the source dispatch gate, then at the destination inbound gate.</p><div class="card">${table([['Tag', r => `<code>${esc(r.code)}</code>`], ['Item', r => esc(r.item)], ['Batch', r => esc(r.batch_no)], ['Expiry', r => esc(r.expiry)], ['State', r => bd(r.status)]], t.containers)}</div>`;
};

V.stock = async () => {
  const [s, it] = await Promise.all([api('GET', '/api/stock'), api('GET', '/api/items')]);
  return `<h2>Stock</h2><div class="card"><p><button class="btn g sm" data-act="csv" data-path="/api/stock?format=csv" data-name="stock.csv">Download CSV</button></p>${table([['Item', r => esc(r.item)], ['Godown', r => esc(r.godown)], ['Containers available', r => r.available], ['Reserved', r => r.reserved], ['Quantity', r => (Math.round(r.quantity * 10) / 10) + ' ' + esc(r.unit)], ['Earliest expiry', r => esc(r.earliest_expiry)]], s)}</div>`;
};

V.containers = async () => {
  const q = M.cq || {}, qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString();
  const [cs, it, gd] = await Promise.all([api('GET', '/api/containers?limit=300' + (qs ? '&' + qs : '')), api('GET', '/api/items'), api('GET', '/api/godowns')]);
  M.clist = cs;
  const st = ['pending', 'in_stock', 'allocated', 'packed', 'verified', 'in_transit', 'dispatched', 'empty', 'lost', 'adjusted_out'];
  return `<h2>Containers and tags</h2><form class="card" data-form="csearch"><div class="row"><div><label>Tag code</label><input name="q" value="${esc(q.q || '')}"></div><div><label>Status</label><select name="status"><option value="">Any</option>${st.map(s => `<option ${q.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div><div><label>Item</label><select name="item_id">${opts(it, 'id', 'name', 'Any')}</select></div><div><label>Godown</label><select name="godown_id">${opts(gd, 'id', 'name', 'Any')}</select></div><button class="btn">Search</button></div></form>
  ${cs.length ? '<p class="noprint"><button class="btn g sm" data-act="labcont">Print labels for this list</button></p>' : ''}
  <div class="card">${table([['Tag', r => `<code>${esc(r.code)}</code>`], ['Item', r => esc(r.item)], ['Status', r => bd(r.status)], ['Where', r => esc(r.customer || [r.godown, r.location].filter(Boolean).join(' / '))], ['Batch', r => esc(r.batch_no)], ['Expiry', r => esc(r.expiry)], ['Trips', r => r.cycles]], cs, r => `class="link" data-act="open" data-v="container" data-a="${esc(r.code)}"`)}</div>`;
};
V.container = async code => {
  const c = await api('GET', '/api/containers/' + encodeURIComponent(code));
  return `<p><button class="btn g sm" data-act="go" data-v="containers">Back</button></p><h2><code>${esc(c.code)}</code> ${bd(c.status)}</h2><p class="muted">${esc(c.item || '')}, ${c.qty} kg, batch ${esc(c.batch_no || '-')}, expiry ${esc(c.expiry || '-')}, ${c.cycles} trips, ${esc(c.container_type)} container, tag ${c.tag_verified ? 'checked at encoder' : 'not checked at encoder'}</p>
  ${can('operator') ? `<form class="card" data-form="replacetag" data-code="${esc(c.code)}"><h3>Replace this tag</h3><p class="muted">Use when the tag is damaged, unreadable or came off. The old code stops working and any scan of it raises an alert.</p><div class="row"><div><label>New tag code</label><input name="new_code" required></div><div><label>Reason</label><select name="reason"><option value="damaged">damaged</option><option value="unreadable">unreadable</option><option value="lost_tag">tag fell off</option><option value="other">other</option></select></div><button class="btn">Replace tag</button></div></form>` : ''}
  <div class="card"><h3>History</h3>${table([['Time', r => dt(r.ts)], ['Event', r => esc(r.type.replace(/_/g, ' '))], ['Reference', r => esc(r.ref || '')], ['From', r => esc(r.from_godown || '')], ['To', r => esc(r.to_godown || '')], ['Location', r => esc(r.location || '')]], c.movements)}</div>
  ${c.tag_history.length ? `<div class="card"><h3>Earlier tags on this container</h3>${table([['When', r => dt(r.ts)], ['Old tag', r => `<code>${esc(r.old_code)}</code>`], ['New tag', r => `<code>${esc(r.new_code)}</code>`], ['Reason', r => esc(r.reason)]], c.tag_history)}</div>` : ''}`;
};

const EXC = { UNKNOWN_TAG: ['Unknown tag', 'A tag that is not in the system was read. Find the container and encode it, or remove the tag.'], RETIRED_TAG: ['Old tag read', 'This tag was replaced. Take the old tag off the container.'], WRONG_DISPATCH: ['Wrong container at dispatch', 'Take it off the vehicle and load the right one.'], WRONG_PICK: ['Wrong container picked', 'Put it back and pick the one on the pick list.'], WRONG_GODOWN: ['Container in the wrong godown', 'Move it back, or raise a proper transfer.'], EXPIRED_STOCK: ['Expired stock scanned', 'Do not ship it. Set it aside.'], SKIPPED_PACK: ['Packing step skipped', 'Scan it at the packing station first.'], UNEXPECTED_STATUS: ['Unexpected scan', 'This container was not in a state to be scanned here.'], MISSED_READ: ['Container not scanned', 'Find it and scan it, or mark it lost.'], PO_SHORT: ['Delivery short', 'Fewer containers arrived than were ordered. Contact the supplier.'], PO_EXTRA: ['Extra containers arrived', 'Containers came without an order or tag. Check the invoice.'], TRANSFER_MISSING: ['Transfer not received', 'Check the destination godown and the vehicle.'], OVERDUE_CONTAINER: ['Container overdue', 'Ask the customer to return it, or mark it lost.'], SHORT_STOCK: ['Order short of stock', 'Not enough stock for the whole order. Reorder, or ship what is there.'], EXPIRED: ['Stock expired', 'Set it aside. Do not ship.'], EXPIRY_NEAR: ['Stock expiring soon', 'Sell or move these first.'], REORDER: ['Reorder needed', 'Stock is below the reorder level.'] };
V.exceptions = async () => {
  const st = M.exst || 'open', ex = await api('GET', '/api/exceptions?status=' + st);
  return `<h2>Exceptions</h2><p class="muted">Anything the automation could not settle on its own. Most are missed reads, wrong containers and unknown tags.</p><p><button class="btn ${st === 'open' ? '' : 'g'} sm" data-act="exst" data-a="open">Open</button><button class="btn ${st === 'resolved' ? '' : 'g'} sm" data-act="exst" data-a="resolved">Resolved</button> ${can('manager') ? '<button class="btn g sm" data-act="sweep">Check for missed reads now</button>' : ''}</p>
  <div class="card">${table([['Time', r => dt(r.ts)], ['What happened', r => { const e = EXC[r.type] || [r.type.replace(/_/g, ' '), '']; return `<b>${esc(e[0])}</b><br>${esc(r.detail)}${e[1] && r.status === 'open' ? `<small>What to do: ${esc(e[1])}</small>` : ''}`; }], ['Priority', r => bd(r.severity)], ['Tag', r => r.container_code ? `<code>${esc(r.container_code)}</code>` : ''], ['', r => r.status === 'open' && can('manager') ? `<button class="btn sm" data-act="resolve" data-a="${r.id}" data-kind="${esc(r.type)}" data-can-read="${r.container_id && r.reader ? 1 : 0}">Resolve</button>` : esc(r.resolved_note || '')]], ex, null, st === 'open' ? 'No open exceptions. The automation is coping.' : 'Nothing resolved yet.')}</div>`;
};

V.audits = async () => {
  const [as, gd] = await Promise.all([api('GET', '/api/audits'), api('GET', '/api/godowns')]);
  return `<h2>Stock audits</h2>${can('manager') ? `<form class="card" data-form="audit"><div class="row"><div><label>Godown</label><select name="godown_id">${opts(gd)}</select></div><div><label>Rack location (leave empty for the whole godown)</label><input name="location_code"></div><button class="btn">Start audit</button></div></form>` : ''}<div class="card">${table([['Audit', r => `<b>${esc(r.number)}</b>`], ['Godown', r => esc(r.godown)], ['Scope', r => esc(r.location || 'Whole godown')], ['Started', r => dt(r.started_at)], ['Status', r => bd(r.status)], ['Accuracy', r => r.accuracy != null ? r.accuracy + '%' : '']], as, r => `class="link" data-act="open" data-v="audit" data-a="${r.id}"`)}</div>`;
};
V.audit = async id => {
  const a = await api('GET', '/api/audits/' + id);
  return `<p><button class="btn g sm" data-act="go" data-v="audits">Back</button></p><h2>${esc(a.number)} ${bd(a.status)}</h2><p class="muted">${esc(a.godown)}${a.location ? ', rack ' + esc(a.location) : ''}. Walk the godown with a handheld in audit mode, or paste scanned tags below. Anything not scanned is reported missing.</p>
  <div class="tiles"><div class="tile"><b>${a.status === 'open' ? a.expected_now : a.expected}</b><span>Expected</span></div><div class="tile ok"><b>${a.scanned}</b><span>Scanned</span></div><div class="tile ${a.missing.length ? 'bad' : 'ok'}"><b>${a.status === 'open' ? a.missing.length : a.expected - a.found}</b><span>Missing</span></div>${a.accuracy != null ? `<div class="tile"><b>${a.accuracy}%</b><span>Accuracy</span></div>` : ''}</div>
  ${a.status === 'open' ? `<form class="card" data-form="auditscan" data-id="${a.id}"><label>Scanned tags (one per line or comma separated)</label><textarea name="codes" rows="5"></textarea><button class="btn">Add scans</button></form>
  ${a.missing.length ? `<div class="card"><h3>Not yet found</h3><div class="codes">${esc(a.missing.join('\n'))}</div></div>` : ''}
  ${can('manager') ? `<p><button class="btn g" data-act="auditclose" data-a="${a.id}" data-post="0">Close, report only</button><button class="btn d" data-act="auditclose" data-a="${a.id}" data-post="1">Close and post adjustments</button></p>` : ''}` : ''}`;
};

V.reports = async () => {
  const R = [['stock', 'Stock by item and godown'], ['expiry', 'Expiry in the next 90 days'], ['containers', 'All containers'], ['out_with_customers', 'Containers out with customers'], ['movements', 'Movement history'], ['exceptions', 'Exceptions'], ['scans', 'Scan log'], ['orders', 'Orders'], ['by_customer', 'Containers outstanding by customer'], ['arrivals', 'Supplier arrivals'], ['tag_replacements', 'Tag replacements'], ['read_quality', 'Read quality by reader'], ['reorder', 'Reorder levels']];
  return `<h2>Reports</h2><div class="card">${table([['Report', r => esc(r[1])], ['', r => `<button class="btn g sm" data-act="csv" data-path="/api/reports/${r[0]}?format=csv" data-name="${r[0]}.csv">Download CSV</button>`]], R)}</div>`;
};


V.analytics = async () => {
  const a = await api('GET', '/api/analytics');
  const days = {}; for (const m of a.movements_per_day) days[m.day] = (days[m.day] || 0) + m.n;
  const dl = Object.entries(days).slice(-14), mx = Math.max(1, ...dl.map(x => x[1]));
  return `<h2>Analytics</h2><p class="muted">Last 30 days unless stated.</p>
  <div class="card"><h3>Container movements per day (last 14 days with activity)</h3>${dl.length ? dl.map(([d, n]) => `<div class="rowbar"><span>${esc(d)}</span>${bar(n, mx)}<b>${n}</b></div>`).join('') : '<p class="muted">No movements yet.</p>'}</div>
  <div class="card"><h3>Read quality by reader</h3>${table([['Reader', r => esc(r.reader)], ['Zone', r => esc(r.zone)], ['Good reads', r => r.good], ['Problems', r => r.problems], ['Repeat reads filtered', r => r.repeats], ['Good %', r => r.good_pct ?? '-']], a.read_quality)}</div>
  <div class="card"><h3>Exceptions by type</h3>${table([['Type', r => esc(r.type)], ['Raised', r => r.n], ['Still open', r => r.still_open]], a.exceptions_by_type)}</div>
  <div class="card"><h3>Stock age by expiry</h3>${table([['Expires in', r => esc(r.bucket)], ['Containers', r => r.containers], ['Quantity (kg)', r => r.quantity]], a.stock_age)}</div>
  <div class="card"><h3>Returnable containers</h3><p>Average days a container stays out before it comes back: <b>${a.avg_days_out ?? 'no returns yet'}</b></p></div>
  <div class="card"><h3>Top suppliers by containers received</h3>${table([['Supplier', r => esc(r.supplier)], ['Containers', r => r.containers_received]], a.top_suppliers)}<h3>Top customers by containers dispatched</h3>${table([['Customer', r => esc(r.customer)], ['Containers', r => r.containers_dispatched]], a.top_customers)}</div>`;
};

V.pilot = async () => {
  const t = await api('GET', '/api/rfid-tests');
  return `<h2>RFID pilot test</h2><div class="note">Before buying hardware for all four godowns, test the actual tag on real containers. Read each container position many times and record how many reads worked. A result counts only after at least 100 reads. Target read rate: <b>${t.target_pct}%</b>.</div>
  ${can('operator') ? `<form class="card" data-form="pilot"><div class="row"><div><label>Container</label><select name="container_type"><option>steel</option><option>glass</option><option>other</option></select></div><div><label>State</label><select name="fill_state"><option value="filled">filled</option><option value="empty">empty</option><option value="liquid">liquid contents</option></select></div><div><label>Tag model</label><input name="tag_model" required placeholder="e.g. Anti-metal strap tag"></div><div><label>Tag position</label><input name="tag_position" placeholder="e.g. side wall, lid"></div></div><div class="row"><div><label>Read attempts</label><input name="attempts" type="number" min="1" required></div><div><label>Successful reads</label><input name="successes" type="number" min="0" required></div><div><label>Note (reader, distance, power)</label><input name="note"></div></div><button class="btn">Record test</button></form>` : ''}
  <div class="card"><h3>Results by container, state, tag and position</h3>${table([['Container', r => esc(r.container_type)], ['State', r => esc(r.fill_state)], ['Tag', r => esc(r.tag_model)], ['Position', r => esc(r.tag_position)], ['Reads tried', r => r.attempts], ['Read rate', r => r.read_rate_pct != null ? r.read_rate_pct + '%' : '-'], ['Verdict', r => r.passes ? bt('ok', 'meets target') : r.enough_data ? bt('high', 'below target') : bt('medium', 'needs 100+ reads')]], t.summary)}</div>
  <div class="card"><h3>Test log</h3>${table([['When', r => dt(r.ts)], ['Tester', r => esc(r.tester)], ['Container', r => esc(r.container_type + ' ' + r.fill_state)], ['Tag', r => esc(r.tag_model)], ['Position', r => esc(r.tag_position || '')], ['Reads', r => `${r.successes} of ${r.attempts}`], ['Note', r => esc(r.note || '')]], t.tests)}</div>`;
};

/* ---------- 10-paise profit model ---------- */
const inr = (n, d = 2) => (n < 0 ? '-' : '') + '₹' + Math.abs(Number(n)).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const expCycles = (N, L) => L > 0 ? (1 - Math.pow(1 - L, N)) / L : N;
const tagCost = (P, H, N, L) => (L > 0 ? P + H : P) / expCycles(N, L);
V.profit = async () => {
  const f = (id, label, val, step = 'any', hint = '') => `<div><label for="${id}">${label}</label><input id="${id}" type="number" min="0" step="${step}" value="${val}">${hint ? `<small class="muted">${hint}</small>` : ''}</div>`;
  return `<h2>10-paise profit model</h2>
  <div class="note">Staff salary and labour savings are left out on purpose. RFID creates no profit by itself: the 10 paise has to come from margin on the package, or from a real saving or charge listed below. Enter only numbers you have confirmed with Sri Company. Empty boxes count as zero.</div>
  <div class="card" id="pfin"><h3>Tag and reuse</h3><div class="row">${f('p_price', 'Tag price (₹)', 10)}${f('p_handle', 'Handling per replacement (₹)', 3)}${f('p_reuse', 'Trips one tag survives if never lost', 100, '1', 'Not the same as scan count')}${f('p_loss', 'Lost, damaged or not returned per trip (%)', 2, '0.1')}${f('p_target', 'Target net profit per package (₹)', 0.1, '0.01')}</div>
  <h3>Volume and margin</h3><div class="row">${f('p_vol', 'Package trips per month', 250000, '1', 'Confirm: stock, monthly movement or yearly sales?')}${f('p_move', 'Scans per trip', 6, '1')}${f('p_sales', 'Packages sold per trip', 1, '1')}${f('p_margin', 'Margin per package before RFID (₹)', '', 'any', 'Client data needed')}</div>
  <h3>Value the RFID system creates per month (₹, from Sri Company's records)</h3><div class="row">${f('b_loss', 'Containers not lost any more', '')}${f('b_err', 'Wrong dispatches and credit notes avoided', '')}${f('b_exp', 'Expiry write-offs avoided', '')}${f('b_shr', 'Stock shrinkage and audit differences avoided', '')}${f('b_fee', 'Traceability or container fee charged to customers', '')}</div></div>
  <div id="pf"></div><div id="pflive"></div>`;
};
const AFTER = {};
AFTER.profit = async () => {
  calcProfit();
  try {
    const t = await api('GET', '/api/tag-economics'), el = $('#pflive');
    if (el) el.innerHTML = `<div class="card"><h3>What this system has actually recorded so far</h3><div class="tiles"><div class="tile"><b>${t.trips_dispatched}</b><span>Trips dispatched</span></div><div class="tile"><b>${t.recovery_rate_pct ?? '-'}${t.recovery_rate_pct != null ? '%' : ''}</b><span>Recovered</span></div><div class="tile"><b>${t.observed_loss_per_trip_pct ?? '-'}${t.observed_loss_per_trip_pct != null ? '%' : ''}</b><span>Lost per trip</span></div><div class="tile"><b>${t.tag_cost_per_trip_inr != null ? inr(t.tag_cost_per_trip_inr) : '-'}</b><span>Tag cost per trip</span></div></div><p class="muted">Type the observed loss % into the box above to see what it does to the 10 paise. ${esc(t.note)}</p></div>`;
  } catch (e) {}
};
function calcProfit() {
  const el = $('#pf'); if (!el || !$('#p_price')) return;
  const g = id => { const v = parseFloat($('#' + id).value); return Number.isFinite(v) && v >= 0 ? v : 0; };
  const P = g('p_price'), H = g('p_handle'), N = Math.max(1, g('p_reuse')), L = g('p_loss') / 100, T = g('p_target'), vol = g('p_vol'), mv = Math.max(1, g('p_move')), sales = Math.max(1, g('p_sales')), mg = g('p_margin');
  const ben = g('b_loss') + g('b_err') + g('b_exp') + g('b_shr') + g('b_fee'), benCycle = vol ? ben / vol : 0;
  const tc = tagCost(P, H, N, L), need = tc + T, value = mg + benCycle, net = value - tc;
  const ok = net >= T - 1e-9;
  const volumes = [10000, 50000, 100000, 250000, 500000, 1000000];
  const yearly = !!$('#p_basis') && $('#p_basis').value === 'year';
  const rowFor = (v, n) => { const mo = yearly ? v * n / 12 : v * n, yr = mo * 12; return [mo, yr, yr * 5]; };
  const reuses = [10, 50, 100, 200, 500, 1000], losses = [0, 1, 2, 5, 10];
  el.innerHTML = `<div class="card"><h3>Result at your numbers</h3><div class="tiles">
  <div class="tile"><b>${inr(tc)}</b><span>Tag cost per trip</span></div>
  <div class="tile"><b>${inr(need)}</b><span>Margin needed before RFID to net ${inr(T)}</span></div>
  <div class="tile"><b>${inr(value)}</b><span>Value per trip before RFID</span></div>
  <div class="tile ${ok ? 'ok' : 'bad'}"><b>${inr(net)}</b><span>Net profit per trip after tag cost</span></div></div>
  <p>${ok ? `<b>The target is met</b> with these numbers.` : `<b>The target is not met.</b> Tags cost ${inr(tc)} per trip, so ${inr(need)} of margin or value is needed per trip. ${mg || ben ? `You have entered ${inr(value)}.` : 'No margin or monthly value has been entered yet. Ask Sri Company for these figures.'}`}</p>
  ${vol ? `<p class="muted">At ${vol.toLocaleString('en-IN')} trips a month, reaching the target needs ${inr(need * vol, 0)} of margin or value per month before tag cost.</p>` : ''}</div>
  <div class="card"><h3>Three different kinds of profit per package</h3>${table([['Basis', r => r[0]], ['Meaning', r => r[1]], ['Net profit', r => r[2]]], [
    ['Per scan (movement)', `One read at a gate or rack. One trip causes about ${mv} of these.`, inr(net / mv, 4)],
    ['Per unique package sold', `One sale of one package. Assumes ${sales} package(s) sold per trip.`, inr(net / sales)],
    ['Per reusable container trip', 'One full out-and-back cycle of a container. The tag cost is charged here.', inr(net)]])}</div>
  <div class="card"><h3>Tag cost per trip by reuse and loss</h3><p class="muted">Green cells are at or under your ${inr(T)} target. A tag that is never recovered costs ${inr(P)} for that single trip.</p><div class="tw"><table><tr><th>Max trips per tag</th>${losses.map(l => `<th>${l}% lost per trip</th>`).join('')}</tr>${reuses.map(n => `<tr><td>${n}</td>${losses.map(l => { const c = tagCost(P, H, n, l / 100); return `<td class="${c <= T + 1e-9 ? 's-ok' : 's-high'}">${inr(c)}</td>`; }).join('')}</tr>`).join('')}</table></div>
  <p class="muted">Once tags go missing, durability hardly matters: recovery rate decides the cost. Margin needed before RFID is the figure in the table plus ${inr(T)}.</p></div>
  <div class="card"><h3>Profit over time at ${inr(T)} and at your numbers</h3><div class="row"><div><label for="p_basis">Volumes below are per</label><select id="p_basis"><option value="month" ${yearly ? '' : 'selected'}>month</option><option value="year" ${yearly ? 'selected' : ''}>year</option></select></div></div>${table([['Package trips', r => r[0].toLocaleString('en-IN')], ['Month at target', r => inr(r[1][0], 0)], ['Year at target', r => inr(r[1][1], 0)], ['5 years at target', r => inr(r[1][2], 0)], ['Month at your numbers', r => inr(r[2][0], 0)], ['Year at your numbers', r => inr(r[2][1], 0)], ['5 years at your numbers', r => inr(r[2][2], 0)]], volumes.map(v => [v, rowFor(v, T), rowFor(v, net)]))}</div>`;
}


V.simulator = async () => {
  const rd = (await api('GET', '/api/readers')).filter(r => r.active);
  M.readers = rd;
  return `<h2>Scan simulator</h2><div class="note">Sends scans exactly as a real reader would, so you can test the full automation without hardware. Real readers use the same /api/scan call with their own key.</div>
  <form class="card" data-form="sim"><div class="row"><div><label>Reader</label><select name="reader">${opts(rd, 'code', r => `${r.code} (${r.zone.replace('_', ' ').toLowerCase()})`)}</select></div><div><label>Handheld mode</label><select name="mode"><option value="receive">receive</option><option value="putaway">putaway</option><option value="pack">pack</option><option value="dispatch">dispatch</option><option value="return">return</option></select></div><div><label>Rack location (putaway)</label><input name="location" placeholder="e.g. G1-A1"></div></div>
  <div class="row"><div><label>Fill with tags that are</label><select name="src"><option value="pending">waiting for receipt</option><option value="allocated">allocated to an order</option><option value="packed">packed</option><option value="in_stock">in stock</option><option value="dispatched">out with customers</option><option value="in_transit">on the way between godowns</option><option value="empty">returned and empty</option></select></div><div><button type="button" class="btn g" data-act="simfill">Load tags</button></div><div><label>Misses %</label><input name="miss" type="number" min="0" max="100" value="0"></div><div><label>Repeat reads %</label><input name="dup" type="number" min="0" max="100" value="0"></div></div>
  <label>Tags</label><textarea name="codes" rows="6" placeholder="Paste or load tag codes"></textarea><button class="btn">Send scan</button></form><div id="simout"></div>`;
};

const adminPage = async n => {
  if (!can('admin')) return '<h2>Setup</h2><p>Only admins can change setup.</p>';
  const [gd, loc, it, su, cu, rd, us, se] = await Promise.all(['godowns', 'locations', 'items', 'suppliers', 'customers', 'readers', 'users', 'settings'].map(x => api('GET', '/api/' + x)));
  const form = (name, fields, label) => `<form class="row" data-form="${name}">${fields}<button class="btn sm">${label}</button></form>`;
  const rdf = M.rg ? rd.filter(r => r.godown === M.rg) : rd;
  const T = ['Warehouses and locations', 'Items', 'Suppliers and customers', 'Readers', 'Users', 'Rules'];
  const S = [
`<div class="card"><h3>Godowns and locations</h3>${gd.map(g => `<p><b>${esc(g.name)}</b>: ${loc.filter(l => l.godown_id === g.id).length} locations</p>`).join('')}${form('godown', '<div><label>New godown</label><input name="name" required></div>', 'Add godown')}${form('location', `<div><label>Godown</label><select name="godown_id">${opts(gd)}</select></div><div><label>Location code</label><input name="code" required></div><div><label>Capacity (0 = no limit)</label><input name="capacity" type="number" min="0" value="60"></div>`, 'Add location')}</div>`,
`<div class="card"><h3>Items</h3>${table([['SKU', r => esc(r.sku)], ['Name', r => esc(r.name)], ['Container', r => esc(r.container_type)], ['Kg per container', r => r.unit_qty], ['Shelf life (days)', r => r.shelf_days], ['Reorder level', r => r.reorder_level], ['Orders automatically from', r => esc((su.find(x => x.id === r.default_supplier_id) || {}).name || 'Not set')], ['', r => `<button class="btn g sm" data-act="itemedit" data-a="${r.id}">Edit</button>`]], it)}${form('item', '<div><label>SKU</label><input name="sku" required></div><div><label>Name</label><input name="name" required></div><div><label>Container</label><select name="container_type"><option>steel</option><option>glass</option><option>other</option></select></div><div><label>Shelf life (days)</label><input name="shelf_days" type="number" min="1" value="365"></div><div><label>Kg per container</label><input name="unit_qty" type="number" min="0" step="any" value="25"></div><div><label>Reorder level</label><input name="reorder_level" type="number" min="0" value="0"></div>', 'Add item')}</div>`,
`<div class="card"><h3>Suppliers and customers</h3><p>${su.map(s => esc(s.name)).join(', ') || 'None'}</p>${form('supplier', '<div><label>New supplier</label><input name="name" required></div>', 'Add supplier')}<p>${cu.map(s => esc(s.name)).join(', ') || 'None'}</p>${form('customer', '<div><label>New customer</label><input name="name" required></div><div><label>Phone</label><input name="phone"></div><div><label>Address</label><input name="address"></div>', 'Add customer')}</div>`,
`<div class="card"><h3>Readers</h3><p>${[['', 'All'], ...gd.map(g => [g.name, g.name])].map(([v, l]) => `<button class="btn sm ${(M.rg || '') === v ? '' : 'g'}" data-act="rgf" data-a="${esc(v)}">${esc(l)}</button>`).join('')}</p>${table([['Reader', r => `<b>${esc(r.code)}</b>`], ['Godown', r => esc(r.godown)], ['Zone', r => esc(r.zone)], ['Device', r => esc(r.kind.replace('rfid_', ''))], ['', r => `${r.kind === 'manual' ? '' : `<button class="btn g sm" data-act="rotate" data-a="${r.id}">New key</button> `}<button class="btn g sm" data-act="rtoggle" data-a="${r.id}" data-on="${r.active ? 0 : 1}">${r.active ? 'Switch off' : 'Switch on'}</button>`]], rdf)}${form('reader', `<div><label>Code</label><input name="code" required></div><div><label>Godown</label><select name="godown_id">${opts(gd)}</select></div><div><label>Zone</label><select name="zone"><option>DOCK_IN</option><option>DOCK_OUT</option><option>PACK</option><option>RETURN</option><option>RACK</option><option>ENCODE</option><option>MOBILE</option></select></div><div><label>RFID device</label><select name="kind"><option value="rfid_gate">Gate / portal</option><option value="rfid_fixed">Fixed reader</option><option value="rfid_handheld">Handheld</option><option value="rfid_encoder">Encoder / printer</option></select></div><div><label>Fixed rack location (RACK only)</label><input name="location_code"></div>`, 'Add reader')}</div>`,
`<div class="card"><h3>Users</h3>${table([['User', r => esc(r.username)], ['Role', r => esc(r.role)], ['Active', r => r.active ? 'yes' : 'no'], ['Picker', r => r.picker ? `<b>Yes</b> <button class="btn g sm" data-act="upick" data-a="${r.id}" data-on="0">Remove</button>` : `No <button class="btn g sm" data-act="upick" data-a="${r.id}" data-on="1">Make picker</button>`], ['', r => r.id === me.id ? '' : `<button class="btn g sm" data-act="utoggle" data-a="${r.id}" data-on="${r.active ? 0 : 1}">${r.active ? 'Deactivate' : 'Activate'}</button> <button class="btn g sm" data-act="upw" data-a="${r.id}">Reset password</button>`]], us)}${form('user', '<div><label>Username</label><input name="username" required></div><div><label>Password (10+ characters)</label><input name="password" type="password" minlength="10" required></div><div><label>Role</label><select name="role"><option>viewer</option><option selected>operator</option><option>manager</option><option>admin</option></select></div><div><label><input type="checkbox" name="picker" value="1"> Works as a picker (can be given pick tasks)</label></div>', 'Add user')}</div>`,
`<form class="card" data-form="settings"><h3>Scanning and stock</h3><div class="row">${[['dedupe_seconds', 'Ignore repeat reads within (seconds)'], ['missed_read_minutes', 'Flag unread containers after (minutes)'], ['transfer_missing_hours', 'Flag transfers not received after (hours)'], ['return_overdue_days', 'Flag containers not returned after (days)'], ['min_shelf_days', 'Do not allocate stock expiring within (days)'], ['tag_cost', 'Tag cost (₹)'], ['tag_handling_cost', 'Replacement handling (₹)'], ['read_rate_target', 'Pilot read-rate target (%)']].map(([k, l]) => `<div><label>${l}</label><input name="${k}" type="number" min="0" step="any" value="${esc(se[k])}"></div>`).join('')}</div><div class="row">${[['auto_allocate', 'Allocate orders automatically'], ['auto_dispatch', 'Dispatch automatically when all containers verified'], ['auto_putaway', 'Suggest putaway locations automatically'], ['require_pack', 'Require packing scan before dispatch']].map(([k, l]) => `<div><label>${l}</label><select name="${k}"><option value="1" ${se[k] ? 'selected' : ''}>Yes</option><option value="0" ${se[k] ? '' : 'selected'}>No</option></select></div>`).join('')}</div><h3>Automation</h3><div class="row">${[['auto_issue_tags', 'Issue tags when a purchase order is created'], ['auto_verify_arrival', 'Close deliveries automatically'], ['auto_expiry_alert', 'Raise expiry alerts'], ['auto_reorder', 'Reorder low stock'], ['auto_backup', 'Back up every day']].map(([k, l]) => `<div><label>${l}</label><select name="${k}"><option value="1" ${se[k] ? 'selected' : ''}>Yes</option><option value="0" ${se[k] ? '' : 'selected'}>No</option></select></div>`).join('')}</div><div class="row">${[['arrival_close_minutes', 'Close a delivery as short after (minutes, 0 = never)'], ['expiry_alert_days', 'Expiry alert when within (days)'], ['reorder_cover', 'Order up to this many times the reorder level'], ['cycle_count_days', 'Start a rack count every (days, 0 = off)'], ['backup_keep', 'Daily backups to keep']].map(([k, l]) => `<div><label>${l}</label><input name="${k}" type="number" min="0" step="any" value="${esc(se[k])}"></div>`).join('')}</div><div class="row"><div><label>Alert webhook address (Slack, Teams or similar; empty = off)</label><input name="alert_webhook_url" type="text" value="${esc(se.alert_webhook_url || '')}" placeholder="https://"></div></div><button class="btn">Save rules</button></form>`
  ];
  let pre = '';
  if (n === 0) pre = '<p><button class="btn g" data-act="labrack">Print rack labels</button></p>';
  if (n === 5) { const m = (await api('GET', '/api/mode')).mode; pre = `<div class="card"><h3>Working mode</h3><p class="muted">Both modes use the same screens and records. Switch whenever you like, for example when RFID readers are installed.</p><div class="modes"><button class="mode ${m === 'manual' ? 'on' : ''}" data-act="setmode" data-m="manual"><b>Manual</b><span>People scan with a scanner, phone camera or keyboard, and confirm each step: finishing a delivery, packing, dispatch.</span></button><button class="mode ${m === 'automatic' ? 'on' : ''}" data-act="setmode" data-m="automatic"><b>Automatic (RFID)</b><span>RFID readers send the scans, and the system closes deliveries and dispatches orders by itself.</span></button></div>${m === 'custom' ? '<p class="muted">Your settings below differ from both modes, so this is a custom mix.</p>' : ''}</div>`; }
  return `<h2>${T[n]}</h2><div id="keybox"></div>` + pre + S[n];
};
V.set_wh = () => adminPage(0); V.set_items = () => adminPage(1); V.set_parties = () => adminPage(2); V.set_readers = () => adminPage(3); V.set_users = () => adminPage(4); V.set_rules = () => adminPage(5);

V.automation = async () => {
  const a = await api('GET', '/api/automation');
  const every = m => m >= 60 ? m / 60 + ' h' : m + ' min';
  return `<h2>Automation</h2><p class="lead">These jobs run by themselves, so people only deal with exceptions. Change how they behave in Setup, Rules.</p>
  <div class="card">${table([['Job', r => esc(r.label)], ['Status', r => r.enabled ? bt('ok', 'On') : bt('neutral', 'Off')], ['Runs every', r => every(r.every_minutes)], ['Last run', r => r.last_run ? dt(r.last_run) : 'Not yet'], ['Last result', r => esc(r.last_result ? r.last_result.detail : 'Nothing to report')], ['', r => can('manager') ? `<button class="btn g sm" data-act="runjob" data-a="${r.job}">Run now</button>` : '']], a.jobs)}</div>
  <div class="card"><h3>What the automation did</h3>${table([['Time', r => dt(r.ts)], ['Job', r => esc(r.job)], ['What happened', r => esc(r.detail)]], a.log, null, 'Nothing yet.')}</div>`;
};

const IMPORTS = [['suppliers', 'Suppliers'], ['customers', 'Customers'], ['items', 'Items'], ['locations', 'Godowns and rack locations'], ['readers', 'RFID readers'], ['stock', 'Opening stock']];
const IMP_EX = { suppliers: ['Kerala Spice Traders'], customers: ['Hotel Sai Residency', '9876543210', 'Madhapur Hyderabad', 'Ravi', 'Hotel Sai Residency Madhapur', '16:00', '36ABCDE1234F1Z5', '500081', '15', '100000'], items: ['ALM', 'Almonds', 'kg', 'FOOD/DRY FRUITS', '08021200', '5', '780', 'steel', '25', '365', '30', 'Kerala Spice Traders', '60'], locations: ['Godown 1', 'G1-A1', '60'], readers: ['G1-IN', 'Godown 1', 'DOCK_IN', 'rfid_gate', ''], stock: ['ALM', 'Godown 1', 'G1-A1', '12', 'B-OLD-01', '2027-03-31', '25'] };
const IMP_HELP = { suppliers: 'One supplier per row.', customers: 'One customer per row. Only the name is needed. Your own Excel sheet works as it is: Name, Number, Contact Person, Google Location and Del Time are recognised. Add gstin for e-invoicing.', items: 'Only the name is needed. Your own Excel sheet works as it is: NAME, UOM and CATEGORY are recognised, and item codes are generated. Add hsn, gst_rate and sale_price when you have them. Items already in the system are skipped.', locations: 'Godowns are created from the godown column. capacity 0 means no limit.', readers: 'zone is DOCK_IN, DOCK_OUT, PACK, RETURN, RACK, ENCODE or MOBILE. kind is rfid_gate, rfid_fixed, rfid_handheld or rfid_encoder. Keys are shown once after import.', stock: 'One row per batch in one rack. containers is how many. Tags are generated, and you get a list to encode onto the containers.' };
function parseCsv(text) {
  text = text.replace(/^﻿/, ''); const first = text.split(/\r?\n/)[0] || '', delim = [',', ';', '\t'].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === delim) { row.push(cur); cur = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(x => x.trim())) rows.push(row); row = []; } else cur += ch;
  }
  row.push(cur); if (row.some(x => x.trim())) rows.push(row);
  if (rows.length < 2) return [];
  const head = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}
const csvOut = rows => { if (!rows.length) return ''; const cols = Object.keys(rows[0]), cell = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }; return [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\n'); };
function saveText(text, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
V.set_import = async () => {
  const im = M.imp = M.imp || { kind: 'suppliers' }, cols = (await api('GET', `/api/import/${im.kind}/columns`)).columns;
  const res = im.check, done = im.done;
  return `<h2>Import data</h2><p class="lead">Load your real data from spreadsheets saved as CSV. Everything is checked first, and nothing is saved if any row has a problem. Import in this order: suppliers, customers, items, locations, readers, opening stock.</p>
  <div class="card"><h3>1. What are you importing?</h3><select id="impkind">${IMPORTS.map(([k, l], i) => `<option value="${k}" ${k === im.kind ? 'selected' : ''}>${i + 1}. ${l}</option>`).join('')}</select>
  <p class="sub">Columns, in any order: ${cols.map(c => `<code>${c}</code>`).join(' ')}</p><p class="muted">${esc(IMP_HELP[im.kind])}</p><button class="btn g" data-act="imptemplate">Download a template</button></div>
  <div class="card"><h3>2. Choose your file</h3><input type="file" accept=".xlsx,.xls,.csv,text/csv,.txt" data-file="imp">${im.rows ? `<p class="sub">${im.rows.length} row(s) read from ${esc(im.name)}.</p>${table(Object.keys(im.rows[0] || {}).map(k => [k, r => esc(r[k])]), im.rows.slice(0, 5))}` : ''}</div>
  ${im.rows ? `<div class="card"><h3>3. Check, then import</h3><button class="btn g" data-act="impcheck">Check the file</button><button class="btn" data-act="impgo" ${res && res.ok ? '' : 'disabled'}>Import ${im.rows.length} row(s)</button>
  ${res ? (res.ok ? `<div class="note sub">The file is fine: ${res.created} new, ${res.skipped} already there and skipped.</div>` : `<div class="note sub"><b>${res.errors.length} problem(s). Nothing was saved.</b> Fix them in your file and choose it again.</div>${table([['Row in file', r => r.row], ['Problem', r => esc(r.message)]], res.errors.slice(0, 50))}`) : ''}</div>` : ''}
  ${done ? `<div class="card"><h3>Imported</h3><p>${done.created} created, ${done.skipped} skipped.</p>${done.created_items.length && done.kind === 'readers' ? '<div class="note">Reader keys are shown only once. Download them now.</div><button class="btn" data-act="impdl">Download reader keys</button>' : ''}${done.created_items.length && done.kind === 'stock' ? '<div class="note">Print a label for each container and stick it on. The label is what people scan.</div><button class="btn" data-act="labimp">Print labels</button><button class="btn g" data-act="impdl">Download tag list</button>' : ''}</div>` : ''}`;
};

/* ---------- Work screens: scan with a scanner, a phone camera or the keyboard ---------- */
function feedback(kind) {
  try { navigator.vibrate && navigator.vibrate(kind === 'ok' ? 40 : [120, 60, 120]); } catch (e) {}
  try { const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(); o.frequency.value = kind === 'ok' ? 880 : 220; o.connect(a.destination); o.start(); setTimeout(() => { o.stop(); a.close(); }, kind === 'ok' ? 90 : 260); } catch (e) {}
}
const WORK = {
  w_receive: { mode: 'receive', title: 'Receive a delivery', help: 'Scan every container as it comes off the vehicle. Each one is checked against its purchase order.' },
  w_putaway: { mode: 'putaway', title: 'Put away to racks', help: 'Scan the rack label first, then each container going onto that rack.' },
  w_pick: { mode: 'pack', title: 'Pick and pack an order', help: 'Choose the order, collect the containers on its pick list, and scan each one at the packing table.' },
  w_dispatch: { mode: 'dispatch', title: 'Load and dispatch', help: 'Choose the order and scan each container as it is loaded. Wrong or expired containers are rejected.' },
  w_return: { mode: 'return', title: 'Returned containers', help: 'Scan empty containers as customers bring them back.' }
};
const RES_TEXT = { ok: 'OK', duplicate: 'Already scanned', ignored: 'No change', rejected: 'Wrong container', unknown: 'Not in the system' };
async function workCtx(kind, g, gname) {
  if (kind === 'w_receive') {
    const arr = (await api('GET', '/api/arrivals')).filter(a => ['arrived', 'receiving'].includes(a.status) && a.godown === gname);
    if (!arr.length) return '<div class="empty">No delivery is waiting at this godown. Record the vehicle arrival first under Inbound, Arrivals.</div>';
    const det = await Promise.all(arr.map(a => api('GET', '/api/arrivals/' + a.id)));
    return det.map(a => { const o = a.lines.reduce((x, l) => x + l.ordered, 0), r = a.lines.reduce((x, l) => x + l.received, 0); return `<div class="card"><h3>${esc(a.number)} <span class="chip">${esc(a.po_number)}</span></h3><p>${esc(a.supplier)}. <b>${r} of ${o}</b> containers received.</p>${table([['Item', x => esc(x.item)], ['Ordered', x => x.ordered], ['Received', x => x.received]], a.lines)}${can('operator') ? `<button class="btn" data-act="wverify" data-a="${a.id}">Finish checking this delivery</button>` : ''}</div>`; }).join('');
  }
  if (kind === 'w_putaway') {
    const cs = (await api('GET', `/api/containers?status=in_stock&godown_id=${g}&limit=200`)).filter(c => !c.loc_confirmed);
    return `<div class="card"><h3>Waiting to be put away: ${cs.length}</h3>${table([['Tag', c => `<code>${esc(c.code)}</code>`], ['Item', c => esc(c.item)], ['Suggested rack', c => esc(c.location || 'None yet')]], cs.slice(0, 40), null, 'Everything received has been put away.')}</div>`;
  }
  if (kind === 'w_pick' || kind === 'w_dispatch') {
    const ords = (await api('GET', '/api/orders')).filter(o => (!o.godown || o.godown === gname) && ['allocated', 'picking', 'packed', 'loading'].includes(o.status));
    const sel = `<div class="card"><label for="word">Order</label><select id="word"><option value="">Choose an order</option>${ords.map(o => `<option value="${o.id}" ${+M.w.order === o.id ? 'selected' : ''}>${esc(o.number)}, ${esc(o.customer)} (${esc(o.status)})</option>`).join('')}</select></div>`;
    if (!M.w.order) return sel + '<div class="empty">Choose an order to see its pick list.</div>';
    const o = await api('GET', '/api/orders/' + M.w.order), done = x => kind === 'w_pick' ? ['packed', 'verified', 'dispatched'].includes(x.status) : ['verified', 'dispatched'].includes(x.status);
    const n = o.picks.filter(done).length, all = o.picks.length, ready = all > 0 && o.picks.every(x => x.status === 'verified') && o.status !== 'dispatched';
    return sel + `<div class="card"><h3>${esc(o.number)}: ${n} of ${all} ${kind === 'w_pick' ? 'packed' : 'loaded'}</h3>${table([['Rack', r => esc(r.location || '-')], ['Tag', r => `<code>${esc(r.code)}</code>`], ['Item', r => esc(r.item)], ['Expiry', r => esc(r.expiry)], ['State', r => bd(r.status)]], o.picks)}${kind === 'w_dispatch' ? (o.status === 'dispatched' ? '<div class="note sub">This order has been dispatched.</div>' : `<button class="btn sub" data-act="wdispatch" data-a="${o.id}" ${ready ? '' : 'disabled'}>Complete dispatch</button>${ready ? '' : '<small>Available when every container is loaded.</small>'}`) : ''}</div>` + (kind === 'w_dispatch' && window.gateCard ? await window.gateCard(o.id) : '');
  }
  const cs = await api('GET', '/api/containers?status=dispatched&limit=100');
  return `<div class="card"><h3>Out with customers: ${cs.length}</h3>${table([['Tag', c => `<code>${esc(c.code)}</code>`], ['Item', c => esc(c.item)], ['Customer', c => esc(c.customer || '')], ['Since', c => dt(c.updated_at)]], cs.slice(0, 40), null, 'No containers are out with customers.')}</div>`;
}
async function refreshWork() {
  const kind = view, g = M.w.godown, gname = M.w.gd.find(x => x.id === g).name;
  const el = $('#wctx'); if (!el) return;
  try { el.innerHTML = await workCtx(kind, g, gname); enhance(el); } catch (e) { el.innerHTML = `<div class="note">${esc(e.message)}</div>`; }
  const rk = $('#wrack'); if (rk) rk.textContent = M.w.rack || 'none yet';
  $('#wres').innerHTML = M.w.results.map(x => `<div class="res ${esc(x.cls)}"><b>${esc(x.code)}</b> ${esc(x.text)}<small>${esc(x.detail || '')}</small></div>`).join('') || '<p class="muted">Results appear here as you scan.</p>';
}
const workPage = async kind => {
  const [gd, rd] = await Promise.all([api('GET', '/api/godowns'), api('GET', '/api/readers')]);
  if (!gd.length) return `<h2>${WORK[kind].title}</h2><div class="note">Add your godowns first: Setup, Import data.</div>`;
  const w = M.w = Object.assign({ results: [], rack: '' }, M.w || {}); w.gd = gd; w.rd = rd;
  if (!gd.find(x => x.id === w.godown)) w.godown = gd[0].id;
  w.locs = new Set((await api('GET', '/api/locations')).filter(l => l.godown_id === w.godown).map(l => l.code));
  const W = WORK[kind], auto = M.mode === 'automatic';
  return `<h2>${W.title}</h2><p class="lead">${W.help}</p>
  ${auto ? '<div class="note">Automatic mode: RFID readers do this for you. Use this screen for exceptions, or if a reader is down.</div>' : ''}
  <div class="work"><div><div class="scanbox"><form data-form="wscan">${gd.length > 1 ? `<label for="wgodown">Godown</label><select id="wgodown">${gd.map(x => `<option value="${x.id}" ${x.id === w.godown ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}
  ${kind === 'w_putaway' ? '<p class="sub">Rack: <b id="wrack"></b> <button type="button" class="btn g sm" data-act="wrackclear">Change rack</button></p>' : ''}
  <label for="wcode">Scan or type a code</label><input id="wcode" name="code" autocomplete="off" autocapitalize="characters" autofocus><small>With a scanner, point it at the label and pull the trigger. It types the code and presses Enter.</small></form>
  ${CamScan.supported() ? '<button type="button" class="btn g" data-act="wcam">Use camera</button>' : ''}<div class="cam hidden" id="wcamwrap"><video id="wvideo" playsinline muted></video></div></div>
  <h3>Results</h3><div class="results" id="wres"></div></div><div id="wctx"><div class="empty">Loading...</div></div></div>`;
};
for (const k of Object.keys(WORK)) { V[k] = () => workPage(k); AFTER[k] = async () => { await refreshWork(); const c = $('#wcode'); if (c) c.focus(); }; }
async function workScan(codes) {
  const kind = view, W = WORK[kind], w = M.w; if (!W || !w) return;
  const rest = [];
  for (const raw of codes) { const c = raw.trim().toUpperCase(); if (kind === 'w_putaway' && w.locs.has(c)) { w.rack = c; toast('Rack ' + c); } else rest.push(c); }
  if (kind === 'w_putaway') { const r = $('#wrack'); if (r) r.textContent = w.rack || 'none yet'; }
  if (!rest.length) return;
  if (kind === 'w_putaway' && !w.rack) { feedback('bad'); w.results.unshift({ code: rest[0], cls: 'rejected', text: 'Scan the rack label first', detail: '' }); return refreshWork(); }
  const reader = w.rd.find(r => r.kind === 'manual' && r.godown_id === w.godown && r.active);
  if (!reader) return toast('No manual scanning point for this godown. Add the godown again in Setup.', true);
  const r = await api('POST', '/api/scan', { reader: reader.code, mode: W.mode, location: kind === 'w_putaway' ? w.rack : undefined, codes: rest });
  for (const x of r.results) w.results.unshift({ code: x.code, cls: x.result, text: RES_TEXT[x.result] || x.result, detail: x.detail });
  for (const d of r.dispatched || []) w.results.unshift({ code: 'Order', cls: 'ok', text: 'Dispatched automatically', detail: 'Note ' + d.note });
  w.results = w.results.slice(0, 30);
  feedback(r.alarm ? 'bad' : 'ok');
  await refreshWork();
}

/* ---------- Labels ---------- */
const labOpts = () => { const g = k => { try { return localStorage.getItem(k); } catch (e) { return null; } }; return { size: g('wms_lsize') || '100x50', kind: g('wms_lkind') || 'qr', layout: g('wms_llayout') || 'sheet' }; };
V.labels = async () => {
  const [pos, gd] = await Promise.all([api('GET', '/api/po'), api('GET', '/api/godowns')]), L = M.lab, o = labOpts();
  const pick = (id, list) => `<select id="${id}">${list}</select>`;
  return `<h2 class="noprint">Print labels</h2><p class="lead noprint">Every container and every rack needs a label that people can scan. Print them on a normal printer or a label printer, then stick them on.</p>
  <div class="card noprint"><h3>What do you want to print?</h3><div class="row"><div><label for="labpo">Container labels for a purchase order</label>${pick('labpo', opts(pos, 'id', p => `${p.number}, ${p.supplier}, ${p.tagged} tags`))}</div><button class="btn" data-act="labpo2">Show labels</button></div>
  <div class="row sub"><div><label for="labg">Rack labels</label>${pick('labg', opts(gd, 'id', 'name', 'All godowns'))}</div><button class="btn" data-act="labrack">Show labels</button></div>
  <p class="muted sub">Other places: Containers, Print labels for this list. Setup, Import data, after loading opening stock.</p></div>
  ${L ? `<div class="card"><h3 class="noprint">${esc(L.title)}: ${L.items.length} label(s)</h3><div class="labtools noprint"><div><label for="lsize">Label size</label><select id="lsize"><option value="100x50" ${o.size === '100x50' ? 'selected' : ''}>100 x 50 mm</option><option value="75x50" ${o.size === '75x50' ? 'selected' : ''}>75 x 50 mm</option><option value="50x25" ${o.size === '50x25' ? 'selected' : ''}>50 x 25 mm</option></select></div>
  <div><label for="lkind">Code</label><select id="lkind"><option value="qr" ${o.kind === 'qr' ? 'selected' : ''}>QR code (camera and 2D scanners)</option><option value="code128" ${o.kind === 'code128' ? 'selected' : ''}>Barcode (any laser scanner)</option><option value="both" ${o.kind === 'both' ? 'selected' : ''}>Both</option></select></div>
  <div><label for="llayout">Printing on</label><select id="llayout"><option value="sheet" ${o.layout === 'sheet' ? 'selected' : ''}>A4 sheets</option><option value="roll" ${o.layout === 'roll' ? 'selected' : ''}>Label roll, one per page</option></select></div><button class="btn" data-act="print">Print</button></div>
  ${L.items.length > 300 ? `<p class="muted noprint">Showing the first 300 on screen. Printing includes all ${L.items.length}.</p>` : ''}${Labels.sheet(L.items, o)}</div>` : ''}`;
};
const containerLabel = c => ({ code: c.code, title: c.item || c.name || '', l2: c.batch_no ? 'Batch ' + c.batch_no : '', l3: [c.expiry ? 'Exp ' + c.expiry : '', c.qty ? c.qty + ' kg' : ''].filter(Boolean).join('   ') });

/* ---------- actions ---------- */
const CH = [], IN = [];
const F = {
  wscan: async (fd, f) => { const raw = String(fd.get('code') || '').trim(); if (!raw) return; f.reset(); await workScan(raw.split(/[\s,;]+/).filter(Boolean)); const c = $('#wcode'); if (c) c.focus(); },
  po: async fd => { const r = await api('POST', '/api/po', { supplier_id: +fd.get('supplier_id'), godown_id: +fd.get('godown_id'), lines: readLines(fd) }); toast(r.number + ' created'); go('po', r.id); },
  order: async fd => { const r = await api('POST', '/api/orders', { customer_id: +fd.get('customer_id'), godown_id: fd.get('godown_id') ? +fd.get('godown_id') : undefined, delivery_date: fd.get('delivery_date') || undefined, lines: readLines(fd) }); toast(r.number + ' created'); go('order', r.id); },
  transfer: async fd => { const r = await api('POST', '/api/transfers', { from_godown: +fd.get('from_godown'), to_godown: +fd.get('to_godown'), lines: readLines(fd) }); toast(r.number + ' created with ' + r.count + ' containers'); go('transfer', r.id); },
  arrival: async fd => { const r = await api('POST', '/api/arrivals', { po_id: +fd.get('po_id'), vehicle_no: fd.get('vehicle_no'), driver: fd.get('driver'), invoice_no: fd.get('invoice_no') }); toast(r.number + ' recorded' + (r.warning ? '. Tags still need to be issued.' : '')); go('arrival', r.id); },
  arrverify: async (fd, f) => { const r = await api('POST', `/api/arrivals/${f.dataset.id}/verify`, { extra_untagged: +fd.get('extra'), note: fd.get('note') || undefined }); toast(r.matched ? 'Delivery matches the order' : `Checked: ${r.short} short, ${r.extra} extra. Exceptions raised.`, !r.matched); render(); },
  replacetag: async (fd, f) => { const r = await api('POST', `/api/containers/${encodeURIComponent(f.dataset.code)}/replace-tag`, { new_code: fd.get('new_code'), reason: fd.get('reason') }); toast('Tag replaced'); go('container', r.new_code, false); },
  pilot: async fd => { await api('POST', '/api/rfid-tests', { container_type: fd.get('container_type'), fill_state: fd.get('fill_state'), tag_model: fd.get('tag_model'), tag_position: fd.get('tag_position'), attempts: +fd.get('attempts'), successes: +fd.get('successes'), note: fd.get('note') }); toast('Test recorded'); render(); },
  gsearch: async (fd, f) => { const q = String(fd.get('q')).trim().toUpperCase(); if (!q) return; try { await api('GET', '/api/containers/' + encodeURIComponent(q)); f.reset(); go('container', q); } catch (e) { M.cq = { q }; f.reset(); go('containers'); toast('No exact match. Showing tags that contain it.'); } },
  csearch: async fd => { M.cq = Object.fromEntries([...fd.entries()].filter(([, v]) => v)); render(); },
  audit: async fd => { const r = await api('POST', '/api/audits', { godown_id: +fd.get('godown_id'), location_code: fd.get('location_code') || undefined }); go('audit', r.id); },
  auditscan: async (fd, f) => { const r = await api('POST', `/api/audits/${f.dataset.id}/scan`, { codes: String(fd.get('codes')).split(/[\s,;]+/).filter(Boolean) }); toast(`${r.found} found, ${r.unknown} unknown, ${r.missing} still missing`); render(); },
  godown: async fd => { await api('POST', '/api/godowns', { name: fd.get('name') }); render(); },
  location: async fd => { await api('POST', '/api/locations', { godown_id: +fd.get('godown_id'), code: fd.get('code'), capacity: +fd.get('capacity') }); toast('Location added'); render(); },
  item: async fd => { await api('POST', '/api/items', { sku: fd.get('sku'), name: fd.get('name'), container_type: fd.get('container_type'), shelf_days: +fd.get('shelf_days'), unit_qty: +fd.get('unit_qty'), reorder_level: +fd.get('reorder_level') }); render(); },
  supplier: async fd => { await api('POST', '/api/suppliers', { name: fd.get('name') }); render(); },
  customer: async fd => { await api('POST', '/api/customers', { name: fd.get('name'), phone: fd.get('phone'), address: fd.get('address') }); render(); },
  user: async fd => { await api('POST', '/api/users', Object.fromEntries(fd)); toast('User added'); render(); },
  reader: async fd => { const r = await api('POST', '/api/readers', { ...Object.fromEntries(fd), godown_id: +fd.get('godown_id'), location_code: fd.get('location_code') || undefined }); await render(); showKey(fd.get('code'), r.api_key); },
  settings: async fd => { await api('PUT', '/api/settings', Object.fromEntries(fd)); toast('Rules saved'); },
  sim: async fd => {
    let codes = String(fd.get('codes')).split(/[\s,;]+/).filter(Boolean); const miss = +fd.get('miss') / 100, dup = +fd.get('dup') / 100;
    codes = codes.filter(() => Math.random() >= miss); codes = codes.concat(codes.filter(() => Math.random() < dup));
    if (!codes.length) return toast('No tags to send', true);
    const r = await api('POST', '/api/scan', { reader: fd.get('reader'), mode: fd.get('mode'), location: fd.get('location') || undefined, codes });
    const s = r.summary;
    $('#simout').innerHTML = `<div class="card"><h3>Result: ${s.total} reads</h3><p>${Object.entries(s).filter(([k]) => k !== 'total').map(([k, v]) => bd(k) + ' ' + v).join(' &nbsp; ')}</p>${r.dispatched.map(d => `<div class="note">Order dispatched automatically. Dispatch note ${esc(d.note)}.</div>`).join('')}${table([['Tag', x => `<code>${esc(x.code)}</code>`], ['Result', x => bd(x.result)], ['What happened', x => esc(x.detail)]], r.results)}</div>`;
  }
};
function showKey(code, key) { $('#keybox').innerHTML = `<div class="note"><b>${esc(code)}</b> key (shown once): <code>${esc(key)}</code><br>Send it in the <code>X-Reader-Key</code> header when posting to <code>/api/scan</code>.</div>`; }
function dialog(title, html, o = {}) {
  return new Promise(res => {
    const d = document.createElement('dialog'); d.className = 'dlg';
    d.innerHTML = `<form><h3>${esc(title)}</h3><div class="dlg-body">${html}</div><div class="dlg-act"><button type="button" class="btn g" data-x="1">${esc(o.cancel || 'Cancel')}</button><button class="btn ${o.danger ? 'd' : ''}">${esc(o.ok || 'OK')}</button></div></form>`;
    document.body.append(d);
    const done = v => { try { d.close(); } catch (e) {} d.remove(); res(v); };
    d.querySelector('form').addEventListener('submit', e => { e.preventDefault(); done(new FormData(e.target)); });
    d.querySelector('[data-x]').addEventListener('click', () => done(null));
    d.addEventListener('cancel', e => { e.preventDefault(); done(null); });
    d.showModal(); const f = d.querySelector('input,select,textarea'); if (f) f.focus();
  });
}
const yes = (msg, o = {}) => dialog(o.title || 'Please confirm', `<p>${esc(msg)}</p>`, o).then(v => !!v);
async function ask(msg, o = {}) {
  const v = await dialog(o.title || 'Note required', `<label>${esc(msg)}</label><input name="v" ${o.type ? `type="${o.type}"` : ''} required minlength="${o.min || 1}" autocomplete="off">`, o);
  return v ? String(v.get('v')).trim() : null;
}

const A = {
  imptemplate: () => { const im = M.imp; api('GET', `/api/import/${im.kind}/columns`).then(c => saveText(c.columns.join(',') + '\n' + IMP_EX[im.kind].join(',') + '\n', `${im.kind}-template.csv`)); },
  impcheck: async () => { const im = M.imp; im.check = await api('POST', `/api/import/${im.kind}`, { rows: im.rows, dry_run: true }); render(); },
  impgo: async () => { const im = M.imp; const r = await api('POST', `/api/import/${im.kind}`, { rows: im.rows }); M.imp = { kind: im.kind, done: { ...r, kind: im.kind } }; toast(`${r.created} imported`); render(); },
  impdl: () => { const d = M.imp.done; saveText(csvOut(d.created_items), d.kind === 'readers' ? 'reader-keys.csv' : 'tag-list.csv'); },
  wcam: async () => {
    const w = M.w, wrap = $('#wcamwrap'); if (w.cam) { stopCam(); wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    try { w.cam = await CamScan.start($('#wvideo'), c => { workScan([c]).catch(e => toast(e.message, true)); }); }
    catch (e) { wrap.classList.add('hidden'); toast(e.message, true); }
  },
  wrackclear: () => { M.w.rack = ''; const r = $('#wrack'); if (r) r.textContent = 'none yet'; const c = $('#wcode'); if (c) c.focus(); },
  wverify: async d => {
    const a = await api('GET', '/api/arrivals/' + d.a), short = a.lines.reduce((x, l) => x + Math.max(0, l.short), 0);
    if (short > 0 && !await yes(`${short} container(s) have not been received. Finish anyway? This is recorded as a short delivery.`, { ok: 'Finish as short', title: 'Not everything arrived' })) return;
    const r = await api('POST', `/api/arrivals/${d.a}/verify`, { extra_untagged: 0 }); toast(r.matched ? 'Delivery matches the order' : 'Delivery recorded with differences'); await refreshWork();
  },
  wdispatch: async d => { const r = await api('POST', `/api/orders/${d.a}/dispatch`); toast('Dispatched. Note ' + r.number); M.w.order = ''; await refreshWork(); },
  labpo2: async () => { const id = $('#labpo').value; if (!id) return; const rows = await api('GET', `/api/po/${id}/tags`), p = (await api('GET', '/api/po')).find(x => x.id === +id); M.lab = { title: p ? p.number : 'Purchase order', items: rows.map(containerLabel) }; render(); },
  labpo: async d => { const rows = await api('GET', `/api/po/${d.a}/tags`); M.lab = { title: 'Purchase order tags', items: rows.map(containerLabel) }; go('labels'); },
  labrack: async d => { const gid = $('#labg') ? $('#labg').value : (d.g || ''), [ls, gd] = await Promise.all([api('GET', '/api/locations'), api('GET', '/api/godowns')]); const rows = ls.filter(l => !gid || l.godown_id === +gid); M.lab = { title: 'Rack labels', items: rows.map(l => ({ code: l.code, title: l.code, l2: l.godown })) }; if (view === 'labels') render(); else go('labels'); },
  labcont: () => { M.lab = { title: 'Containers', items: (M.clist || []).map(containerLabel) }; go('labels'); },
  labimp: () => { const d = M.imp.done; M.lab = { title: 'Opening stock', items: d.created_items.map(x => ({ code: x.code, title: x.item, l2: 'Batch ' + x.batch_no, l3: 'Exp ' + x.expiry })) }; go('labels'); },
  setmode: async d => { const r = await api('PUT', '/api/mode', { mode: d.m }); M.mode = r.mode; toast(r.mode === 'automatic' ? 'Automatic mode is on' : 'Manual mode is on'); render(true); },
  rgf: d => { M.rg = d.a; render(); },
  pipe: d => { M.cq = { status: d.s }; go('containers'); },
  go: d => go(d.v), open: d => go(d.v, d.a), back: () => history.back(), print: () => window.print(),
  csv: d => download(d.path, d.name),
  issue: async d => { const r = await api('POST', `/api/po/${d.po}/issue-tags`, { line_id: +d.line }); await render(); $('#issued').innerHTML = `<div class="note">${r.tags.length} tags issued. Batch ${esc(r.batch)}, expiry ${esc(r.expiry)}. ${r.tags.filter(t => t.reused).length} reused containers relabelled for this batch.</div><div class="codes">${esc(r.tags.map(t => t.code).join('\n'))}</div>`; },
  alloc: async d => { await api('POST', `/api/orders/${d.a}/allocate`); toast('Re-allocated'); render(); },
  cancel: async d => { if (!await yes('Cancel this order and release its containers?', { danger: true, ok: 'Cancel order', cancel: 'Keep order' })) return; await api('POST', `/api/orders/${d.a}/cancel`); render(); },
  force: async d => { const n = await ask('Why are you confirming without every container verified? This is recorded.', { title: 'Confirm dispatch manually' }); if (!n) return; await api('POST', `/api/orders/${d.a}/confirm`, { force: true, note: n }); toast('Dispatched'); render(); },
  exst: d => { M.exst = d.a; render(); },
  sweep: async () => { const r = await api('POST', '/api/sweep'); toast(r.raised + ' exception(s) found'); render(); },
  resolve: async d => {
    const lost = ['OVERDUE_CONTAINER', 'MISSED_READ', 'TRANSFER_MISSING'].includes(d.kind);
    const v = await dialog('Resolve exception', `<label>What was done? (required)</label><textarea name="note" rows="3" required></textarea><label>Outcome</label><select name="action"><option value="ignore">Close it, nothing more to do</option>${d.canRead === '1' ? '<option value="manual_read">Count the container as read manually</option>' : ''}${lost ? '<option value="mark_lost">Mark the container as lost</option>' : ''}</select>`, { ok: 'Resolve' });
    if (!v) return;
    await api('POST', `/api/exceptions/${d.a}/resolve`, { note: String(v.get('note')).trim(), action: v.get('action') }); toast('Resolved'); render();
  },
  runjob: async d => { const r = await api('POST', `/api/automation/${d.a}/run`); toast(r.results.length ? r.results.map(x => x.detail).join('. ') : 'Ran. Nothing needed doing.'); render(); },
  addline: d => {
    const box = $('.lines'); if (!box) return; const rows = box.querySelectorAll('.row'), i = rows.length; if (i >= 12) return toast('At most 12 lines', true);
    const c = rows[rows.length - 1].cloneNode(true); c.querySelector('label').textContent = 'Item ' + (i + 1);
    c.querySelectorAll('select,input').forEach(x => { x.name = x.name.replace(/\d+$/, i); x.value = ''; }); box.append(c); c.querySelector('select').focus();
  },
  itemedit: async d => {
    const [its, su, gd] = await Promise.all([api('GET', '/api/items'), api('GET', '/api/suppliers'), api('GET', '/api/godowns')]), it = its.find(x => x.id === +d.a); if (!it) return;
    const sel = (rows, cur, blank) => `<option value="">${blank}</option>` + rows.map(r => `<option value="${r.id}" ${r.id === cur ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
    const v = await dialog('Edit ' + it.name, `<label>Reorder level (containers)</label><input name="reorder_level" type="number" min="0" value="${it.reorder_level}"><label>Containers to order each time (0 = work it out)</label><input name="reorder_qty" type="number" min="0" value="${it.reorder_qty || 0}"><label>Order automatically from</label><select name="default_supplier_id">${sel(su, it.default_supplier_id, 'Nobody: only suggest a reorder')}</select><label>Deliver to</label><select name="default_godown_id">${sel(gd, it.default_godown_id, 'First godown')}</select>`, { ok: 'Save' });
    if (!v) return;
    await api('PATCH', '/api/items/' + it.id, { reorder_level: +v.get('reorder_level'), reorder_qty: +v.get('reorder_qty'), default_supplier_id: v.get('default_supplier_id') ? +v.get('default_supplier_id') : null, default_godown_id: v.get('default_godown_id') ? +v.get('default_godown_id') : null });
    toast('Saved'); render();
  },
  auditclose: async d => { if (d.post === '1' && !await yes('Post adjustments? Missing containers will be removed from stock.', { danger: true, ok: 'Post adjustments' })) return; const r = await api('POST', `/api/audits/${d.a}/close`, { post_adjustments: d.post === '1' }); toast(`Audit closed. Accuracy ${r.accuracy}%`); render(); },
  simfill: async () => {
    const f = $('form[data-form=sim]'), s = f.elements.src.value, cs = await api('GET', `/api/containers?status=${s}&limit=500`);
    f.elements.codes.value = cs.map(c => c.code).join('\n'); toast(cs.length + ' tags loaded');
  },
  rotate: async d => { if (!await yes('Create a new key? The old key stops working immediately.', { danger: true, ok: 'Create new key' })) return; const r = await api('POST', `/api/readers/${d.a}/rotate-key`); showKey('Reader', r.api_key); },
  rtoggle: async d => { await api('PATCH', `/api/readers/${d.a}`, { active: d.on === '1' }); render(); },
  upick: async d => { await api('PATCH', `/api/users/${d.a}`, { picker: d.on === '1' }); toast(d.on === '1' ? 'Now a picker. Pick tasks can be given to this user.' : 'No longer a picker'); render(); },
  utoggle: async d => { await api('PATCH', `/api/users/${d.a}`, { active: d.on === '1' }); render(); },
  upw: async d => { const p = await ask('New password (at least 10 characters)', { type: 'password', min: 10, title: 'Reset password', ok: 'Save password' }); if (!p) return; await api('PATCH', `/api/users/${d.a}`, { password: p }); toast('Password changed'); }
};

/* ---------- shell ---------- */
const stack = [];
let shellFor = null;
function go(v, a = null, push = true) { if (push) stack.push([view, arg]); view = v; arg = a; render(); window.scrollTo(0, 0); }
function renderShell() {
  if (window.WMS_MENU) window.WMS_MENU();
  const mods = MODULES.filter(m => m[0] !== 'set' || can('admin'));
  $('#root').innerHTML = `${M.test ? '<div class="testbar">TEST SITE: orders and settings here can disappear or differ between screens. Do not use it for real work. Real work needs the permanent server (see DEPLOY.md).</div>' : ''}<header class="bar"><div class="bar-in"><div class="co"><img class="logo" src="/logo.png" alt="${esc(M.company || 'Sri Company')}"></div>
  <nav class="mods" aria-label="Modules">${mods.map(m => `<button data-act="nav" data-v="${m[2][0][0]}" data-m="${m[0]}">${m[1]}${m[0] === 'ctl' ? '<span class="count excount hidden"></span>' : ''}</button>`).join('')}</nav>
  <form class="search" data-form="gsearch" role="search"><input name="q" placeholder="Find tag code" aria-label="Find a tag code" autocomplete="off"></form>
  <div class="usr"><span class="modechip">${M.mode === 'automatic' ? 'Automatic mode' : M.mode === 'manual' ? 'Manual mode' : 'Custom mode'}</span><span>${esc(me.username)}</span><button data-act="menu" title="Switch between the short menu and all menus">${M.menu === 'full' ? 'Short menu' : 'All menus'}</button><button data-act="out">Sign out</button></div></div></header>
  <div class="tabs" id="tabs"></div><main id="main"></main><footer class="foot">© 2026 Sri Company. All rights reserved. Developed By <a href="https://www.webriseglobal.com" target="_blank" rel="noopener noreferrer">Webrise Global</a></footer>`;
}
function updateNav() {
  const m = modOf(view), cur = PARENT[view] || view;
  document.querySelectorAll('.mods button').forEach(b => b.classList.toggle('on', b.dataset.m === m[0]));
  const t = $('#tabs'); t.classList.toggle('hidden', m[2].length < 2);
  t.innerHTML = m[2].map(([v, l]) => `<button class="${v === cur ? 'on' : ''}" data-act="nav" data-v="${v}">${l}${v === 'exceptions' ? '<span class="count excount hidden"></span>' : ''}</button>`).join('');
}
async function refreshCount() {
  try { const ex = await api('GET', '/api/exceptions?status=open'); document.querySelectorAll('.excount').forEach(el => { el.textContent = ex.length > 99 ? '99+' : ex.length; el.classList.toggle('hidden', !ex.length); }); } catch (e) {}
}
async function render(full) {
  if (!me) return loginPage();
  if (full || shellFor !== me.username || !$('#main')) { renderShell(); shellFor = me.username; }
  updateNav();
  stopCam();
  const main = $('#main');
  try { main.innerHTML = await V[view](arg); fold(main); enhance(main); if (AFTER[view]) await AFTER[view](); } catch (e) { main.innerHTML = `<div class="note">${esc(e.message)}</div>`; }
  refreshCount();
}
function stopCam() { if (M.w && M.w.cam) { try { M.w.cam.stop(); } catch (e) {} M.w.cam = null; } }
function signOut() { token = null; me = null; try { localStorage.removeItem('wms_token'); } catch (e) {} loginPage(); }
function loginPage() {
  shellFor = null;
  $('#root').innerHTML = `<div class="auth"><form class="auth-card" data-form="login"><img class="auth-logo" src="/logo.png" alt="Sri Company"><div class="auth-co"><span>Warehouse management</span></div><h2>Sign in</h2><label for="lu">Username</label><input id="lu" name="username" autocomplete="username" required autofocus><label for="lp">Password</label><input id="lp" name="password" type="password" autocomplete="current-password" required><button class="btn">Sign in</button></form><footer class="foot">© 2026 Sri Company. All rights reserved. Developed By <a href="https://www.webriseglobal.com" target="_blank" rel="noopener noreferrer">Webrise Global</a></footer></div>`;
}
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act;
  try {
    if (a === 'nav') { stack.length = 0; view = t.dataset.v; arg = null; window.scrollTo(0, 0); return render(); }
    if (a === 'out') { try { await api('POST', '/api/logout'); } catch (x) {} return signOut(); }
    if (a === 'back') { const p = stack.pop(); if (p) { view = p[0]; arg = p[1]; return render(); } return go('dashboard', null, false); }
    if (A[a]) await A[a](t.dataset);
  } catch (x) { toast(x.message, true); }
});
document.addEventListener('submit', async e => {
  const f = e.target.closest('form[data-form]'); if (!f) return; e.preventDefault();
  const n = f.dataset.form, btn = f.querySelector('button:not([type=button])'); if (btn) btn.disabled = true;
  try {
    const fd = new FormData(f);
    if (n === 'login') {
      const r = await api('POST', '/api/login', { username: fd.get('username'), password: fd.get('password') });
      token = r.token; try { localStorage.setItem('wms_token', token); } catch (x) {} me = r.user; { const m = await api('GET', '/api/me'); M.company = m.company; M.mode = m.mode; M.test = m.test_site; } return render();
    }
    await F[n](fd, f);
  } catch (x) { toast(x.message, true); } finally { if (btn) btn.disabled = false; }
});
document.addEventListener('input', e => {
  for (const h of IN) { try { h(e); } catch (x) { toast(x.message, true); } }
  if (e.target.closest('#pfin')) calcProfit();
  if (e.target.classList.contains('tfilter')) { const q = e.target.value.trim().toLowerCase(), t = e.target.nextElementSibling.querySelector('table'); [...t.querySelectorAll('tr')].slice(1).forEach(r => { r.hidden = q && !r.textContent.toLowerCase().includes(q); }); }
});
document.addEventListener('click', e => { const th = e.target.closest('th'); if (th) sortTable(th); });
document.addEventListener('keydown', e => { if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) { const i = $('.search input'); if (i) { e.preventDefault(); i.focus(); } } });
document.addEventListener('change', e => {
  for (const h of CH) { try { h(e); } catch (x) { toast(x.message, true); } }
  if (e.target.id === 'p_basis') calcProfit();
  if (e.target.id === 'wgodown') { M.w.godown = +e.target.value; M.w.order = ''; M.w.rack = ''; render(); }
  if (e.target.id === 'word') { M.w.order = e.target.value; refreshWork(); }
  if (['lsize', 'lkind', 'llayout'].includes(e.target.id)) { try { localStorage.setItem('wms_' + e.target.id, e.target.value); } catch (x) {} render(); }
  if (e.target.id === 'impkind') { M.imp = { kind: e.target.value }; render(); }
  if (e.target.dataset.file === 'imp' && e.target.files[0]) { const f = e.target.files[0]; (/\.xlsx?$/i.test(f.name) ? f.arrayBuffer().then(b => { const wb = XLSX.read(b, { type: 'array' }), ws = wb.Sheets[wb.SheetNames[0]]; return XLSX.utils.sheet_to_json(ws, { raw: false, defval: '' }); }) : f.text().then(parseCsv)).then(rows => { if (!rows.length) { toast('No rows found. The first line must be the column names.', true); return; } M.imp = { kind: M.imp.kind, rows, name: f.name }; render(); }); }
});
setInterval(() => {
  const a = document.activeElement;
  if (me && !document.hidden && ['dashboard', 'stock', 'exceptions'].includes(view) && !(a && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName))) render();
}, 15000);
if (window.WMS_EXT) window.WMS_EXT({ $, esc, api, api0, toast, table, bd, bt, dt, opts, can, enhance, dialog, yes, ask, go, render, saveText, download, V, A, F, AFTER, M, MODULES, PARENT, IMPORTS, IMP_EX, IMP_HELP, CH, IN, get me() { return me; }, get view() { return view; }, get arg() { return arg; } });
(async () => {
  if (token) { try { const r = await api('GET', '/api/me'); me = r.user; M.company = r.company; M.mode = r.mode; M.test = r.test_site; } catch (e) { token = null; } }
  render();
})();
})();
