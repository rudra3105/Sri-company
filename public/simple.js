/* The simple way to use the software: one "today" screen, one place to punch orders, a short menu. Plugs in after route.js. */
(prev => { window.WMS_EXT = K => { prev && prev(K); extSimple(K); }; })(window.WMS_EXT);
function extSimple(K) {
'use strict';
const { $, esc, api, toast, bt, opts, can, go, render, V, A, F, M, MODULES, PARENT, CH, IN } = K;
const inr0 = n => '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN');
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const key = s => String(s == null ? '' : s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
const hi = (h, e) => `${h} <small class="en">${esc(e)}</small>`;

/* ---------- short menu, with a switch to the full one ---------- */
const FULL = MODULES.map(m => [m[0], m[1], m[2].map(t => t.slice())]);
const fm = id => FULL.find(m => m[0] === id);
const simpleMenu = () => [
  ['home', 'आज का काम', [['today', 'आज का काम']]],
  ['orders', 'ऑर्डर', [['punch', 'नया ऑर्डर'], ['orders', 'सभी ऑर्डर'], ['route', 'डिलीवरी रूट']]],
  ['work', 'पैकिंग', [['w_pick', 'पैक करें · Pack'], ['w_dispatch', 'गाड़ी में डालें · Dispatch'], ['w_receive', 'माल उतारें · Receive'], ['w_putaway', 'जगह पर रखें · Put away'], ['w_return', 'वापसी · Returns']]],
  ['bill', 'बिल और पैसा', fm('bill')[2]],
  ['stock', 'स्टॉक', [['stock', 'स्टॉक'], ['receiving', 'माल आया'], ['pos', 'माल मँगवाना']]],
  ...(fm('set') ? [['set', 'सेटअप', fm('set')[2]]] : [])
];
let simple = true; try { simple = localStorage.getItem('wms_menu') !== 'full'; } catch (e) {}
function applyMenu() { MODULES.length = 0; MODULES.push(...(simple ? simpleMenu() : FULL)); M.menu = simple ? 'simple' : 'full'; }
applyMenu();
Object.assign(PARENT, { punch: 'punch' });
A.menu = () => { simple = !simple; try { localStorage.setItem('wms_menu', simple ? 'simple' : 'full'); } catch (e) {} applyMenu(); render(true); };

/* ---------- today ---------- */
const AUTO = `<span class="chip auto">अपने आप <small>Automatic</small></span>`, YOU = `<span class="chip you">आपको करना है <small>You do this</small></span>`;
const step = (n, title, who, big, label, body, btns) => `<div class="stepc"><div class="stepc-h"><span class="stepn">${n}</span><b>${title}</b></div>${who}<div class="stepbig">${big}</div><div class="muted">${label}</div>${body ? `<div class="stepx">${body}</div>` : ''}<div class="stepb">${btns}</div></div>`;
const go1 = (v, t, cls = 'btn') => `<button class="${cls}" data-act="go" data-v="${v}">${t}</button>`;
V.today = async () => {
  const r = await api('GET', '/api/today'), s = r.steps;
  const att = r.attention.length ? `<div class="card"><h3>${hi('इन पर ध्यान दीजिए', 'Needs you')}</h3>${r.attention.map(a => `<div class="attn ${a.tone}"><span><b>${a.count}</b> ${esc(a.text)}</span>${can('operator') ? go1(a.view, esc(a.button), 'btn sm') : ''}</div>`).join('')}</div>` : `<div class="card okc"><h3>✓ ${hi('सब ठीक है, कुछ करना नहीं', 'All good. Nothing needs you.')}</h3></div>`;
  return `<h2>${hi('आज का काम', "Today's work")}</h2><p class="lead">${hi('ऑर्डर से पैसे तक: हर कदम पर लिखा है कि वह अपने आप होता है या आपको करना है।', 'From order to payment. Each step says if it happens by itself or you do it.')}</p>
  ${att}
  <div class="steps5">
  ${step(1, hi('ऑर्डर आना', 'Orders come in'), YOU, s.orders.today, 'आज के ऑर्डर · orders today', `वेबसाइट के ऑर्डर अपने आप आते हैं (${s.orders.web}). Website orders arrive by themselves.`, go1('punch', 'नया ऑर्डर डालें <small class="en">New order</small>'))}
  ${step(2, hi('माल अलग रखना', 'Stock set aside'), AUTO, s.stock.reserved, 'ऑर्डर का माल रखा गया · orders reserved', s.stock.short ? `<b class="bad">${s.stock.short} ऑर्डर का माल कम है · short of stock</b>` : 'सबसे पहले एक्सपायर होने वाला माल पहले लगता है.', go1('orders', 'ऑर्डर देखें <small class="en">See orders</small>', 'btn g'))}
  ${step(3, hi('पैक और गाड़ी में लोड', 'Pack and load'), YOU, s.pack.to_pack, 'पैक करने हैं · to pack', `तैयार, गाड़ी में डालने हैं: <b>${s.pack.ready}</b> · आज भेजे: <b>${s.pack.dispatched_today}</b>`, go1('w_pick', 'पैक करें <small class="en">Pack</small>') + go1('w_dispatch', 'गाड़ी में डालें <small class="en">Dispatch</small>', 'btn g'))}
  ${step(4, hi('डिलीवरी', 'Delivery'), AUTO, s.deliver.stops, 'आज की डिलीवरी · stops', s.deliver.no_position ? `<b class="bad">${s.deliver.no_position} ग्राहक की लोकेशन नहीं · no position</b>` : 'रूट गोदाम से अपने आप बनता है.', go1('route', 'रूट देखें <small class="en">See route</small>', 'btn g'))}
  ${step(5, hi('बिल और पैसा', 'Bill and money'), `${AUTO} ${YOU}`, inr0(s.money.outstanding), 'बाकी पैसा · to collect' + (s.money.overdue ? ` (${inr0(s.money.overdue)} late)` : ''), `बिल माल जाते ही अपने आप बनता है (आज ${s.money.issued_today}). पैसा आने पर आपको लिखना है.`, go1('pay', 'पैसा लिखें <small class="en">Record payment</small>') + go1('inv_list', 'बिल देखें <small class="en">Invoices</small>', 'btn g'))}
  </div>`;
};
const dash0 = V.dashboard; V.dashboard = (...a) => simple ? V.today(...a) : dash0(...a);

/* ---------- order punch ---------- */
let ITEMS = [], CUST = [];
const ibySku = () => new Map(ITEMS.map(i => [i.sku.toUpperCase(), i])), ibyName = () => new Map(ITEMS.map(i => [key(i.name), i]));
const itemOf = t => { t = String(t || '').trim(); if (!t) return null; const sku = t.split(' — ')[0].trim().toUpperCase(); return ibySku().get(sku) || ibyName().get(key(t.split(' — ').slice(1).join(' — ') || t)) || null; };
const custOf = t => {
  t = String(t || '').trim(); if (!t) return null; const m = /·\s*(\d{6,})\s*$/.exec(t), ph = m ? m[1] : (/^\d{10}$/.test(t) ? t : '');
  return (ph && CUST.find(c => String(c.phone || '').replace(/\D/g, '').slice(-10) === ph)) || CUST.find(c => key(c.name) === key(t.replace(/·.*$/, ''))) || null;
};
const rowHtml = () => `<div class="qrow"><input class="qitem" list="dl_items" placeholder="SKU या नाम लिखें · type SKU or name" autocomplete="off" aria-label="Item"><input class="qqty" type="number" min="0" step="any" placeholder="कितना · Qty" aria-label="Quantity"><span class="qunit muted"></span><span class="qamt"></span><button type="button" class="btn g sm" data-act="qdel" aria-label="Remove this item">✕</button></div>`;
let qTimer = 0;
const dlItems = () => `<datalist id="dl_items">${ITEMS.map(i => `<option value="${esc(i.sku + ' — ' + i.name)}"></option>`).join('')}</datalist>`;
const dlCust = () => `<datalist id="dl_cust">${CUST.map(c => `<option value="${esc(c.name + (c.phone ? ' · ' + c.phone : ''))}"></option>`).join('')}</datalist>`;
function recent(os) {
  return os.length ? `<div class="tw"><table><tr><th>ऑर्डर</th><th>ग्राहक</th><th>स्थिति</th><th></th></tr>${os.map(o => `<tr><td><b>${esc(o.number)}</b></td><td>${esc(o.customer)}</td><td>${K.bd(o.status)}${o.hold ? ' ' + bt('high', 'रुका हुआ') : ''}</td><td><button class="btn g sm" data-act="open" data-v="order" data-a="${o.id}">खोलें</button></td></tr>`).join('')}</table></div>` : '<div class="empty">अभी कोई ऑर्डर नहीं.</div>';
}
V.punch = async () => {
  if (!can('operator')) return '<div class="note">Only staff can punch orders.</div>';
  const [it, cu, os] = await Promise.all([api('GET', '/api/items'), api('GET', '/api/customers'), api('GET', '/api/orders')]);
  ITEMS = it.filter(i => i.active !== 0); CUST = cu; M.q = { cust: null };
  const bulk = await K.bulkCard();
  return `<h2>${hi('नया ऑर्डर', 'Punch an order')}</h2><p class="lead">${hi('ऑर्डर तीन तरीके से आता है। जो आपके पास आया हो वही चुनिए।', 'Orders come three ways. Use the one that matches how the order reached you.')}</p>
  <div class="card"><h3>${hi('1. फोन या WhatsApp का ऑर्डर', 'Phone or WhatsApp order')} ${YOU}</h3>
  <form data-form="orderquick" autocomplete="off">${dlItems()}${dlCust()}
  <div class="row"><div><label>${hi('ग्राहक', 'Customer')}</label><input name="customer" list="dl_cust" placeholder="नाम या नंबर लिखें · type name or number" id="qcust"></div><div><label>${hi('डिलीवरी कब तक', 'Deliver by')}</label><input type="date" name="delivery_date"></div><div><label>${hi('ऑर्डर कहाँ से आया', 'Came by')}</label><select name="src"><option>Phone</option><option>WhatsApp</option><option>Visit</option></select></div></div>
  <p id="qcinfo" class="muted"></p><p><button type="button" class="btn g" data-act="qrepeat">${hi('पिछला ऑर्डर दोबारा', 'Repeat last order')}</button></p>
  <div id="qrows">${rowHtml()}</div><p id="qsum" class="qsum muted"></p><p><button class="btn" id="qsave" disabled>${hi('ऑर्डर पक्का करें', 'Save order')}</button></p></form></div>
  <div class="card"><h3>${hi('2. Excel शीट से', 'From an Excel sheet')} ${YOU}</h3><p class="muted">कई ग्राहकों के ऑर्डर एक ही शीट में. Many customers in one sheet.</p></div>${bulk}
  <div class="card"><h3>${hi('3. वेबसाइट से', 'From the website')} ${AUTO}</h3><p>ग्राहक खुद वेबसाइट पर ऑर्डर करते हैं, वह यहाँ अपने आप आ जाता है। आपको कुछ नहीं करना. Website orders arrive here by themselves.</p></div>
  <div class="card"><h3>${hi('हाल के ऑर्डर', 'Recent orders')}</h3>${recent(os.slice(0, 12))}</div>`;
};
const qForm = () => $('form[data-form="orderquick"]');
function qRows() { return [...document.querySelectorAll('#qrows .qrow')]; }
async function qRefresh() {
  const f = qForm(); if (!f) return; const c = custOf(f.elements.customer.value); M.q.cust = c;
  $('#qcinfo').innerHTML = f.elements.customer.value.trim() ? (c ? `✓ <b>${esc(c.name)}</b>${c.delivery_time ? ' · ' + esc(c.delivery_time) + ' तक' : ''}${c.contact_person ? ' · ' + esc(c.contact_person) : ''}` : '<span class="bad">ग्राहक नहीं मिला · customer not found. Pick from the list.</span>') : '';
  const rs = qRows(), valid = [], seen = new Set(); let bad = false;
  rs.forEach(r => {
    const t = r.querySelector('.qitem').value.trim(), q = Number(r.querySelector('.qqty').value), it = itemOf(t); r._it = it; r._q = q;
    r.querySelector('.qitem').classList.toggle('badin', !!t && !it); r.querySelector('.qunit').textContent = it ? it.unit : '';
    if (t && !it) bad = true; if (it && seen.has(it.id)) { bad = true; r.querySelector('.qamt').innerHTML = '<span class="bad">दो बार · twice</span>'; } else if (it) seen.add(it.id);
    if (it && q > 0 && !r.querySelector('.qamt .bad')) valid.push(r);
  });
  const last = rs[rs.length - 1]; if (last && last.querySelector('.qitem').value.trim() && rs.length < 60) $('#qrows').insertAdjacentHTML('beforeend', rowHtml());
  let total = 0, noprice = 0;
  if (c && valid.length) {
    try {
      const m = await api('POST', '/api/orders/match', { customer_id: c.id, rows: valid.map(r => ({ SKU: r._it.sku, Qty: r._q })) });
      valid.forEach(r => { const l = m.lines.find(x => x.item_id === r._it.id), a = r.querySelector('.qamt'); if (l && l.rate) { a.textContent = inr(l.rate * r._q); total += l.rate * r._q; } else { a.innerHTML = '<span class="bad">भाव नहीं · no price</span>'; noprice++; } });
    } catch (e) { /* the price is a help only */ }
  }
  $('#qsum').innerHTML = valid.length ? `${valid.length} आइटम${total ? ' · GST से पहले ' + inr0(total) : ''}${noprice ? ` · <b class="bad">${noprice} का भाव नहीं, बिल नहीं बनेगा</b>` : ''}` : '';
  $('#qsave').disabled = !(c && valid.length && !bad);
}
const qSoon = () => { clearTimeout(qTimer); qTimer = setTimeout(() => qRefresh().catch(x => toast(x.message, true)), 350); };
IN.push(e => { if (e.target.closest && e.target.closest('form[data-form="orderquick"]')) qSoon(); });
CH.push(e => { if (e.target.closest && e.target.closest('form[data-form="orderquick"]')) qSoon(); });
A.qdel = d => { const r = window.event.target.closest('.qrow'); if (qRows().length > 1) r.remove(); else { r.querySelectorAll('input').forEach(i => { i.value = ''; }); } qSoon(); };
A.qrepeat = async () => {
  const c = M.q && M.q.cust; if (!c) return toast('पहले ग्राहक चुनिए · choose the customer first', true);
  const r = await api('GET', `/api/customers/${c.id}/last-order`); if (!r.order) return toast('इस ग्राहक का कोई पुराना ऑर्डर नहीं · no earlier order', true);
  $('#qrows').innerHTML = r.lines.map(l => rowHtml()).join('') + rowHtml();
  qRows().forEach((row, i) => { const l = r.lines[i]; if (l) { row.querySelector('.qitem').value = l.sku + ' — ' + l.name; row.querySelector('.qqty').value = l.qty; } });
  toast(r.order.number + ' से भरा गया · filled from ' + r.order.number); await qRefresh();
};
F.orderquick = async fd => {
  await qRefresh(); const c = M.q.cust; if (!c) throw new Error('Choose the customer');
  const lines = qRows().filter(r => r._it && r._q > 0).map(r => ({ item_id: r._it.id, req_qty: r._q }));
  if (!lines.length) throw new Error('Add at least one item');
  const r = await api('POST', '/api/orders', { customer_id: c.id, delivery_date: fd.get('delivery_date') || undefined, note: fd.get('src') + ' order', lines });
  toast(r.number + ' बन गया · created'); go('order', r.id);
};

/* ---------- change an order ---------- */
const order0 = V.order;
V.order = async id => {
  const html = await order0(id), o = await api('GET', '/api/orders/' + id);
  if (!can('operator') || !['new', 'allocated'].includes(o.status)) return html;
  if (!ITEMS.length) { const it = await api('GET', '/api/items'); ITEMS = it.filter(i => i.active !== 0); }
  const qty = l => l.req_qty || (l.unit_qty > 0 ? l.qty * l.unit_qty : l.qty);
  return html + `<form class="card noprint" data-form="orderedit" data-id="${id}">${dlItems()}<h3>${hi('ऑर्डर बदलें', 'Change this order')}</h3><p class="muted">पैकिंग शुरू होने से पहले तक बदल सकते हैं. Until packing starts. Stock is set aside again by itself.</p>
  <div id="erows">${o.lines.map(l => `<div class="qrow"><input class="qitem" value="${esc(l.sku + ' — ' + l.item)}" list="dl_items" aria-label="Item"><input class="qqty" type="number" min="0" step="any" value="${esc(qty(l))}" aria-label="Quantity"><span class="qunit muted">${esc(l.unit || '')}</span><span class="qamt"></span><button type="button" class="btn g sm" data-act="edel" aria-label="Remove">✕</button></div>`).join('')}${rowHtml().replace('qamt"></span><button type="button" class="btn g sm" data-act="qdel"', 'qamt"></span><button type="button" class="btn g sm" data-act="edel"')}</div>
  <div class="row"><div><label>${hi('डिलीवरी कब तक', 'Deliver by')}</label><input type="date" name="delivery_date" value="${esc(o.delivery_date || '')}"></div></div><p><button class="btn">${hi('बदलाव सेव करें', 'Save changes')}</button></p></form>`;
};
A.edel = () => { window.event.target.closest('.qrow').remove(); };
F.orderedit = async (fd, f) => {
  const lines = [...f.querySelectorAll('.qrow')].map(r => ({ it: itemOf(r.querySelector('.qitem').value), q: Number(r.querySelector('.qqty').value), t: r.querySelector('.qitem').value.trim() })).filter(x => x.t || x.q);
  for (const l of lines) if (!l.it) throw new Error(`"${l.t}" is not an item. Pick from the list.`);
  await api('PATCH', '/api/orders/' + f.dataset.id, { lines: lines.map(l => ({ item_id: l.it.id, qty: l.q })), delivery_date: fd.get('delivery_date') || '' });
  toast('ऑर्डर बदल गया · order changed'); render();
};
}
