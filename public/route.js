/* Orders from a many-customer Excel sheet, the delivery route from the godown, customer positions and route settings.
   Plugs in after billing.js. */
(prev => { window.WMS_EXT = K => { prev && prev(K); extRoute(K); }; })(window.WMS_EXT);
function extRoute(K) {
'use strict';
const { $, esc, api, toast, table, bd, bt, dt, opts, can, dialog, go, render, saveText, V, A, F, M, MODULES, PARENT, IMPORTS, IMP_EX, IMP_HELP, CH } = K;
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr0 = n => '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN');
const stat = (v, l, cls = '') => `<div class="stat ${cls}"><b>${v}</b><span>${esc(l)}</span></div>`;
const num = x => `<span class="num">${x}</span>`;
const today = () => new Date().toLocaleDateString('en-CA');
const mod = id => MODULES.find(m => m[0] === id);

mod('out')[2].splice(1, 0, ['route', 'Delivery route']);
mod('set')[2].splice(2, 0, ['set_route', 'Delivery routes']);
IMPORTS.push(['customer_locations', 'Customer locations (name and Google location)']);
IMP_EX.customer_locations = ['ABR CAFE AND BAKERS PRIVATE LIMITED', '17° 14\' 11.9368" N 78° 25\' 28.7414" E'];
IMP_HELP.customer_locations = 'Two columns: Name and GOOGLE LOCATION. A position written as degrees, plain latitude and longitude, or a Google Maps link is saved as an exact position for the delivery route. A place name or address is kept as text, and its position is looked up if a map service is set up under Setup, Delivery routes.';

/* ---------- many-customer order sheet ---------- */
const SAMPLE = 'Customer name,Customer no.,SKU Code,SKU Name,Qty,Delivery date\nABR CAFE AND BAKERS PRIVATE LIMITED,7799102072,GSUG,SUGAR GRAIN,25,\nABR CAFE AND BAKERS PRIVATE LIMITED,7799102072,GJEE,JEERA - CUMIN SEEDS,10,\nHOTEL SAI RESIDENCY,9876543210,GSUG,SUGAR GRAIN,50,\n';
const STAT = { ready: ['done', 'Ready'], problem: ['high', 'Fix the sheet'], duplicate: ['pending', 'Already entered'], created: ['done', 'Created'] };
function box() { return $('#obprev'); }
function showPreview() {
  const b = box(); if (!b) return; const x = M.ob;
  if (!x || !x.res) { b.innerHTML = ''; return; }
  const r = x.res, s = r.summary, bad = s.with_problems, done = x.done;
  const probs = r.problems.length ? `<div class="card"><h3 class="bad">${r.problems.length} row(s) do not match</h3><p class="muted">Nothing is guessed. Each of these rows disagrees with your customer or item list, so it must be corrected in the sheet.</p>${table([['Row', p => p.row || ''], ['Customer', p => esc(p.customer)], ['What is wrong', p => esc(p.message)]], r.problems.slice(0, 300))}${r.problems.length > 300 ? `<p class="muted">Showing the first 300. Download the list to see all.</p>` : ''}<p><button type="button" class="btn g sm" data-act="obcsv">Download this list</button></p></div>` : '';
  const rows = r.customers.map(c => `<details class="ob"><summary><span>${bt(...(STAT[c.status] || ['neutral', c.status]))} <b>${esc(c.name)}</b> <small class="muted">${esc(c.number || '')}</small></span><span class="muted">${c.lines.length} item(s)${c.est_total ? ' · ' + inr0(c.est_total) : ''}${c.delivery_date ? ' · ' + esc(c.delivery_date) : ''}${c.order_number ? ` · <button type="button" class="btn g sm" data-act="open" data-v="order" data-a="${c.order_id}">${esc(c.order_number)}</button>` : ''}${c.duplicate_of ? ' · same as ' + esc(c.duplicate_of) : ''}</span></summary>
    ${c.problems.map(p => `<div class="note bad">Row ${p.row || ''}: ${esc(p.message)}</div>`).join('')}${c.warnings.map(w => `<div class="note">${esc(w)}</div>`).join('')}
    ${c.lines.length ? table([['SKU', l => esc(l.sku)], ['Item', l => esc(l.item)], ['Qty', l => num(esc(l.qty + ' ' + (l.unit || '')))], ['Rate', l => num(l.rate ? inr(l.rate) : bt('pending', 'no price'))], ['Amount', l => num(l.amount ? inr(l.amount) : '')]], c.lines) : ''}</details>`).join('');
  let act = '';
  if (done) act = `<div class="note"><b>${done.created.length} order(s) created.</b> Stock is reserved. ${s.with_problems && !bad ? '' : ''}</div><p><button type="button" class="btn" data-act="go" data-v="route">Plan the delivery route</button> <button type="button" class="btn g" data-act="go" data-v="orders">Back to orders</button></p>`;
  else if (!s.ready && !s.with_problems) act = `<div class="note">Nothing new to create. ${s.duplicates} customer(s) already have these orders.</div>`;
  else act = `<p>${s.ready ? `<button type="button" class="btn" data-act="obgo" ${bad ? 'disabled' : ''}>Create ${s.ready} order(s)</button>` : ''} ${bad && s.ready ? `<button type="button" class="btn g" data-act="obgo" data-clean="1">Create only the ${s.ready} clean customer(s)</button>` : ''}</p>${bad ? '<p class="muted">Orders are not created while any row has a problem, so nothing is half done. Fix the sheet and upload it again, or create only the clean customers now. Customers already entered are never entered twice.</p>' : ''}`;
  b.innerHTML = `<div class="stats">${stat(s.customers, 'Customers in sheet')}${stat(s.ready, 'Ready', s.ready ? 'ok' : '')}${stat(s.with_problems, 'With problems', s.with_problems ? 'bad' : '')}${stat(s.duplicates, 'Already entered')}${stat(s.lines, 'Item lines')}${stat(inr0(s.est_total), 'Value before GST')}</div>
  ${s.no_price && !done ? `<div class="note">${s.no_price} item line(s) have no price for their customer. Set the prices in Setup, Prices and tax, before invoicing.</div>` : ''}${act}${probs}<div class="card"><h3>Customers</h3>${rows}</div>`;
}
async function check() {
  const f = $('form[data-form="orderbulk"]'); if (!f || !M.ob) return;
  M.ob.done = null; showPreview();
  M.ob.res = await api('POST', '/api/orders/bulk', { rows: M.ob.rows, dry_run: true, allow_name_diff: f.elements.allow_name_diff.checked, delivery_date: f.elements.delivery_date.value || undefined });
  showPreview();
}
const bulkCard = async () => {
  M.ob = null; const gd = await api('GET', '/api/godowns');
  return `<form class="card" data-form="orderbulk"><h3>Upload orders from an Excel sheet</h3>
  <p class="muted">One sheet can hold the orders of many customers. The sheet needs these columns: <b>Customer name</b>, <b>Customer no.</b>, <b>SKU Code</b>, <b>SKU Name</b>, <b>Qty</b>. A Delivery date column is optional. Every row is checked against your customer and item lists: the customer number must belong to that customer, and the SKU code must belong to that item.</p>
  <div class="row"><div><label>Order sheet (Excel or CSV)</label><input type="file" data-file="orderbulk" accept=".xlsx,.xls,.csv"></div><div><label>Delivery date for rows without one</label><input name="delivery_date" type="date"></div><div><label>Ship from</label><select name="godown_id">${opts(gd, 'id', 'name', 'Choose automatically')}</select></div></div>
  <div class="row"><div><label><input type="checkbox" name="allow_name_diff"> Accept a row when the SKU code matches but the SKU name is written differently</label></div><div><button type="button" class="btn g" data-act="obsample">Download sample sheet</button></div></div>
  <div id="obprev"></div></form>`;
};
K.bulkCard = bulkCard;
const orders0 = V.orders;
V.orders = async () => { const html = await orders0(); return can('operator') ? html.replace('</form>', '</form>' + await bulkCard()) : html; };
A.obsample = () => saveText(SAMPLE, 'order-sheet-sample.csv');
A.obcsv = () => { const r = M.ob && M.ob.res; if (!r) return; saveText('Row,Customer,Problem\n' + r.problems.map(p => [p.row || '', p.customer, p.message].map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\n') + '\n', 'order-sheet-problems.csv'); };
A.obgo = async d => {
  const f = $('form[data-form="orderbulk"]'), x = M.ob; if (!x || !x.res) return;
  const r = await api('POST', '/api/orders/bulk', { rows: x.rows, name: x.name, only_clean: !!d.clean, allow_name_diff: f.elements.allow_name_diff.checked, delivery_date: f.elements.delivery_date.value || undefined, godown_id: f.elements.godown_id.value ? +f.elements.godown_id.value : undefined });
  if (!r.ok) { toast(r.message || 'Nothing was created', true); x.res = r; showPreview(); return; }
  x.res = r; x.done = r; toast(r.created.length + ' order(s) created. They are in Order history.'); if (M.oh) M.oh.stage = 'open'; go('orders');
};
CH.push(async e => {
  const t = e.target; if (!t.closest || !t.closest('form[data-form="orderbulk"]')) return;
  if (t.type === 'checkbox' || t.name === 'delivery_date') { if (M.ob) await check(); return; }
  if (t.dataset.file !== 'orderbulk' || !t.files[0]) return;
  const file = t.files[0], buf = await file.arrayBuffer(), wb = XLSX.read(buf, { type: 'array' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { raw: false, defval: '' });
  if (!rows.length) { toast('No rows found. The first row must be the column names.', true); return; }
  M.ob = { rows, name: file.name }; await check();
});

/* ---------- delivery route ---------- */
const locBadge = s => !Number.isFinite(s.lat) ? bt('high', 'No position') : s.approx ? bt('pending', 'Approximate') : s.far ? bt('high', 'Check position') : '';
V.route = async () => {
  const date = (M.route && M.route.date) || today(), r = await api('GET', '/api/route?date=' + date);
  M.route = { date };
  const set = r.stops.length || r.no_location.length || r.held.length;
  const trips = r.trips.map(t => {
    const st = r.stops.filter(s => s.trip === t.trip);
    return `<div class="card"><h3>Trip ${t.trip}: ${t.stops} stop(s), ${t.km} km</h3><p class="muted">Leave the godown at <b>${esc(t.leave_at)}</b>, back by about <b>${esc(t.back_at)}</b>.${t.late ? ` <b class="bad">${t.late} stop(s) would be late.</b>` : ''} Load the vehicle with the last stop first.</p>
    <p class="noprint">${t.links.map((l, i) => `<a class="btn sm" target="_blank" rel="noopener" href="${esc(l)}">Open in Google Maps${t.links.length > 1 ? ' (part ' + (i + 1) + ')' : ''}</a>`).join(' ')}</p>
    ${table([['#', s => `<b>${s.seq}</b>`], ['Arrive', s => `<b>${esc(s.eta)}</b>${s.want ? `<br><small class="muted">wants ${esc(s.want)}</small>` : ''}${s.late_min ? `<br><small class="bad">${s.late_min} min late</small>` : ''}`], ['Customer', s => `<b>${esc(s.customer)}</b><br><small class="muted">${esc(s.address || s.place || '')}</small>${s.notes ? `<br><small>${esc(s.notes)}</small>` : ''}`], ['Contact', s => esc([s.contact, s.phone].filter(Boolean).join(' '))], ['km', s => num(s.leg_km)], ['Orders', s => s.orders.map(o => `<button type="button" class="btn g sm" data-act="open" data-v="order" data-a="${o.id}">${esc(o.number)}</button>`).join(', ') + (s.ready ? '' : '<br><small class="muted">not packed yet</small>')], ['', s => `${locBadge(s)} ${s.approx && can('manager') ? `<button class="btn g sm noprint" data-act="geoconfirm" data-a="${s.id}">Position is right</button>` : ''}`]], st)}</div>`;
  }).join('');
  const miss = r.no_location.length ? `<div class="card"><h3>${r.no_location.length} customer(s) with orders but no map position</h3><p class="muted">They are left out of the route until a position is known. Paste a Google Maps link, or latitude and longitude, and press Save. If a map service is set up, positions are looked up for you.</p>
    ${table([['Customer', s => `<b>${esc(s.customer)}</b><br><small class="muted">${esc(s.place || s.address || '')}</small>`], ['Orders', s => s.orders.map(o => esc(o.number)).join(', ')], ['Position (Maps link or lat, lng)', s => `<input class="cell" data-pos="${s.id}" placeholder="17.4126, 78.4071" value="">`], ['', s => can('admin') ? `<button class="btn sm" data-act="possave" data-a="${s.id}">Save</button>` : '']], r.no_location)}</div>` : '';
  const held = r.held.length ? `<div class="card"><h3>${r.held.length} order(s) on credit hold, not in the route</h3>${table([['Order', h => `<button type="button" class="btn g sm" data-act="open" data-v="order" data-a="${h.id}">${esc(h.number)}</button>`], ['Customer', h => esc(h.customer)], ['Reason', h => esc(h.reason || '')]], r.held)}</div>` : '';
  return `<h2>Delivery route</h2><p class="lead">Every open order that is due, in the order to deliver, starting and ending at <b>${esc(r.depot.name)}</b>. Customers who asked for a time are visited in time order; the others are fitted in wherever they add the fewest kilometres. No clicking needed: it follows the orders as they come in.</p>
  <form class="card noprint" data-form="routeq"><div class="row"><div><label>Deliver on or before</label><input type="date" name="date" value="${esc(date)}"></div><button class="btn">Show route</button><button type="button" class="btn g" data-act="print">Print run sheet</button></div></form>
  <div class="stats">${stat(r.stops.length, 'Stops')}${stat(r.total_km + ' km', 'Total distance')}${stat(r.trips.length, 'Trips')}${stat(r.late, 'Would be late', r.late ? 'bad' : '')}${stat(r.no_location.length, 'Need a position', r.no_location.length ? 'bad' : '')}</div>
  ${set ? '' : '<div class="card"><div class="empty">No open orders to deliver.</div></div>'}${trips}${miss}${held}`;
};
F.routeq = async fd => { M.route = { date: fd.get('date') || today() }; render(); };
A.geoconfirm = async d => { await api('PATCH', '/api/customers/' + d.a, { geo_confirm: true }); toast('Confirmed'); render(); };
A.possave = async d => {
  const i = document.querySelector(`input[data-pos="${d.a}"]`), v = i && i.value.trim(); if (!v) return toast('Paste the position first', true);
  await api('PATCH', '/api/customers/' + d.a, { map_location: v }); const c = (await api('GET', '/api/customers')).find(x => x.id === +d.a);
  if (c && c.lat != null) toast('Position saved'); else toast('Saved as text, but it is not a position. Use a Google Maps link or latitude, longitude.', true); render();
};
CH.push(async e => { const t = e.target; if (t.dataset && t.dataset.pos && t.value.trim() && !t.value.includes('\n')) { /* saved with the Save button */ } });

/* ---------- Setup: delivery routes ---------- */
V.set_route = async () => {
  const [S, cu] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/customers')]);
  const n = f => cu.filter(f).length, fld = (k, l, o = {}) => `<div><label for="s_${k}">${l}</label><input id="s_${k}" name="${k}" ${o.type ? `type="${o.type}"` : ''} ${o.step ? `step="${o.step}"` : ''} value="${esc(S[k] ?? '')}"></div>`;
  return `<h2>Delivery routes</h2><p class="lead">Where the vehicles start, how fast they go, and how customer positions are found.</p>
  <div class="stats">${stat(cu.length, 'Customers')}${stat(n(c => c.lat != null && c.geo_src !== 'approx'), 'With exact position')}${stat(n(c => c.geo_src === 'approx'), 'Approximate position', n(c => c.geo_src === 'approx') ? 'bad' : '')}${stat(n(c => c.lat == null), 'No position', n(c => c.lat == null) ? 'bad' : '')}</div>
  <form class="card" data-form="billset"><h3>Godown and vehicles</h3><div class="row">${fld('depot_name', 'Godown name')}${fld('depot_lat', 'Godown latitude', { type: 'number', step: 'any' })}${fld('depot_lng', 'Godown longitude', { type: 'number', step: 'any' })}</div>
  <div class="row">${fld('route_start_time', 'Vehicles leave at (earliest)', { type: 'time' })}${fld('route_speed_kmph', 'Average speed in the city (km/h)', { type: 'number', step: 'any' })}${fld('route_stop_minutes', 'Minutes to unload at each customer', { type: 'number' })}${fld('route_max_stops', 'Most stops in one trip', { type: 'number' })}${fld('route_road_factor', 'Road distance compared with straight line', { type: 'number', step: 'any' })}</div>
  <h3>Finding positions</h3><p class="muted">A customer whose position is written as coordinates or a Google Maps link needs nothing. For a customer with only a place name or address, the software can look the position up by itself. Positions found this way are marked <b>Approximate</b> until someone confirms them on the route screen.</p>
  <div class="row"><div><label for="s_geo_provider">Map service</label><select id="s_geo_provider" name="geo_provider"><option value="off" ${S.geo_provider === 'off' ? 'selected' : ''}>Off: enter positions by hand</option><option value="google" ${S.geo_provider === 'google' ? 'selected' : ''}>Google Maps (most accurate, needs a key)</option><option value="osm" ${S.geo_provider === 'osm' ? 'selected' : ''}>OpenStreetMap (free, less accurate for shops)</option></select></div>${fld('geo_key', 'Google Maps API key')}</div>
  <p><button class="btn">Save</button> <button type="button" class="btn g" data-act="go" data-v="set_import">Import customer locations</button></p></form>`;
};

/* ---------- customer details: new fields, position, one edit dialog ---------- */
const posTxt = r => r.lat == null ? bt('pending', 'none') : r.geo_src === 'approx' ? bt('pending', 'approximate') : bt('done', 'exact');
V.set_cust = async () => {
  const cu = await api('GET', '/api/customers');
  return `<h2>Customer details</h2><p class="lead">Everything the software needs to bill, deliver and route to a customer. A customer with a GSTIN gets an e-invoice. The map position puts the customer on the delivery route.</p>
  <div class="card"><input class="tfilter" placeholder="Search customers" aria-label="Search customers"><div>${table([['Customer', r => `<b>${esc(r.name)}</b><br><small class="muted">${esc(r.phone || '')}${r.contact_person ? ' · ' + esc(r.contact_person) : ''}</small>`], ['GSTIN', r => r.gstin ? esc(r.gstin) : bt('pending', 'none')], ['Address', r => r.address && r.pincode ? esc(r.address + ' - ' + r.pincode) : bt('pending', 'missing')], ['Delivery time', r => esc(r.delivery_time || '')], ['Map position', r => posTxt(r)], ['Credit', r => r.credit_limit ? inr0(r.credit_limit) + (r.credit_days ? ', ' + r.credit_days + ' days' : '') : ''], ['', r => can('admin') ? `<button class="btn g sm" data-act="custedit" data-a="${r.id}">Edit</button>` : '']], cu)}</div></div>`;
};
A.custedit = async d => {
  const c = (await api('GET', '/api/customers')).find(x => x.id === +d.a), f = (n, l, t = 'text', extra = '') => `<div><label>${l}</label><input name="${n}" type="${t}" value="${esc(c[n] ?? '')}" ${extra}></div>`;
  const sel = (n, l, os) => `<div><label>${l}</label><select name="${n}">${os.map(([v, t]) => `<option value="${v}" ${(c[n] || os[0][0]) === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`;
  const html = `<h4>Billing</h4><div class="row">${f('gstin', 'GSTIN', 'text', 'maxlength="15"')}${f('state_code', 'State code (if no GSTIN)', 'text', 'maxlength="2"')}${f('credit_days', 'Credit days', 'number', 'min="0"')}${f('credit_limit', 'Credit limit (₹)', 'number', 'min="0"')}</div>
  <h4>Contact</h4><div class="row">${f('contact_person', 'Contact person')}${f('phone', 'Customer no. / phone')}${f('alt_phone', 'Second phone')}${f('email', 'Email', 'email')}</div>
  <h4>Delivery</h4><div class="row">${f('address', 'Address')}${f('city', 'City')}${f('pincode', 'Pincode', 'text', 'maxlength="6" inputmode="numeric"')}${f('area', 'Area or zone')}</div>
  <div class="row">${f('delivery_time', 'Deliver by', 'time')}${f('service_min', 'Minutes needed to unload', 'number', 'min="0"')}${f('delivery_notes', 'Delivery instructions (gate, floor, contact at site)')}</div>
  <div class="row">${f('map_location', 'Google location (link, place name or latitude, longitude)')}${f('lat', 'Latitude', 'number', 'step="any"')}${f('lng', 'Longitude', 'number', 'step="any"')}</div>
  <div class="row">${sel('brand_mode', 'Brand rule', [['auto', 'Learn from orders (recommended)'], ['open', 'Open to any brand: suggest better-margin brands'], ['fixed', 'Fixed brands: never suggest']])}</div>`;
  const fd = await dialog(c.name, html, { ok: 'Save' }); if (!fd) return;
  const body = {}; for (const [k, v] of fd) if (String(v).trim() !== String(c[k] ?? '').trim()) body[k] = v;
  if (!Object.keys(body).length) return toast('Nothing changed');
  await api('PATCH', '/api/customers/' + d.a, body); toast('Saved'); render();
};
}
