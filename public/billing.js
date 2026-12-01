/* Billing, autopilot and GST setup screens. Plugs into app.js through window.WMS_EXT. */
window.WMS_EXT = K => {
'use strict';
const { $, esc, api, toast, table, bd, bt, dt, opts, can, enhance, dialog, yes, ask, go, render, saveText, download, V, A, F, AFTER, M, MODULES, PARENT, IMPORTS, IMP_EX, IMP_HELP, CH, IN } = K;

const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr0 = n => '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN');
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const todayStr = () => new Date().toLocaleDateString('en-CA');
const monthStart = () => todayStr().slice(0, 8) + '01';
const dmy = d => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';
const RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];

/* amount in words, Indian style */
function words(n) {
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'], b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = x => x < 20 ? a[x] : b[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : '');
  const three = x => (x >= 100 ? a[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' : '') : '') + (x % 100 ? two(x % 100) : '');
  const rupees = Math.floor(Math.abs(n)), paise = Math.round((Math.abs(n) - rupees) * 100);
  if (!rupees && !paise) return 'Zero Rupees Only';
  const parts = [[Math.floor(rupees / 1e7), 'Crore'], [Math.floor(rupees / 1e5) % 100, 'Lakh'], [Math.floor(rupees / 1e3) % 100, 'Thousand'], [rupees % 1000, '']];
  let s = parts.filter(p => p[0]).map(p => (p[1] ? two(p[0]) + ' ' + p[1] : three(p[0]))).join(' ');
  s = (s || 'Zero') + ' Rupees';
  if (paise) s += ' and ' + two(paise) + ' Paise';
  return s + ' Only';
}

/* ---------- navigation ---------- */
MODULES.splice(1, 0, ['bill', 'Billing', [['inv_list', 'Invoices'], ['pay', 'Payments'], ['outst', 'Outstanding'], ['gstr', 'GST reports']]]);
const mod = id => MODULES.find(m => m[0] === id);
mod('out')[2].push(['plan', 'Delivery plan']);
mod('ctl')[2].splice(1, 0, ['autopilot', 'Autopilot']);
mod('set')[2].splice(1, 0, ['set_web', 'Website'], ['set_bill', 'Billing setup'], ['set_prices', 'Prices and tax'], ['set_cust', 'Customer details']);
Object.assign(PARENT, { invoice: 'inv_list', invnew: 'inv_list' });
IMPORTS.push(['price_list', 'Price list by customer type'], ['item_prices', 'Prices, HSN and GST (update items)'], ['customer_details', 'GSTIN, address and credit (update customers)']);
IMP_EX.customers = ['Hotel Sai Residency', '9876543210', 'Madhapur Hyderabad', 'Ravi', 'Hotel Sai Residency Madhapur', '16:00', '36ABCDE1234F1Z5', '500081', '15', '100000', 'Hyderabad', '36', 'HOTELS'];
IMP_EX.price_list = ['HOTELS', 'ALM', '780'];
IMP_HELP.price_list = 'One price per customer type and item. A customer whose type is set (the cust_type column on the customers sheet) is billed at this price. Import customers and items first. Importing again updates the price.';
IMP_EX.item_prices = ['', 'BROWN SUGAR', '17011490', '5', '60', '', ''];
IMP_EX.customer_details = ['ABR CAFE AND BAKERS PRIVATE LIMITED', '36ABCDE1234F1Z5', 'Niloufer, Hyderabad', '500004', '7799102072', 'Krishna', '16:00', '15', '100000', ''];
IMP_HELP.item_prices = 'Updates items that already exist. Match by sku or name. Only the columns you fill are changed.';
IMP_HELP.customer_details = 'Updates customers that already exist, matched by name. Only the columns you fill are changed.';

const stat = (v, l, cls = '') => `<div class="stat ${cls}"><b>${v}</b><span>${esc(l)}</span></div>`;
const link = (v, a, label, cls = 'btn g sm') => `<button class="${cls}" data-act="open" data-v="${v}" data-a="${a}">${esc(label)}</button>`;
const tileLink = (v, html) => `<button class="tilebtn" data-act="go" data-v="${v}">${html}</button>`;
const num = x => `<span class="num">${x}</span>`;
Object.assign(F, {});

/* ---------- dashboard strip ---------- */
const dash0 = V.dashboard;
V.dashboard = async () => {
  const html = await dash0(), s = await api('GET', '/api/billing/summary');
  const strip = `<div class="billstrip"><div class="stats">${stat(inr0(s.today), 'Sales today')}${stat(inr0(s.month), 'Sales this month')}${stat(inr0(s.outstanding), 'To collect')}${stat(inr0(s.overdue), 'Overdue', s.overdue > 0 ? 'bad' : '')}</div>
  ${s.pending || s.drafts || s.edocs_failed || s.web_pending || s.web_new ? `<div class="note">${s.web_pending ? `<button class="btn sm" data-act="go" data-v="set_web">${s.web_pending} website sign-up(s) waiting for approval</button> ` : ''}${s.web_new ? `<button class="btn g sm" data-act="go" data-v="orders">${s.web_new} new website order(s)</button> ` : ''}${s.pending ? `<button class="btn sm" data-act="go" data-v="autopilot">${s.pending} decision(s) waiting for you</button> ` : ''}${s.drafts ? `<button class="btn g sm" data-act="go" data-v="inv_list">${s.drafts} draft invoice(s)</button> ` : ''}${s.edocs_failed ? `<button class="btn g sm" data-act="go" data-v="inv_list">${s.edocs_failed} e-invoice or e-way bill problem(s)</button>` : ''}</div>` : ''}
  ${s.test_mode ? '<p class="muted">E-invoice and e-way bill are in test mode: numbers are samples. Switch to live in Setup, Billing setup, once the GSP details are entered.</p>' : ''}</div>`;
  const i = html.indexOf('</h2>');
  return i < 0 ? strip + html : html.slice(0, i + 5) + strip + html.slice(i + 5);
};

/* ---------- invoices list ---------- */
const einv = r => r.einv_status === 'done' ? bt('done', 'IRN') : r.einv_status === 'failed' ? bt('failed', 'IRN failed') : r.einv_status === 'pending' ? bt('pending', 'IRN pending') : r.einv_status === 'cancelled' ? bt('cancelled', 'IRN cancelled') : '';
const ewb = r => r.ewb_status === 'done' ? bt('done', 'E-way') : r.ewb_status === 'failed' ? bt('failed', 'E-way failed') : r.ewb_status === 'cancelled' ? bt('cancelled', 'E-way cancelled') : '';
const stBadge = r => r.status === 'issued' && r.kind !== 'credit' && r.balance <= 0.001 ? bt('paid', 'paid') : r.status === 'issued' ? bt('issued', 'issued') : bd(r.status);
const kindName = k => k === 'credit' ? 'Credit note' : k === 'debit' ? 'Debit note' : 'Invoice';
V.inv_list = async () => {
  const q = M.invq = M.invq || { status: '', kind: '', due: '' };
  const qs = Object.entries(q).filter(([, v]) => v).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  const list = await api('GET', '/api/invoices' + (qs ? '?' + qs : ''));
  return `<h2>Invoices</h2><div class="card"><div class="row">${can('operator') ? '<button class="btn" data-act="open" data-v="invnew" data-a="">New invoice</button>' : ''}
  <div><label for="iq_status">Show</label><select id="iq_status"><option value="">All</option><option value="draft" ${q.status === 'draft' ? 'selected' : ''}>Drafts</option><option value="issued" ${q.status === 'issued' ? 'selected' : ''}>Issued</option><option value="cancelled" ${q.status === 'cancelled' ? 'selected' : ''}>Cancelled</option></select></div>
  <div><label for="iq_kind">Type</label><select id="iq_kind"><option value="">All</option><option value="invoice" ${q.kind === 'invoice' ? 'selected' : ''}>Invoices</option><option value="credit" ${q.kind === 'credit' ? 'selected' : ''}>Credit notes</option></select></div>
  <div><label for="iq_due">Payment</label><select id="iq_due"><option value="">All</option><option value="1" ${q.due === '1' ? 'selected' : ''}>Overdue only</option></select></div>
  <button class="btn g" data-act="csv" data-path="/api/invoices?format=csv${qs ? '&' + qs : ''}" data-name="invoices.csv">Download CSV</button></div></div>
  <div class="card">${table([['Number', r => `<b>${esc(r.number || 'Draft')}</b>`], ['Date', r => esc(dmy(r.date))], ['Customer', r => esc(r.customer)], ['Type', r => esc(kindName(r.kind)) + (r.ref_number ? `<small class="muted"> of ${esc(r.ref_number)}</small>` : '')], ['Total', r => num(inr(r.total))], ['To pay', r => num(r.status === 'issued' && r.kind !== 'credit' ? inr(r.balance) : '')], ['Status', r => stBadge(r) + (r.hold_reason && r.status === 'draft' ? ' ' + bt('pending', 'needs a check') : '')], ['Govt', r => einv(r) + ' ' + ewb(r)]], list, r => `class="link" data-act="open" data-v="invoice" data-a="${r.id}"`, 'No invoices yet. Create one, or dispatch an order and autopilot will draft it.')}</div>`;
};

/* ---------- invoice editor ---------- */
const GST_OPTS = (sel, def) => RATES.map(r => `<option value="${r}" ${String(r) === String(sel ?? def) ? 'selected' : ''}>${r}%</option>`).join('');
function lineRow(l, def) {
  l = l || {};
  return `<tr class="il" data-item="${esc(l.item_id || '')}"><td><input class="l-desc" list="itemlist" value="${esc(l.description || '')}" placeholder="Type an item name" autocomplete="off"></td><td><input class="l-hsn short" value="${esc(l.hsn || '')}" placeholder="HSN" inputmode="numeric"></td>
  <td><input class="l-qty short" type="number" min="0" step="any" value="${esc(l.qty ?? '')}"></td><td><input class="l-unit tiny" value="${esc(l.unit || '')}"></td><td><input class="l-rate short" type="number" min="0" step="any" value="${esc(l.rate ?? '')}"></td>
  <td><input class="l-disc tiny" type="number" min="0" max="100" step="any" value="${esc(l.discount_pct || '')}"></td><td><select class="l-gst">${GST_OPTS(l.gst_rate, def)}</select></td><td class="num l-amt"></td><td><button type="button" class="btn g sm" data-act="rmline" title="Remove line">×</button></td></tr>`;
}
function recalc() {
  let taxable = 0, tax = 0;
  document.querySelectorAll('tr.il').forEach(tr => {
    const q = +tr.querySelector('.l-qty').value || 0, r = +tr.querySelector('.l-rate').value || 0, d = +tr.querySelector('.l-disc').value || 0, g = +tr.querySelector('.l-gst').value || 0;
    const t = r2(q * r * (1 - d / 100)); taxable += t; tax += t * g / 100;
    tr.querySelector('.l-amt').textContent = t ? inr(t) : '';
  });
  const raw = taxable + tax, el = $('#invtot'); if (el) el.innerHTML = `Taxable ${inr(taxable)} &nbsp; GST ${inr(tax)} &nbsp; <b>Total ${inr(Math.round(raw))}</b>`;
}
V.invnew = async id => {
  const [cu, it, rd] = await Promise.all([api('GET', '/api/customers'), api('GET', '/api/items'), api('GET', '/api/billing/readiness')]);
  M.itemsByName = new Map(it.map(i => [i.name.toLowerCase(), i]));
  const inv = id ? await api('GET', '/api/invoices/' + id) : null;
  if (inv && inv.status !== 'draft') return `<div class="note">This invoice is already issued and cannot be edited. Use a credit note to correct it.</div>`;
  const lines = inv ? inv.lines : [{}, {}, {}];
  return `<p class="noprint"><button class="btn g sm" data-act="back">Back</button></p><h2>${inv ? 'Edit draft invoice' : 'New invoice'}</h2>
  <datalist id="itemlist">${it.map(i => `<option value="${esc(i.name)}"></option>`).join('')}</datalist>
  <form data-form="invsave" data-id="${inv ? inv.id : ''}" class="card"><div class="row"><div><label for="inv_cu">Customer</label><select id="inv_cu" name="customer_id" required>${opts(cu, 'id', 'name', 'Choose a customer').replace(`value="${inv ? inv.customer_id : '-'}"`, `value="${inv ? inv.customer_id : '-'}" selected`)}</select></div>
  <div><label for="inv_dt">Date</label><input id="inv_dt" name="date" type="date" value="${esc(inv ? inv.date : todayStr())}"></div><div class="grow"><label for="inv_note">Note (optional)</label><input id="inv_note" name="note" value="${esc(inv ? inv.note || '' : '')}" maxlength="300"></div></div>
  <div class="tw sub"><table class="lines"><tr><th>Item</th><th>HSN</th><th>Qty</th><th>Unit</th><th>Rate</th><th>Disc %</th><th>GST</th><th>Amount</th><th></th></tr><tbody id="invlines">${lines.map(l => lineRow(l, rd.default_gst_rate)).join('')}</tbody></table></div>
  <p><button type="button" class="btn g sm" data-act="addline" data-def="${rd.default_gst_rate}">Add line</button> <span class="muted">Rates fill in from the last price to this customer, or the list price. GST tax is added on top.</span></p>
  <p id="invtot" class="invtot"></p><div class="row"><button class="btn">Save draft</button><button type="button" class="btn g" data-act="invsaveissue">Save and issue</button></div></form>`;
};
AFTER.invnew = async () => recalc();
async function linesFromForm() {
  const rows = [...document.querySelectorAll('tr.il')].map(tr => ({ item_id: tr.dataset.item || undefined, description: tr.querySelector('.l-desc').value.trim(), hsn: tr.querySelector('.l-hsn').value.trim(), qty: tr.querySelector('.l-qty').value, unit: tr.querySelector('.l-unit').value.trim() || undefined, rate: tr.querySelector('.l-rate').value, discount_pct: tr.querySelector('.l-disc').value || 0, gst_rate: tr.querySelector('.l-gst').value })).filter(l => l.description || l.qty);
  if (!rows.length) throw new Error('Add at least one line');
  return rows;
}
async function saveInvoice() {
  const f = $('form[data-form=invsave]'), fd = new FormData(f), id = f.dataset.id;
  const body = { customer_id: fd.get('customer_id'), date: fd.get('date'), note: fd.get('note'), lines: await linesFromForm() };
  if (!body.customer_id) throw new Error('Choose a customer');
  if (id) { await api('PUT', '/api/invoices/' + id, body); return +id; }
  return (await api('POST', '/api/invoices', body)).id;
}
F.invsave = async () => { const id = await saveInvoice(); toast('Draft saved'); go('invoice', id); };
/* ---------- brand suggestion at order punch ---------- */
const brandBox = async (form, i) => {
  const rows = form.querySelectorAll('.lines .row'), row = rows[i]; if (!row) return;
  const cu = form.querySelector('[name=customer_id]').value, item = row.querySelector('select').value, qty = row.querySelector('input').value || 1, key = `${cu}|${item}|${qty}`;
  const old = row.nextElementSibling && row.nextElementSibling.classList.contains('sugg') ? row.nextElementSibling : null;
  if (old && old.dataset.key === key) return; /* nothing changed: keep the box, so a click on its button is not lost */
  if (old) old.remove();
  if (!cu || !item) return;
  let s; try { s = await api('GET', `/api/suggest-brand?customer_id=${cu}&item_id=${item}&qty=${qty}`); } catch (x) { return; }
  if (!s.suggest || row.querySelector('select').value !== item) return;
  const nums = o => o.margin_pct !== undefined ? `<small class="muted">Margin ${o.margin_pct}% against ${s.current.margin_pct}% now (+${inr(o.gain)} a unit)</small>` : '';
  const d = document.createElement('div'); d.className = 'sugg'; d.dataset.i = i; d.dataset.cu = cu; d.dataset.cur = item; d.dataset.key = key;
  d.innerHTML = `<b>${esc(s.message)}</b> <small class="muted">${esc(s.why)}</small>${s.options.map(o => `<div class="sopt"><span>${esc(o.name)} <small class="muted">${o.stock} in stock${o.enough ? '' : ', not enough for this order'}</small>${nums(o)}</span><button type="button" class="btn sm" data-act="brandswap" data-i="${i}" data-item="${o.item_id}">Offer ${esc(o.brand)}</button></div>`).join('')}<p class="srow"><button type="button" class="btn g sm" data-act="brandno" data-i="${i}">Customer said no, keep ${esc(s.current.brand)}</button> <button type="button" class="btn g sm" data-act="brandfix" data-i="${i}">Customer takes only ${esc(s.current.brand)}</button></p>`;
  row.after(d);
};
const boxOf = d => document.querySelector(`form[data-form="order"] .sugg[data-i="${d.i}"]`);
const brandAns = async (d, answer) => {
  const box = boxOf(d); if (!box) return;
  try { await api('POST', '/api/brand-feedback', { customer_id: +box.dataset.cu, item_id: +box.dataset.cur, answer }); } catch (x) { return toast(x.message, true); }
  box.remove(); toast(answer === 'fixed' ? 'Noted. No more suggestions for this customer and product.' : 'Noted');
};
A.brandswap = async d => {
  const box = boxOf(d); if (!box) return; const row = box.closest('form').querySelectorAll('.lines .row')[+d.i];
  try { await api('POST', '/api/brand-feedback', { customer_id: +box.dataset.cu, item_id: +box.dataset.cur, answer: 'accepted' }); } catch (x) { return toast(x.message, true); }
  row.querySelector('select').value = d.item; box.remove(); toast('Switched. The customer will be offered this brand again next time.');
};
A.brandno = d => brandAns(d, 'declined');
A.brandfix = d => brandAns(d, 'fixed');

CH.push(async e => {
  const f = e.target.closest && e.target.closest('form[data-form="order"]'); if (!f) return;
  if (e.target.name === 'customer_id') { f.querySelectorAll('.sugg').forEach(x => x.remove()); f.querySelectorAll('.lines .row').forEach((_, i) => brandBox(f, i)); }
  else if (/^(item|qty)\d+$/.test(e.target.name)) brandBox(f, +e.target.name.replace(/\D+/g, ''));
});

CH.push(async e => {
  if (e.target.id === 'iq_status') { M.invq.status = e.target.value; render(); }
  if (e.target.id === 'iq_kind') { M.invq.kind = e.target.value; render(); }
  if (e.target.id === 'iq_due') { M.invq.due = e.target.value; render(); }
  if (e.target.classList.contains('l-desc')) {
    const tr = e.target.closest('tr'), it = M.itemsByName && M.itemsByName.get(e.target.value.trim().toLowerCase());
    if (!it) { tr.dataset.item = ''; return; }
    tr.dataset.item = it.id; tr.querySelector('.l-unit').value = it.unit; tr.querySelector('.l-hsn').value = it.hsn || ''; if (it.gst_rate !== null) tr.querySelector('.l-gst').value = it.gst_rate;
    const cu = $('#inv_cu').value, p = await api('GET', `/api/price?item_id=${it.id}&customer_id=${cu || 0}`);
    tr.querySelector('.l-rate').value = p.rate || ''; tr.querySelector('.l-disc').value = p.discount_pct || ''; if (!tr.querySelector('.l-qty').value) tr.querySelector('.l-qty').value = 1;
    if (!p.rate) toast(`${it.name} has no price yet. Enter the rate, or set prices in Setup, Prices and tax.`, true);
    recalc();
  }
  if (e.target.classList.contains('l-gst')) recalc();
  if (e.target.matches('input[data-item][data-f], select[data-item][data-f]')) {
    const el = e.target, body = { [el.dataset.f]: el.value };
    try { await api('PATCH', '/api/items/' + el.dataset.item, body); el.classList.add('saved'); setTimeout(() => el.classList.remove('saved'), 1200); }
    catch (x) { toast(x.message, true); el.classList.add('badval'); }
  }
});
IN.push(e => { if (e.target.closest('tr.il')) recalc(); });
Object.assign(A, {
  addline: d => { $('#invlines').insertAdjacentHTML('beforeend', lineRow({}, d.def)); },
  rmline: d => { const rows = document.querySelectorAll('tr.il'); if (rows.length > 1) { document.activeElement.closest('tr').remove(); recalc(); } },
  invsaveissue: async () => { const id = await saveInvoice(); await A.invissue({ a: id }); }
});

/* ---------- invoice view / print ---------- */
/* ---------- the printed tax invoice (same layout as the client's existing invoice) ---------- */
const STATES = { '01': 'JAMMU AND KASHMIR', '02': 'HIMACHAL PRADESH', '03': 'PUNJAB', '04': 'CHANDIGARH', '05': 'UTTARAKHAND', '06': 'HARYANA', '07': 'DELHI', '08': 'RAJASTHAN', '09': 'UTTAR PRADESH', '10': 'BIHAR', '11': 'SIKKIM', '12': 'ARUNACHAL PRADESH', '13': 'NAGALAND', '14': 'MANIPUR', '15': 'MIZORAM', '16': 'TRIPURA', '17': 'MEGHALAYA', '18': 'ASSAM', '19': 'WEST BENGAL', '20': 'JHARKHAND', '21': 'ODISHA', '22': 'CHHATTISGARH', '23': 'MADHYA PRADESH', '24': 'GUJARAT', '26': 'DADRA AND NAGAR HAVELI AND DAMAN AND DIU', '27': 'MAHARASHTRA', '29': 'KARNATAKA', '30': 'GOA', '31': 'LAKSHADWEEP', '32': 'KERALA', '33': 'TAMIL NADU', '34': 'PUDUCHERRY', '35': 'ANDAMAN AND NICOBAR ISLANDS', '36': 'TELANGANA', '37': 'ANDHRA PRADESH', '38': 'LADAKH', '97': 'OTHER TERRITORY' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = (iso, day) => { const t = iso ? new Date(iso) : null; if (!t || isNaN(t)) { const p = String(day || '').slice(0, 10).split('-'); return p.length === 3 ? `${p[2]}-${MON[+p[1] - 1]}-${p[0]}` : ''; } const z = n => String(n).padStart(2, '0'); return `${z(t.getDate())}-${MON[t.getMonth()]}-${t.getFullYear()} ${z(t.getHours())}:${z(t.getMinutes())}`; };
const kvr = (l, v) => `<tr><td class="k">${l}</td><td class="c">:</td><td>${v}</td></tr>`;
function taxHead(d, c, title) {
  const cs = STATES[c.state_code] || '', ps = STATES[d.place_of_supply] || STATES[d.state_code] || '', isNote = d.kind !== 'invoice';
  return `<div class="tx-title">${title}</div><div class="tx-head"><div class="tx-l">
    <table class="tx-kv">${kvr('BILL FROM', `<b>${esc((c.name || '').toUpperCase())}</b>`)}${kvr('Address', esc(c.address || ''))}${kvr('State', `${esc(cs)} &nbsp; Country : INDIA`)}${kvr('City', `${esc(c.city || '')} &nbsp; Pincode : ${esc(c.pincode || '')}`)}${kvr('GSTIN', `${esc(c.gstin || '')} &nbsp; MOB NO : ${esc(c.phone || '')}`)}</table>
    <div class="tx-rule"></div>
    <table class="tx-kv">${kvr('BILL TO', `<b>${esc((d.customer || '').toUpperCase())}</b>`)}${kvr('Address', esc(d.address || ''))}${kvr('State', `${esc(ps)} &nbsp; Country : INDIA`)}${kvr('City', `${esc(d.city || '')} &nbsp; Pincode : ${esc(d.pincode || '')}`)}${kvr('GSTIN', `${esc(d.gstin || 'UNREGISTERED')} &nbsp; MOB NO : ${esc(d.phone || '')}`)}</table></div>
    <div class="tx-r"><div class="tx-sub">INVOICE DETAILS</div><table class="tx-kv">${kvr(isNote ? 'NOTE NO' : 'INVOICE NO', esc(d.number || 'Not issued'))}${kvr('INVOICE DATE &amp; TIME', esc(longDate(d.issued_at, d.date)))}${kvr('USER ID', esc(d.created_by || ''))}${kvr('POS NO', esc(c.pos_no || ''))}${kvr('REFERENCE NO', esc(isNote && d.ref_invoice_id ? (d.notes[0] || {}).number || '' : d.order ? d.order.number : ''))}</table><div class="tx-sub u">REMARKS :</div><div class="tx-rem">${esc(d.note || '')}</div></div></div>`;
}
function taxDoc(d, c, title) {
  const inter = d.supply === 'inter', f2 = num2, up = s => esc(String(s || '').toUpperCase());
  const byRate = {}; for (const l of d.lines) { const r = byRate[l.gst_rate] = byRate[l.gst_rate] || { taxable: 0, cgst: 0, sgst: 0, igst: 0 }; r.taxable += l.taxable; r.cgst += l.cgst; r.sgst += l.sgst; r.igst += l.igst; }
  const qty = d.lines.reduce((s, l) => s + Number(l.qty), 0), gross = d.lines.reduce((s, l) => s + l.taxable, 0);
  const modes = {}; for (const x of d.payments) modes[x.mode] = (modes[x.mode] || 0) + x.amount;
  const pay = Object.entries(modes).map(([m, a]) => [m.toUpperCase(), a]); if (d.kind !== 'credit' && d.balance > 0.004) pay.push([d.pay_mode === 'cod' ? 'COD' : 'CREDIT', d.balance]); if (!pay.length) pay.push([d.pay_mode === 'cod' ? 'COD' : 'CREDIT', d.total]);
  const terms = String(c.terms || '').split('\n').map(s => s.trim()).filter(Boolean), t1 = terms.slice(0, 2), t2 = terms.slice(2), li = (arr, from) => arr.map((t, i) => `<li value="${from + i}">${esc(t)}</li>`).join('');
  const bank = [['Bank Name:', c.bank_name], ['Branch Name:', c.bank_branch], ['Bank Account No:', c.bank_account], ['IFSC Code:', c.bank_ifsc]];
  const hasBank = bank.some(x => x[1]) || c.bank;
  const irn = d.irn || d.ewb_no ? `<table class="tx-irn"><tr><td class="qr">${d.irn ? window.Labels.qrSvg(d.qr || d.irn) : ''}</td><td>${d.irn ? `<p><b>IRN : </b>${esc(d.irn)}</p>` : ''}${d.ewb_no ? `<p><b>E-Way Bill No : </b>${esc(d.ewb_no)}</p>` : ''}${d.irn ? `<p><b>Ack No. : </b>${esc(d.ack_no || '')}</p><p><b>Ack Date : </b>${esc(String(d.ack_date || '').replace(' ', 'T'))}</p><p class="it">e-Invoicing detail(s) generated from the Government's e-invoicing system.</p>` : ''}</td></tr></table>` : '';
  return `<div class="taxdoc${d.status === 'cancelled' ? ' void' : ''}">${d.test_mode && d.status !== 'draft' && d.einv_status === 'done' ? '<div class="wm">TEST MODE: NOT A REAL E-INVOICE</div>' : ''}${d.status === 'cancelled' ? '<div class="wm">CANCELLED</div>' : ''}
  <section class="pg">${taxHead(d, c, title)}
  <table class="tx-items"><thead><tr><th class="s">SNO</th><th class="n">Sku Long Name</th><th>HSN Code</th><th class="r">Qty</th><th>UOM</th><th class="r">Price</th><th class="r">Disc %</th><th class="r">Gross Amt</th><th class="r">GST %</th></tr></thead><tbody>${d.lines.map((l, i) => `<tr><td class="s">${i + 1}</td><td class="n">${esc(l.description)}</td><td>${esc(l.hsn || '')}</td><td class="r">${f2(l.qty)}</td><td>${up(l.unit)}</td><td class="r">${f2(l.rate)}</td><td class="r">${f2(l.discount_pct || 0)}</td><td class="r">${f2(l.taxable)}</td><td class="r">${f2(l.gst_rate)}</td></tr>`).join('')}<tr class="tot"><td></td><td class="n">Total :</td><td></td><td class="r">${f2(qty)}</td><td></td><td></td><td></td><td class="r">${f2(gross)}</td><td></td></tr></tbody></table>
  <p class="tx-words">Rupees in Word - ${esc(words(d.total).toUpperCase())}</p>
  <div class="tx-sum"><div class="tx-sl"><table class="tx-tax"><thead><tr><th>Tax Per</th><th>Taxable Amt</th><th>IGST Val</th><th>CGST Val</th><th>SGST Val</th></tr></thead><tbody>${Object.entries(byRate).map(([k, v]) => `<tr><td>${f2(k)} %</td><td>${f2(v.taxable)}</td><td>${f2(v.igst)}</td><td>${f2(v.cgst)}</td><td>${f2(v.sgst)}</td></tr>`).join('')}</tbody></table>
  ${hasBank ? `<table class="tx-bank">${hasBank && !bank.some(x => x[1]) ? `<tr><td colspan="2">${esc(c.bank)}</td></tr>` : bank.map(x => `<tr><td class="k">${x[0]}</td><td>${esc(x[1] || '')}</td></tr>`).join('')}</table>` : ''}</div>
  <div class="tx-sr"><table class="tx-chg"><tr><td>Freight Charges:</td><td>0.00</td></tr><tr><td>Labour Charges:</td><td>0.00</td></tr><tr><td>TCS Perc:</td><td>0.00</td></tr><tr><td>Other Charges:</td><td>0.00</td></tr><tr><td>Cash Discount:</td><td>0.00</td></tr><tr><td>Tax Value:</td><td>${f2(d.cgst + d.sgst + d.igst)}</td></tr><tr><td>Round Off:</td><td>${f2(d.round_off)}</td></tr><tr class="net"><td>Net Total:</td><td>${f2(d.total)}</td></tr></table>
  <table class="tx-pay"><thead><tr><th>PaymentMode</th><th>Amount</th></tr></thead><tbody>${pay.map(x => `<tr><td>${esc(x[0])}</td><td>${f2(x[1])}</td></tr>`).join('')}</tbody></table></div></div>
  ${irn}
  <p class="tx-cert">${esc(c.certify || '')}</p>
  ${terms.length ? `<h4 class="tx-th">Terms and Conditions:</h4><ol class="tx-terms">${li(t1, 1)}</ol>` : ''}
  <div class="pgno">Page 1 of 2</div></section>
  <section class="pg p2">${taxHead(d, c, title)}${t2.length ? `<ol class="tx-terms">${li(t2, 3)}</ol>` : ''}
  <div class="tx-sig"><div>Customer<br>Signature and Stamp</div><div>${esc(c.name)}<br>Signature and Stamp</div></div><div class="pgno">Page 2 of 2</div></section></div>`;
}
V.invoice = async id => {
  const d = await api('GET', '/api/invoices/' + id), c = d.company, isNote = d.kind !== 'invoice', title = d.status === 'draft' ? 'DRAFT' : isNote ? (d.kind === 'credit' ? 'CREDIT NOTE' : 'DEBIT NOTE') : 'TAX INVOICE';
  const byRate = {}; for (const l of d.lines) { const r = byRate[l.gst_rate] = byRate[l.gst_rate] || { taxable: 0, cgst: 0, sgst: 0, igst: 0 }; r.taxable += l.taxable; r.cgst += l.cgst; r.sgst += l.sgst; r.igst += l.igst; }
  const inter = d.supply === 'inter', canOp = can('operator'), canMg = can('manager');
  const actions = [];
  if (d.status === 'draft') { if (canOp) actions.push(`<button class="btn" data-act="invissue" data-a="${d.id}">Issue invoice</button>`, `<button class="btn g" data-act="invedit" data-a="${d.id}">Edit</button>`, `<button class="btn d" data-act="invdel" data-a="${d.id}">Delete draft</button>`); }
  else {
    actions.push('<button class="btn" data-act="print">Print</button>');
    if (d.phone) actions.push(`<button class="btn g" data-act="invwa" data-a="${d.id}">Send on WhatsApp</button>`);
    if (d.status === 'issued' && d.kind !== 'credit' && d.balance > 0.001 && canMg) actions.push(`<button class="btn g" data-act="invpay" data-a="${d.id}">Record payment</button>`);
    if (d.status === 'issued' && d.kind === 'invoice' && canMg) actions.push(`<button class="btn g" data-act="invnote" data-a="${d.id}">Credit note</button>`);
    if (d.status === 'issued' && !d.ewb_no && d.kind !== 'credit' && canOp) actions.push(`<button class="btn g" data-act="invewb" data-a="${d.id}">${d.needs_ewb ? 'Create e-way bill' : 'E-way bill (optional)'}</button>`);
    if (d.status === 'issued' && d.einv_status !== 'done' && d.einv_status !== 'na' && canMg) actions.push(`<button class="btn g" data-act="invretry" data-a="${d.id}">Retry e-invoice</button>`);
    if (d.status === 'issued' && canMg && !d.paid) actions.push(`<button class="btn d" data-act="invcancel" data-a="${d.id}">Cancel</button>`);
  }
  const govt = d.status === 'draft' ? '' : `<div class="card noprint"><h3>Government filing</h3><div class="row"><div><b>E-invoice</b><br>${d.einv_status === 'na' ? (d.needs_einvoice ? 'Required' : 'Not required for this customer') : einv(d)}${d.einv_error ? `<p class="muted">${esc(d.einv_error)}</p>` : ''}</div>
  <div><b>E-way bill</b><br>${d.ewb_no ? `${esc(d.ewb_no)}<br><small class="muted">valid until ${esc(d.ewb_valid || '')}</small>` : d.needs_ewb ? bt('pending', 'needed for this value') : 'Not needed at this value'}${d.ewb_error ? `<p class="muted">${esc(d.ewb_error)}</p>` : ''}</div>
  ${d.test_mode ? '<div class="grow"><span class="b s-pending">TEST MODE</span> <span class="muted">Numbers are samples and are not registered with the government.</span></div>' : ''}</div></div>`;
  return `<p class="noprint"><button class="btn g sm" data-act="back">Back</button></p><div class="noprint invbar"><h2>${esc(d.number || 'Draft invoice')} ${stBadge(d)}</h2><div class="row">${actions.join('')}</div></div>
  ${d.problems.length ? `<div class="note noprint"><b>Before this can be issued:</b><ul>${d.problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>` : ''}${d.hold_reason && d.status === 'draft' ? `<div class="note noprint"><b>Autopilot wants a person to check this:</b> ${esc(d.hold_reason)}</div>` : ''}${govt}
  ${taxDoc(d, c, title === 'DRAFT' ? 'DRAFT INVOICE' : title)}
  ${d.payments.length ? `<div class="card noprint"><h3>Payments</h3>${table([['Date', r => esc(dmy(r.date))], ['Amount', r => num(inr(r.amount))], ['Mode', r => esc(r.mode)], ['Reference', r => esc(r.ref || '')]], d.payments)}</div>` : ''}
  ${d.notes.length ? `<div class="card noprint"><h3>Credit notes on this invoice</h3>${table([['Number', r => `<b>${esc(r.number)}</b>`], ['Date', r => esc(dmy(r.date))], ['Total', r => num(inr(r.total))], ['Status', r => bd(r.status)]], d.notes, r => `class="link" data-act="open" data-v="invoice" data-a="${r.id}"`)}</div>` : ''}`;
};
const num2 = n => Number(n || 0).toFixed(2);
const vehicleFields = d => `<div class="row"><div><label>Vehicle number</label><input name="vehicle_no" value="${esc(d.vehicle_no || '')}" placeholder="TS09AB1234"></div><div><label>Distance (km)</label><input name="distance_km" type="number" min="1" value="${d.distance_km || 15}"></div><div><label>Transporter ID (optional)</label><input name="transporter_id" value="${esc(d.transporter_id || '')}" maxlength="15"></div></div><p class="muted">Leave the vehicle empty only if a transporter will add it later.</p>`;
Object.assign(A, {
  invedit: d => go('invnew', d.a),
  invdel: async d => { if (await yes('Delete this draft?', { ok: 'Delete', danger: true })) { await api('POST', `/api/invoices/${d.a}/cancel`, {}); toast('Draft deleted'); go('inv_list', null, false); } },
  invissue: async d => {
    const inv = await api('GET', '/api/invoices/' + d.a);
    if (inv.problems.length) { await dialog('Not ready yet', `<p>Fix these first:</p><ul>${inv.problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`, { ok: 'OK', cancel: 'Close' }); return go('invoice', inv.id); }
    const fd = await dialog('Issue this invoice?', `<p>Total <b>${inr(inv.total)}</b> for ${esc(inv.customer)}. Once issued it gets its number${inv.needs_einvoice ? ' and an e-invoice (IRN)' : ''} and cannot be edited. Mistakes are corrected with a credit note.</p>${inv.needs_ewb ? '<h4>E-way bill (value above the limit)</h4>' + vehicleFields(inv) : ''}`, { ok: 'Issue invoice' });
    if (!fd) return;
    const r = await api('POST', `/api/invoices/${d.a}/issue`, inv.needs_ewb ? { vehicle_no: fd.get('vehicle_no'), distance_km: fd.get('distance_km'), transporter_id: fd.get('transporter_id') } : {});
    toast(`${r.number} issued${r.einvoice ? ', e-invoice created' : ''}${r.ewb ? ', e-way bill created' : ''}`);
    if (r.warnings.length) toast(r.warnings.join(' '), true);
    go('invoice', d.a, false);
  },
  invcancel: async d => { const reason = await ask('Reason for cancelling', { min: 3, ok: 'Cancel invoice', cancel: 'Keep it', danger: true }); if (!reason) return; await api('POST', `/api/invoices/${d.a}/cancel`, { reason }); toast('Cancelled'); render(); },
  invretry: async d => { await api('POST', `/api/invoices/${d.a}/einvoice`, {}); toast('E-invoice created'); render(); },
  invewb: async d => {
    const inv = await api('GET', '/api/invoices/' + d.a), fd = await dialog('Create e-way bill', vehicleFields(inv), { ok: 'Create' }); if (!fd) return;
    const r = await api('POST', `/api/invoices/${d.a}/ewb`, { vehicle_no: fd.get('vehicle_no'), distance_km: fd.get('distance_km'), transporter_id: fd.get('transporter_id') }); toast('E-way bill ' + r.ewb_no); render();
  },
  invpay: async d => {
    const inv = await api('GET', '/api/invoices/' + d.a), fd = await dialog('Record payment', `<div class="row"><div><label>Amount</label><input name="amount" type="number" step="0.01" min="0.01" max="${inv.balance}" value="${inv.balance}" required></div><div><label>Date</label><input name="date" type="date" value="${todayStr()}"></div><div><label>Mode</label><select name="mode"><option value="bank">Bank transfer</option><option value="upi">UPI</option><option value="cash">Cash</option><option value="cheque">Cheque</option></select></div><div><label>Reference</label><input name="ref" maxlength="60"></div></div>`, { ok: 'Save payment' }); if (!fd) return;
    await api('POST', '/api/payments', { customer_id: inv.customer_id, invoice_id: inv.id, amount: fd.get('amount'), date: fd.get('date'), mode: fd.get('mode'), ref: fd.get('ref') }); toast('Payment saved'); render();
  },
  invnote: async d => {
    const inv = await api('GET', '/api/invoices/' + d.a);
    const fd = await dialog('Credit note', `<p>Enter the quantity being returned or credited for each line.</p>${inv.lines.map(l => `<div class="row"><div class="grow"><label>${esc(l.description)} (sold ${l.qty} ${esc(l.unit || '')})</label></div><div><input name="q_${l.id}" type="number" min="0" max="${l.qty}" step="any" placeholder="0"></div></div>`).join('')}<label>Reason</label><input name="reason" required minlength="3" maxlength="200" placeholder="Damaged, wrong item, price correction">`, { ok: 'Create credit note' }); if (!fd) return;
    const lines = inv.lines.map(l => ({ line_id: l.id, qty: Number(fd.get('q_' + l.id)) })).filter(l => l.qty > 0);
    if (!lines.length) return toast('Enter a quantity for at least one line', true);
    const r = await api('POST', `/api/invoices/${d.a}/credit-note`, { lines, reason: fd.get('reason') }); toast(r.number + ' created'); go('invoice', r.id);
  },
  invwa: async d => { const inv = await api('GET', '/api/invoices/' + d.a), ph = String(inv.phone || '').replace(/\D/g, '').slice(-10); window.open(`https://wa.me/91${ph}?text=${encodeURIComponent(`Hello, invoice ${inv.number} dated ${dmy(inv.date)} for ${inr(inv.total)} from ${inv.company.name}. Balance to pay: ${inr(inv.balance)}. Thank you.`)}`, '_blank', 'noopener'); }
});

/* ---------- payments ---------- */
V.pay = async () => {
  const [cu, ps] = await Promise.all([api('GET', '/api/customers'), api('GET', '/api/payments')]);
  return `<h2>Payments</h2>${can('manager') ? `<form class="card" data-form="paysave"><h3>Record a payment</h3><div class="row"><div><label for="pc">Customer</label><select id="pc" name="customer_id" required>${opts(cu, 'id', 'name', 'Choose a customer')}</select></div><div><label for="pa">Amount (₹)</label><input id="pa" name="amount" type="number" step="0.01" min="0.01" required></div><div><label for="pd">Date</label><input id="pd" name="date" type="date" value="${todayStr()}"></div><div><label for="pm">Mode</label><select id="pm" name="mode"><option value="bank">Bank transfer</option><option value="upi">UPI</option><option value="cash">Cash</option><option value="cheque">Cheque</option></select></div><div><label for="pr">Reference</label><input id="pr" name="ref" maxlength="60"></div><button class="btn">Save payment</button></div><p class="muted">The money clears the customer's oldest unpaid invoices first. Anything extra is kept as an advance.</p></form>` : ''}
  <div class="card"><h3>Recent payments</h3>${table([['Date', r => esc(dmy(r.date))], ['Customer', r => esc(r.customer)], ['Invoice', r => esc(r.invoice || (r.mode === 'credit_note' ? 'Credit left' : 'Advance'))], ['Amount', r => num(inr(r.amount))], ['Mode', r => esc(r.mode.replace('_', ' '))], ['Reference', r => esc(r.ref || '')]], ps, null, 'No payments recorded yet.')}</div>`;
};
F.paysave = async fd => { const r = await api('POST', '/api/payments', Object.fromEntries(fd)); toast(r.applied.map(a => `${inr(a.amount)} to ${a.invoice}`).join(', ') + (r.advance ? `, ${inr(r.advance)} kept as advance` : '')); if (M.paycust) M.paycust = null; render(); };
AFTER.pay = async () => { if (M.paycust && $('#pc')) { $('#pc').value = M.paycust; } };

/* ---------- outstanding ---------- */
V.outst = async () => {
  const rows = await api('GET', '/api/outstanding'), tot = k => rows.reduce((s, r) => s + r[k], 0);
  return `<h2>Outstanding</h2><div class="stats">${stat(inr0(tot('balance')), 'To collect')}${stat(inr0(tot('overdue')), 'Overdue', tot('overdue') > 0 ? 'bad' : '')}${stat(rows.filter(r => r.overdue > 0).length, 'Customers overdue')}${stat(inr0(tot('advance')), 'Advances held')}</div>
  <div class="card"><p class="noprint"><button class="btn g sm" data-act="csv" data-path="/api/outstanding?format=csv" data-name="outstanding.csv">Download CSV</button></p>${table([['Customer', r => `<b>${esc(r.name)}</b>`], ['Billed', r => num(inr0(r.billed))], ['Paid', r => num(inr0(r.paid))], ['Balance', r => num(inr0(r.balance))], ['Overdue', r => num(r.overdue ? `<span class="bad">${inr0(r.overdue)}</span>` : '-')], ['Up to 30 days late', r => num(r.d30 ? inr0(r.d30) : '')], ['31 to 60', r => num(r.d60 ? inr0(r.d60) : '')], ['Over 60', r => num(r.d90 ? inr0(r.d90) : '')], ['Oldest due', r => esc(dmy(r.oldest_due))], ['', r => `<span class="noprint">${can('manager') ? `<button class="btn g sm" data-act="paycust" data-a="${r.id}">Pay</button> ` : ''}${r.phone && r.balance > 0 ? `<button class="btn g sm" data-act="remind" data-a="${r.id}">Remind</button>` : ''}</span>`]], rows, null, 'Nothing outstanding. Issued invoices appear here until they are paid.')}</div>`;
};
Object.assign(A, {
  paycust: d => { M.paycust = d.a; go('pay'); },
  remind: async d => {
    const r = (await api('GET', '/api/outstanding')).find(x => x.id === +d.a), ph = String(r.phone || '').replace(/\D/g, '').slice(-10), co = (await api('GET', '/api/me')).company;
    const who = r.contact_person && r.contact_person !== '-' ? r.contact_person : 'Sir/Madam';
    window.open(`https://wa.me/91${ph}?text=${encodeURIComponent(`Hello ${who}, a gentle reminder from ${co}: ${inr0(r.overdue || r.balance)} is ${r.overdue ? 'overdue' : 'due'} on your account. Please arrange the payment. Thank you.`)}`, '_blank', 'noopener');
  }
});

/* ---------- GST reports ---------- */
V.gstr = async () => {
  const q = M.gq = M.gq || { from: monthStart(), to: todayStr() }, g = await api('GET', `/api/gst-report?from=${q.from}&to=${q.to}`);
  return `<h2>GST reports</h2><form class="card" data-form="gstq"><div class="row"><div><label for="gf">From</label><input id="gf" name="from" type="date" value="${esc(q.from)}"></div><div><label for="gt">To</label><input id="gt" name="to" type="date" value="${esc(q.to)}"></div><button class="btn">Show</button><button type="button" class="btn g" data-act="csv" data-path="/api/gst-report?format=csv&from=${q.from}&to=${q.to}" data-name="sales-register.csv">Download sales register</button></div></form>
  <div class="stats">${stat(g.count, 'Documents')}${stat(inr0(g.taxable), 'Taxable sales')}${stat(inr0(g.cgst + g.sgst + g.igst), 'GST collected')}${stat(inr0(g.total), 'Total billed')}</div>
  <div class="card"><h3>By GST rate</h3>${table([['Rate', r => r.rate + '%'], ['Taxable', r => num(inr(r.taxable))], ['CGST', r => num(inr(r.cgst))], ['SGST', r => num(inr(r.sgst))], ['IGST', r => num(inr(r.igst))]], g.by_rate, null, 'No invoices in this period.')}
  <h3>By HSN code</h3>${table([['HSN', r => esc(r.hsn)], ['Unit', r => esc(r.unit || '')], ['Rate', r => r.rate + '%'], ['Quantity', r => num(r.qty)], ['Taxable', r => num(inr(r.taxable))], ['GST', r => num(inr(r.tax))]], g.by_hsn, null, 'No invoices in this period.')}
  <p class="muted">Credit notes are subtracted. These figures help you prepare the GST return. Filing is still done on the GST portal.</p></div>`;
};
F.gstq = async fd => { M.gq = { from: fd.get('from'), to: fd.get('to') }; render(); };

/* ---------- delivery plan ---------- */
const STATE_TXT = { on_track: 'On track', at_risk: 'At risk', late: 'Late', held: 'On hold' };
V.plan = async () => {
  const p = await api('GET', '/api/delivery-plan');
  return `<h2>Delivery plan</h2><p class="lead">Open orders in the order your customers want them. The system warns when an order will not be ready in time.</p>
  <div class="stats">${stat(p.length, 'Open orders')}${stat(p.filter(x => x.state === 'at_risk').length, 'At risk')}${stat(p.filter(x => x.state === 'late').length, 'Late', p.some(x => x.state === 'late') ? 'bad' : '')}${stat(p.filter(x => x.state === 'held').length, 'On hold')}</div>
  <div class="card">${table([['Time', r => `<b>${esc(r.delivery_time || '-')}</b>`], ['Customer', r => esc(r.customer)], ['Order', r => esc(r.number)], ['Status', r => bd(r.status)], ['Plan', r => bt(r.state, STATE_TXT[r.state]) + (r.note ? `<small class="muted"> ${esc(r.note)}</small>` : '')], ['Contact', r => esc((r.contact_person && r.contact_person !== '-' ? r.contact_person + ' ' : '') + (r.phone || ''))], ['Where', r => r.map_location ? `<a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(r.map_location)}" target="_blank" rel="noopener">Open map</a>` : '']], p, r => `class="link" data-act="open" data-v="order" data-a="${r.id}"`, 'No open orders.')}</div>`;
};

/* ---------- autopilot ---------- */
const KIND = { credit_hold: ['Order on hold', 'Release order', 'Keep on hold'], credit_warn: ['Credit warning', 'Noted', 'Dismiss'], invoice_review: ['Invoice needs a check', 'Issue invoice', 'Leave as draft'], reorder_level: ['Reorder level', 'Apply', 'Not now'], near_expiry: ['Stock near expiry', 'Done', 'Not now'], collections: ['Payment reminder', 'Mark as sent', 'Skip'] };
const KIND_DONE = { invoice: 'Invoice', retry: 'Retry', delivery_risk: 'Delivery', reorder_level: 'Reorder level', manual: 'Manual', credit_hold: 'Credit', near_expiry: 'Expiry', collections: 'Reminder' };
V.autopilot = async () => {
  const [pend, done, s] = await Promise.all([api('GET', '/api/decisions?status=pending'), api('GET', '/api/decisions'), api('GET', '/api/billing/summary')]);
  const hist = done.filter(d => d.status !== 'pending').slice(0, 40), lvl = s.autopilot;
  const lv = (v, t, x) => `<button class="mode ${lvl === v ? 'on' : ''}" data-act="aplevel" data-m="${v}"><b>${t}</b><span>${x}</span></button>`;
  return `<h2>Autopilot</h2><p class="lead">It invoices dispatched orders, holds orders over the credit limit, watches delivery times, adjusts reorder levels from real sales, and writes payment reminders. Every decision is listed here with its reason. It asks you when the stakes are higher.</p>
  <div class="card"><h3>How much should it decide by itself?</h3><div class="modes">${lv('auto', 'Automatic', 'Acts on safe decisions and asks you about the risky ones.')}${lv('suggest', 'Suggest only', 'Never acts. Everything appears below for your approval.')}${lv('off', 'Off', 'Autopilot does nothing.')}</div>${can('manager') ? '<button class="btn g" data-act="aprun">Run it now</button>' : ''}<small class="muted"> It also runs by itself every minute. Limits are in Setup, Billing setup.</small></div>
  <div class="card"><h3>Waiting for you (${pend.length})</h3>${pend.length ? pend.map(d => { const k = KIND[d.kind] || [d.kind, 'Approve', 'Reject'], dat = d.data || {};
    return `<div class="dec"><div><span class="b s-pending">${esc(k[0])}</span> <b>${esc(d.action)}</b><p class="muted">${esc(d.reason || '')}</p><small class="muted">${dt(d.ts)}</small></div><div class="decact">${d.kind === 'collections' && dat.phone ? `<button class="btn g sm" data-act="apwa" data-a="${d.id}">Open WhatsApp</button>` : ''}${dat.invoice_id ? link('invoice', dat.invoice_id, 'Open invoice') : ''}${dat.so_id && !dat.invoice_id ? link('order', dat.so_id, 'Open order') : ''}${can('manager') ? `<button class="btn sm" data-act="apans" data-a="${d.id}" data-r="approve">${esc(k[1])}</button><button class="btn g sm" data-act="apans" data-a="${d.id}" data-r="reject">${esc(k[2])}</button>` : ''}</div></div>`; }).join('') : '<div class="empty">Nothing needs your decision.</div>'}</div>
  <div class="card"><h3>What it did recently</h3>${table([['When', r => dt(r.ts)], ['What', r => esc(r.action)], ['Why', r => `<span class="muted">${esc(r.reason || '')}</span>`], ['By', r => r.auto ? 'Autopilot' : esc(r.resolved_by || 'A person')], ['Result', r => bd(r.status)]], hist, null, 'Nothing yet.')}</div>`;
};
AFTER.autopilot = async () => {};
Object.assign(A, {
  aplevel: async d => { if (!can('admin')) return toast('Only an admin can change this', true); await api('PUT', '/api/settings', { autopilot: d.m }); toast('Autopilot: ' + { auto: 'automatic', suggest: 'suggest only', off: 'off' }[d.m]); render(); },
  aprun: async () => { const r = await api('POST', '/api/autopilot/run'); toast(r.result || 'Nothing to do right now'); render(); },
  apans: async d => { const r = await api('POST', `/api/decisions/${d.a}/${d.r}`); if (r.result && r.result.warnings && r.result.warnings.length) toast(r.result.warnings.join(' '), true); else toast(d.r === 'approve' ? 'Done' : 'Dismissed'); render(); },
  apwa: async d => { const x = (await api('GET', '/api/decisions?status=pending')).find(y => y.id === +d.a); if (x) window.open(`https://wa.me/91${String(x.data.phone).replace(/\D/g, '').slice(-10)}?text=${encodeURIComponent(x.data.message)}`, '_blank', 'noopener'); }
});


/* ---------- order punch from an Excel sheet ---------- */
const OXL_SAMPLE = 'SKU,Qty\nACT2COOK,10\nBROWN SUGAR,25\n';
const oxlUnitOf = l => l.unit ? ' ' + l.unit : '';
function oxlShow() {
  const box = $('#oxlprev'); if (!box) return;
  const x = M.oxl; if (!x || !x.res) { box.innerHTML = ''; return; }
  const r = x.res, bad = r.problems;
  box.innerHTML = `<div class="note"><b>${esc(x.name)}</b>: ${r.matched} item(s) ready${bad ? `, <b class="bad">${bad} row(s) not usable and will be left out</b>` : ''}. Estimated value ${inr(r.total)} before GST.${r.no_price ? ` ${r.no_price} item(s) have no price for this customer. Set the price in Setup, Prices and tax, before invoicing.` : ''}</div>
  ${table([['Row', l => l.row], ['Item', l => `<b>${esc(l.item || l.name || l.sku)}</b>${l.status === 'noitem' ? `<br><small class="muted">${esc(l.sku || l.name)}${l.suggestions && l.suggestions.length ? '. Did you mean: ' + esc(l.suggestions.join(' / ')) : ''}</small>` : ''}`], ['Qty', l => `<span class="num">${esc(l.status === 'noitem' ? l.qty_text : l.qty != null ? l.qty + oxlUnitOf(l) : l.qty_text)}</span>`], ['Rate', l => `<span class="num">${l.rate ? inr(l.rate) : ''}</span>`], ['Amount', l => `<span class="num">${l.rate && l.qty ? inr(l.rate * l.qty) : ''}</span>`], ['Check', l => l.status === 'ok' ? bt('done', 'Ready') : l.status === 'noprice' ? bt('pending', 'No price') : bt('high', l.problem)]], r.lines)}
  <p><button class="btn" ${r.matched ? '' : 'disabled'}>Create order with ${r.matched} item(s)</button></p>`;
}
async function oxlMatch() {
  const f = $('form[data-form="orderxl"]'); if (!f || !M.oxl) return;
  const cid = +f.elements.customer_id.value; if (!cid) { toast('Choose the customer first', true); return; }
  M.oxl.res = await api('POST', '/api/orders/match', { customer_id: cid, rows: M.oxl.rows }); oxlShow();
}
const orders0 = V.orders;
V.orders = async () => {
  M.oxl = null; const html = await orders0();
  if (!can('operator')) return html;
  const [cu, gd] = await Promise.all([api('GET', '/api/customers'), api('GET', '/api/godowns')]);
  const form = `<form class="card" data-form="orderxl"><h3>New order from Excel sheet</h3>
  <p class="muted">Take the order on a sheet with two columns: <b>SKU</b> (or item name) and <b>Qty</b>. Upload it and every item is picked for you. Check the list, then create the order. After it is dispatched, the invoice is drafted from this order.</p>
  <div class="row"><div><label>Customer</label><select name="customer_id">${opts(cu, 'id', 'name', 'Choose customer')}</select></div><div><label>Ship from</label><select name="godown_id">${opts(gd, 'id', 'name', 'Choose automatically')}</select></div><div><label>Delivery date</label><input name="delivery_date" type="date"></div></div>
  <div class="row"><div><label>Order sheet (Excel or CSV)</label><input type="file" name="sheet" data-file="orderxl" accept=".xlsx,.xls,.csv"></div><div><label>&nbsp;</label><button type="button" class="btn g" data-act="oxlsample">Download sample sheet</button></div></div>
  <div id="oxlprev"></div></form>`;
  return html.replace('</form>', '</form>' + form);
};
A.oxlsample = () => K.saveText(OXL_SAMPLE, 'order-sheet-sample.csv');
F.orderxl = async (fd) => {
  const x = M.oxl; if (!x || !x.res) { toast('Upload the order sheet first', true); return; }
  if (!+fd.get('customer_id')) { toast('Choose the customer', true); return; }
  const lines = x.res.lines.filter(l => l.status === 'ok' || l.status === 'noprice').map(l => ({ item_id: l.item_id, req_qty: l.qty }));
  if (!lines.length) { toast('No usable items in the sheet', true); return; }
  const r = await api('POST', '/api/orders', { customer_id: +fd.get('customer_id'), godown_id: fd.get('godown_id') ? +fd.get('godown_id') : undefined, delivery_date: fd.get('delivery_date') || undefined, note: 'From sheet ' + x.name, lines });
  toast(r.number + ' created with ' + lines.length + ' item(s)'); go('order', r.id);
};
CH.push(async e => {
  const t = e.target; if (!t.closest || !t.closest('form[data-form="orderxl"]')) return;
  if (t.name === 'customer_id') { if (M.oxl) await oxlMatch(); return; }
  if (t.dataset.file !== 'orderxl' || !t.files[0]) return;
  const file = t.files[0];
  const buf = await file.arrayBuffer(), wb = XLSX.read(buf, { type: 'array' }), rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { raw: false, defval: '' });
  if (!rows.length) { toast('No rows found. The first row must be the column names, such as SKU and Qty.', true); return; }
  M.oxl = { rows, name: file.name }; await oxlMatch();
});

/* ---------- order page: billing card ---------- */
const order0 = V.order;
V.order = async id => {
  const html = await order0(id), inv = (await api('GET', '/api/invoices?so_id=' + id)).filter(i => i.status !== 'cancelled' && i.kind === 'invoice')[0];
  return html + `<div class="card noprint"><h3>Invoice</h3>${inv ? `<p>${esc(inv.number || 'Draft')} ${stBadge(inv)} ${link('invoice', inv.id, 'Open')}</p>` : can('operator') ? `<p class="muted">No invoice yet. Autopilot drafts one when the order is dispatched.</p><button class="btn" data-act="ordinv" data-a="${id}">Create invoice now</button>` : '<p class="muted">No invoice yet.</p>'}</div>`;
};
A.gspcheck = async () => {
  const f = document.querySelector('form[data-form="billset"]'), body = {}; if (!f) return;
  for (const [k, v] of new FormData(f).entries()) body[k] = String(v).trim();
  const m = document.getElementById('gspmsg');
  try { await api('PUT', '/api/settings', body); if (m) m.textContent = 'Checking…'; const r = await api('POST', '/api/gsp/check', {}); if (m) m.textContent = (r.ok ? 'OK. ' : 'Not working. ') + r.message; toast(r.ok ? 'Connection OK' : 'Connection problem'); } catch (e) { if (m) m.textContent = e.message; }
};
A.ordinv = async d => { const r = await api('POST', `/api/orders/${d.a}/invoice`); go('invoice', r.id); };

/* ---------- Setup: billing ---------- */
const fld = (n, l, v, o = {}) => `<div><label for="s_${n}">${l}</label>${o.wide ? `<textarea id="s_${n}" name="${n}" rows="${o.rows || 2}" maxlength="${o.max || 300}">${esc(v)}</textarea>` : `<input id="s_${n}" name="${n}" ${o.type ? `type="${o.type}"` : ''} ${o.type === 'number' ? 'min="0" step="any"' : ''} value="${esc(v)}" maxlength="300" ${o.ph ? `placeholder="${esc(o.ph)}"` : ''}>`}${o.hint ? `<small class="muted">${esc(o.hint)}</small>` : ''}</div>`;
const yn = (n, l, v) => `<div><label for="s_${n}">${l}</label><select id="s_${n}" name="${n}"><option value="1" ${+v ? 'selected' : ''}>Yes</option><option value="0" ${+v ? '' : 'selected'}>No</option></select></div>`;
const chk = (ok, text, extra = '') => `<li class="${ok ? 'tick' : 'todo'}"><b>${ok ? 'Done' : 'To do'}</b> ${esc(text)} ${extra}</li>`;
V.set_bill = async () => {
  const [S, rd, log] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/billing/readiness'), api('GET', '/api/gsp-log')]);
  return `<h2>Billing setup</h2><div class="card"><h3>What is ready</h3><ul class="checks">${chk(rd.company_ready, 'Your company GSTIN, address and pincode')}${chk(rd.priced === rd.items && rd.items > 0, `Items with a selling price: ${rd.priced} of ${rd.items}`, '<button class="btn g sm" data-act="go" data-v="set_prices">Set prices</button>')}${chk(rd.with_hsn === rd.items && rd.items > 0, `Items with an HSN code: ${rd.with_hsn} of ${rd.items}`)}${chk(rd.with_gst === rd.items && rd.items > 0, `Items with a GST rate: ${rd.with_gst} of ${rd.items}`, `<small class="muted">Items without one use ${rd.default_gst_rate}%.</small>`)}${chk(rd.cust_address === rd.customers && rd.customers > 0, `Customers with address and pincode: ${rd.cust_address} of ${rd.customers}`, '<button class="btn g sm" data-act="go" data-v="set_cust">Customer details</button>')}${chk(rd.cust_gstin === rd.customers && rd.customers > 0, `Customers with a GSTIN: ${rd.cust_gstin} of ${rd.customers}`, '<small class="muted">Customers without one are billed as unregistered, with no e-invoice.</small>')}${chk(rd.gsp_mode === 'live', rd.gsp_mode === 'live' ? 'E-invoice and e-way bill are live' : 'E-invoice and e-way bill are in test mode')}</ul></div>
  <form data-form="billset">
  <div class="card"><h3>Your company</h3><div class="row">${fld('company_name', 'Name on invoices', S.company_name)}${fld('company_gstin', 'GSTIN', S.company_gstin, { ph: '36AAAAA0000A1Z5' })}${fld('company_state_code', 'State code', S.company_state_code, { hint: 'Telangana is 36' })}${fld('company_pincode', 'Pincode', S.company_pincode)}</div><div class="row sub">${fld('company_address', 'Address', S.company_address, { wide: true })}${fld('company_phone', 'Phone', S.company_phone)}${fld('company_email', 'Email', S.company_email)}</div><div class="row sub">${fld('company_city', 'City', S.company_city)}${fld('pos_no', 'POS number (printed on invoice)', S.pos_no)}${fld('invoice_prefix', 'Invoice number prefix', S.invoice_prefix, { ph: 'BB', hint: 'BB gives numbers like BB-26-27-162. Empty keeps INV/2627/00001' })}${fld('invoice_start_no', 'Next invoice number', S.invoice_start_no, { type: 'number', hint: 'Used with a prefix, to carry on from your current series. 0 = start at 1' })}</div>
  <div class="row sub">${fld('bank_name', 'Bank name', S.bank_name)}${fld('bank_branch', 'Branch name', S.bank_branch)}${fld('bank_account', 'Bank account number', S.bank_account)}${fld('bank_ifsc', 'IFSC code', S.bank_ifsc)}</div>
  <div class="row sub">${fld('invoice_certify', 'Statement above the terms', S.invoice_certify, { wide: true, rows: 2, max: 4000 })}</div>
  <div class="row sub">${fld('invoice_terms', 'Terms and conditions (one per line; the first two print on page 1, the rest on page 2)', S.invoice_terms, { wide: true, rows: 10, max: 4000 })}</div></div>
  <div class="card"><h3>Invoicing rules</h3><div class="row">${fld('default_gst_rate', 'GST rate for items without one (%)', S.default_gst_rate, { type: 'number' })}${fld('default_credit_days', 'Default credit period (days)', S.default_credit_days, { type: 'number' })}${yn('einvoice_enabled', 'E-invoicing applies to us', S.einvoice_enabled)}${yn('ewb_enabled', 'Create e-way bills', S.ewb_enabled)}${fld('ewb_threshold', 'E-way bill above (₹)', S.ewb_threshold, { type: 'number', hint: 'Usually 50000' })}${fld('default_distance_km', 'Usual delivery distance (km)', S.default_distance_km, { type: 'number' })}</div></div>
  <div class="card"><h3>E-invoice and e-way bill connection</h3><p class="muted">Test mode makes up sample numbers so you can try everything. For live, choose your provider and paste the keys they gave you. Nothing else needs to change.</p><div class="row"><div><label for="s_gsp_mode">Mode</label><select id="s_gsp_mode" name="gsp_mode"><option value="test" ${S.gsp_mode === 'test' ? 'selected' : ''}>Test (sample numbers)</option><option value="live" ${S.gsp_mode === 'live' ? 'selected' : ''}>Live</option></select></div><div><label for="s_gsp_provider">Provider</label><select id="s_gsp_provider" name="gsp_provider"><option value="cleartax" ${S.gsp_provider !== 'generic' ? 'selected' : ''}>ClearTax</option><option value="generic" ${S.gsp_provider === 'generic' ? 'selected' : ''}>Other GSP</option></select></div></div>
  <h4>ClearTax</h4><div class="row sub">${fld('gsp_host', 'ClearTax address', S.gsp_host, { ph: 'https://…', hint: 'Given by ClearTax with your account' })}${fld('gsp_token', 'Auth token', S.gsp_token, { type: 'password' })}</div>
  <h4>Other GSP</h4><div class="row">${fld('gsp_name', 'GSP name', S.gsp_name)}${fld('gsp_einv_url', 'E-invoice address', S.gsp_einv_url, { ph: 'https://' })}${fld('gsp_ewb_url', 'E-way bill address', S.gsp_ewb_url, { ph: 'https://' })}</div><div class="row sub">${fld('gsp_client_id', 'Client ID', S.gsp_client_id)}${fld('gsp_client_secret', 'Client secret', S.gsp_client_secret, { type: 'password' })}${fld('gsp_user', 'API username', S.gsp_user)}${fld('gsp_password', 'API password (if the GSP needs it)', S.gsp_password, { type: 'password' })}</div>
  <p><button type="button" class="btn g sm" data-act="gspcheck">Save, then check connection</button> <small class="muted" id="gspmsg"></small></p></div>
  <div class="card"><h3>Autopilot limits</h3><div class="row">${yn('ap_auto_invoice', 'Draft an invoice when an order is dispatched', S.ap_auto_invoice)}${yn('ap_auto_issue', 'Issue it by itself when all checks pass', S.ap_auto_issue)}${yn('ap_credit_hold', 'Hold orders over the credit limit', S.ap_credit_hold)}${fld('ap_auto_amount_limit', 'Ask me above this invoice total (₹)', S.ap_auto_amount_limit, { type: 'number' })}${fld('ap_price_jump_pct', 'Ask me if a price changes by more than (%)', S.ap_price_jump_pct, { type: 'number' })}</div><div class="row sub">${fld('ap_forecast_days', 'Days of sales used for reorder levels', S.ap_forecast_days, { type: 'number' })}${fld('ap_lead_days', 'Days a supplier takes to deliver', S.ap_lead_days, { type: 'number' })}${fld('ap_prep_minutes', 'Warn when packing is not done this long before delivery (minutes)', S.ap_prep_minutes, { type: 'number' })}</div></div>
  <p><button class="btn">Save billing setup</button></p></form>
  <div class="card"><h3>Recent calls to the GSP</h3>${table([['Time', r => dt(r.ts)], ['Call', r => esc(r.api)], ['Document', r => esc(r.ref || '')], ['Result', r => r.ok ? bt('ok', 'ok') : bt('failed', 'failed')], ['Reply', r => `<small class="muted">${esc(String(r.response).slice(0, 120))}</small>`]], log, null, 'No calls yet.')}</div>`;
};
F.billset = async (fd) => { const body = {}; for (const [k, v] of fd.entries()) body[k] = String(v).trim(); await api('PUT', '/api/settings', body); toast('Saved'); render(); };

/* ---------- Setup: prices and tax ---------- */
const brandCard = (sm, S) => `<form class="card" data-form="billset"><h3>Better-margin brand suggestions</h3><p class="muted">When an order is punched, the software suggests another brand of the same product that earns you more, but only for customers who are open to other brands. Customers who always want one brand are never asked. Brand and product group are filled in from the item name using the brand list below. You can type over them in the table above.</p>
  <div class="row"><div><label for="s_brand_suggest">Suggestions</label><select id="s_brand_suggest" name="brand_suggest"><option value="1" ${Number(S.brand_suggest) ? 'selected' : ''}>On</option><option value="0" ${Number(S.brand_suggest) ? '' : 'selected'}>Off</option></select></div>
  <div><label for="s_brand_unknown">Customer not known yet</label><select id="s_brand_unknown" name="brand_unknown"><option value="suggest" ${S.brand_unknown !== 'skip' ? 'selected' : ''}>Suggest, and remember the answer</option><option value="skip" ${S.brand_unknown === 'skip' ? 'selected' : ''}>Do not suggest</option></select></div>
  <div><label for="s_brand_min_gain_pts">Only if margin is higher by (points)</label><input id="s_brand_min_gain_pts" name="brand_min_gain_pts" type="number" min="0" step="any" value="${esc(S.brand_min_gain_pts)}"></div></div>
  <div class="row"><div><label for="s_brand_list">Brands to recognise in item names (comma separated)</label><input id="s_brand_list" name="brand_list" value="${esc(S.brand_list)}" maxlength="300"></div></div>
  <p><button class="btn">Save</button> <button type="button" class="btn g" data-act="brandfill">Fill brands from item names</button></p>
  ${sm ? `<p class="muted">${sm.items_ready} of ${sm.items_total} items are ready (brand, group and cost price set). In the last 30 days: ${sm.accepted} suggestions taken, ${sm.declined} declined, ${sm.fixed} customers marked as fixed.</p>` : ''}</form>`;
A.brandfill = async () => { const r = await api('POST', '/api/brands/autofill'); toast(r.updated + ' items updated'); render(); };
const photo = r => `<span class="photo">${r.image ? `<img class="thumb" src="/media/items/${esc(r.image)}" alt="">` : ''}<label class="btn g sm filebtn">${r.image ? 'Change' : 'Add'}<input type="file" accept="image/*" class="hidden" data-photo="${r.id}"></label>${r.image ? `<button class="btn g sm" data-act="photodel" data-a="${r.id}">Remove</button>` : ''}</span>`;
const resizeImage = file => new Promise((ok, no) => { const fr = new FileReader(); fr.onerror = () => no(new Error('Could not read the file')); fr.onload = () => { const im = new Image(); im.onerror = () => no(new Error('That file is not an image')); im.onload = () => { const k = Math.min(1, 640 / Math.max(im.width, im.height)), cv = document.createElement('canvas'); cv.width = Math.round(im.width * k); cv.height = Math.round(im.height * k); const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(im, 0, 0, cv.width, cv.height); ok(cv.toDataURL('image/jpeg', 0.82)); }; im.src = fr.result; }; fr.readAsDataURL(file); });
A.photodel = async d => { await api('POST', `/api/items/${d.a}/image`, { data: null }); render(); };
CH.push(async e => { const t = e.target; if (!t.dataset || !t.dataset.photo || !t.files[0]) return; try { await api('POST', `/api/items/${t.dataset.photo}/image`, { data: await resizeImage(t.files[0]) }); toast('Photo saved'); render(); } catch (x) { toast(x.message, true); } });
V.set_prices = async () => {
  const it = await api('GET', '/api/items'), rd = await api('GET', '/api/billing/readiness');
  const cell = (r, f, ph, extra = '') => `<input class="cell ${extra}" data-item="${r.id}" data-f="${f}" value="${esc(r[f] ?? '')}" placeholder="${ph}" ${f === 'sale_price' || f === 'cost_price' ? 'type="number" min="0" step="any"' : ['brand', 'grp'].includes(f) ? 'type="text" maxlength="80"' : 'inputmode="numeric"'}>`;
  const sm = await api('GET', '/api/brands/summary').catch(() => null), S0 = await api('GET', '/api/settings');
  const mg = r => r.sale_price > 0 && r.cost_price > 0 ? Math.round((r.sale_price - r.cost_price) / r.sale_price * 1000) / 10 + '%' : '';
  const gst = r => `<select class="cell" data-item="${r.id}" data-f="gst_rate"><option value="" ${r.gst_rate === null ? 'selected' : ''}>Default ${rd.default_gst_rate}%</option>${RATES.map(x => `<option value="${x}" ${r.gst_rate === x ? 'selected' : ''}>${x}%</option>`).join('')}</select>`;
  return `<h2>Prices and tax</h2><p class="lead">Selling price, cost, brand, HSN code and GST rate for each item. Changes save as you type. For many items at once, use Setup, Import data, "Prices, HSN and GST".</p>
  <div class="note">${rd.priced} of ${rd.items} items have a price. Orders for an item without a price cannot be invoiced.</div><div class="card">${table([['Item', r => `<b>${esc(r.name)}</b>`], ['Category', r => `<small class="muted">${esc((r.category || '').replace('FOOD/', ''))}</small>`], ['Unit', r => esc(r.unit)], ['Price (₹)', r => cell(r, 'sale_price', '0')], ['Cost (₹)', r => cell(r, 'cost_price', '0')], ['Margin', r => mg(r)], ['Brand', r => cell(r, 'brand', 'Brand')], ['Photo', r => photo(r)], ['Product group', r => cell(r, 'grp', 'Group')], ['HSN', r => cell(r, 'hsn', 'HSN')], ['GST', r => gst(r)]], it)}</div>${brandCard(sm, S0)}`;
};

/* ---------- Setup: customer website ---------- */
V.set_web = async () => {
  const [S, us, cu] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/web-users'), api('GET', '/api/customers')]);
  M.webcu = cu;
  const url = location.origin + '/shop';
  const st = u => u.status === 'active' ? bt('ok', 'active') : u.status === 'pending' ? bt('pending', 'waiting') : bt('high', 'blocked');
  const act = u => [u.status !== 'active' && u.status !== 'blocked' ? `<button class="btn sm" data-act="webok" data-a="${u.id}">Approve</button>` : '', u.status === 'blocked' ? `<button class="btn g sm" data-act="webunblock" data-a="${u.id}">Unblock</button>` : `<button class="btn g sm" data-act="webblock" data-a="${u.id}">Block</button>`, can('admin') ? `<button class="btn g sm" data-act="webpw" data-a="${u.id}">New password</button>` : ''].join(' ');
  return `<h2>Website</h2><p class="lead">Your customers can order from <b>${esc(url)}</b>. Their orders appear in Outbound, Customer orders, marked Website and COD, and then follow the same flow as every other order. Payment is cash on delivery only.</p>
  <p><a class="btn" href="/shop" target="_blank" rel="noopener">Open the website</a></p>
  <form class="card" data-form="billset"><h3>Website settings</h3><div class="row">${yn('web_enabled', 'Accept website orders', S.web_enabled)}${yn('web_auto_approve', 'Approve new sign-ups automatically', S.web_auto_approve)}${yn('web_prices_public', 'Show prices before sign-in', S.web_prices_public)}${fld('web_min_order', 'Minimum order (₹, 0 = none)', S.web_min_order, { type: 'number' })}</div>
  <div class="row sub">${fld('web_lead_days', 'Earliest delivery (days from today)', S.web_lead_days, { type: 'number' })}${fld('web_days_ahead', 'Latest delivery (days ahead)', S.web_days_ahead, { type: 'number' })}${fld('web_tagline', 'Line under the website name', S.web_tagline, { wide: true })}${fld('web_cod_note', 'Cash on delivery message', S.web_cod_note, { wide: true })}</div><p><button class="btn">Save</button></p>
  <p class="muted">With automatic approval off, a new sign-up is checked by you first. Until then the person can browse but cannot see prices or order. Approval links the sign-up to an existing customer or creates one, so their usual prices apply.</p></form>
  <div class="card"><h3>Website customers</h3>${us.length ? table([['Name', r => `<b>${esc(r.business || r.name)}</b><br><small class="muted">${esc(r.name)}</small>`], ['Mobile', r => esc(r.phone)], ['Status', r => st(r)], ['Linked customer', r => esc(r.customer || '')], ['Orders', r => r.orders], ['', r => act(r)]], us) : '<p class="muted">No one has signed up yet.</p>'}</div>`;
};
Object.assign(A, {
  webok: async d => {
    const u = (await api('GET', '/api/web-users')).find(x => x.id === +d.a), same = M.webcu.find(c => String(c.phone || '').replace(/\D/g, '').slice(-10) === u.phone);
    const fd = await dialog('Approve ' + (u.business || u.name), `<p>${esc(u.name)}, ${esc(u.phone)}<br>${esc(u.address || '')} ${esc(u.city || '')} ${esc(u.pincode || '')}${u.gstin ? '<br>GSTIN ' + esc(u.gstin) : ''}</p><label>Which customer is this?</label><select name="customer_id"><option value="">Create a new customer from these details</option>${M.webcu.map(c => `<option value="${c.id}" ${same && same.id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`, { ok: 'Approve' });
    if (!fd) return; await api('POST', `/api/web-users/${d.a}/approve`, { customer_id: fd.get('customer_id') || null }); toast('Approved'); render();
  },
  webblock: async d => { if (await yes('Block this customer from the website?', { ok: 'Block', danger: true })) { await api('POST', `/api/web-users/${d.a}/block`); render(); } },
  webunblock: async d => { await api('POST', `/api/web-users/${d.a}/unblock`); render(); },
  webpw: async d => { const fd = await dialog('New password', '<label>New password (8 or more characters)</label><input name="password" type="text" minlength="8" required autocomplete="off"><p class="muted">Tell the customer by phone. They are signed out everywhere.</p>', { ok: 'Save' }); if (!fd) return; await api('POST', `/api/web-users/${d.a}/password`, { password: fd.get('password') }); toast('Password changed'); }
});

/* ---------- Setup: customer details ---------- */
V.set_cust = async () => {
  const cu = await api('GET', '/api/customers');
  return `<h2>Customer details</h2><p class="lead">GSTIN, address and credit terms. A customer with a GSTIN gets an e-invoice. The address and pincode are needed for the e-invoice and e-way bill.</p>
  <div class="card">${table([['Customer', r => `<b>${esc(r.name)}</b>`], ['GSTIN', r => r.gstin ? esc(r.gstin) : bt('pending', 'none')], ['Address', r => r.address && r.pincode ? esc(r.address + ' - ' + r.pincode) : bt('pending', 'missing')], ['Delivery time', r => esc(r.delivery_time || '')], ['Credit', r => r.credit_limit ? inr0(r.credit_limit) + (r.credit_days ? ', ' + r.credit_days + ' days' : '') : ''], ['', r => can('admin') ? `<button class="btn g sm" data-act="custedit" data-a="${r.id}">Edit</button>` : '']], cu)}</div>`;
};
A.custedit = async d => {
  const c = (await api('GET', '/api/customers')).find(x => x.id === +d.a), f = (n, l, t = 'text', extra = '') => `<div><label>${l}</label><input name="${n}" type="${t}" value="${esc(c[n] ?? '')}" ${extra}></div>`;
  const fd = await dialog(c.name, `<div class="row">${f('gstin', 'GSTIN', 'text', 'maxlength="15"')}${f('pincode', 'Pincode', 'text', 'maxlength="6" inputmode="numeric"')}${f('state_code', 'State code (if no GSTIN)', 'text', 'maxlength="2"')}</div><div class="row">${f('address', 'Address')}${f('city', 'City')}</div><div class="row">${f('phone', 'Phone')}${f('contact_person', 'Contact person')}${f('delivery_time', 'Delivery time', 'time')}</div><div class="row"><div><label>Brand rule</label><select name="brand_mode"><option value="auto" ${c.brand_mode === 'auto' || !c.brand_mode ? 'selected' : ''}>Learn from orders (recommended)</option><option value="open" ${c.brand_mode === 'open' ? 'selected' : ''}>Open to any brand: suggest better-margin brands</option><option value="fixed" ${c.brand_mode === 'fixed' ? 'selected' : ''}>Fixed brands: never suggest</option></select></div></div><div class="row">${f('credit_days', 'Credit days', 'number', 'min="0"')}${f('credit_limit', 'Credit limit (₹)', 'number', 'min="0"')}${f('map_location', 'Location (map search text)')}</div>`, { ok: 'Save' });
  if (!fd) return;
  await api('PATCH', '/api/customers/' + d.a, Object.fromEntries(fd)); toast('Saved'); render();
};
};
