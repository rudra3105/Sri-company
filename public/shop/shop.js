'use strict';
/* Sri Company customer website. One small file, no framework. */
(() => {
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: Math.round(n * 100) % 100 ? 2 : 0, maximumFractionDigits: 2 });
const ico = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const IC = {
  search: ico('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5"/>'),
  bag: ico('<path d="M5 8h14l-1 12H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>'),
  user: ico('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/>'),
  list: ico('<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/>'),
  receipt: ico('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>'),
  cash: ico('<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/>')
};
const SLOTS = { morning: 'Morning, 7 to 11', afternoon: 'Afternoon, 12 to 4', evening: 'Evening, 4 to 8' };
const STAGES = { placed: 'Order placed', preparing: 'Being prepared', dispatched: 'Dispatched', cancelled: 'Cancelled' };

const S = { info: null, user: null, token: null, cart: {}, known: new Map(), next: null, nav: '', lastCat: '', counts: {} };
try { S.token = localStorage.getItem('shop_token'); S.cart = JSON.parse(localStorage.getItem('shop_cart') || '{}') || {}; } catch (e) { S.cart = {}; }
const saveCart = () => { try { localStorage.setItem('shop_cart', JSON.stringify(S.cart)); } catch (e) {} };
const setToken = t => { S.token = t; try { t ? localStorage.setItem('shop_token', t) : localStorage.removeItem('shop_token'); } catch (e) {} };
const approved = () => !!(S.user && S.user.approved);

async function api(method, path, body) {
  const r = await fetch('/api/shop' + path, { method, headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let d = {}; try { d = await r.json(); } catch (e) {}
  if (r.status === 401 && S.token && path !== '/login') { setToken(null); S.user = null; }
  if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.');
  return d;
}
let tt;
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : ''); clearTimeout(tt); tt = setTimeout(() => { t.className = ''; }, 3200); }
const ymd = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const hue = s => { const k = Object.keys(S.counts).indexOf(s); if (k >= 0) return k % 8; let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 8; };
const day = (s, long) => { const d = new Date(String(s).slice(0, 10) + 'T00:00:00'); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', long ? { weekday: 'long', day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short', year: 'numeric' }); };
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

/* ---------- cart ---------- */
const cartCount = () => Object.keys(S.cart).length;
function totals() {
  let sub = 0, gst = 0, unpriced = 0;
  for (const l of Object.values(S.cart)) { if (l.price > 0) { sub += l.price * l.qty; gst += l.price * l.qty * (l.gst || 0) / 100; } else unpriced++; }
  return { sub, gst, total: sub + gst, unpriced };
}
function setQty(id, q) {
  q = Math.floor(Number(q));
  if (!(q > 0)) delete S.cart[id];
  else {
    const it = S.known.get(id), cur = S.cart[id];
    if (!cur && !it) return;
    S.cart[id] = { ...(cur || { name: it.name, unit: it.unit, image: it.image, cat: it.cat, price: it.price, gst: it.gst, stock: it.stock }), qty: Math.min(q, 100000) };
  }
  saveCart(); refreshCtl(id); refreshBadges(); refreshCartSlip();
}
function refreshBadges() {
  const n = cartCount(), t = totals();
  document.querySelectorAll('[data-cartn]').forEach(b => { b.textContent = n; b.classList.toggle('hidden', !n); });
  document.querySelectorAll('[data-carttot]').forEach(b => { b.textContent = t.sub > 0 ? inr(t.total) : ''; });
  document.querySelectorAll('[data-itemsn]').forEach(b => { b.textContent = plural(n, 'item'); });
  const bar = $('.obar'); if (bar) bar.classList.toggle('hidden', !n || S.nav !== 'shop');
}
const stepper = (id, qty, cls = '') => `<div class="step ${cls}"><button type="button" data-act="dec" data-id="${id}" aria-label="One less">−</button><input type="number" inputmode="numeric" min="0" value="${qty}" data-qty="${id}" aria-label="Quantity"><button type="button" data-act="inc" data-id="${id}" aria-label="One more">+</button></div>`;
const ctl = id => S.cart[id] ? stepper(id, S.cart[id].qty) : `<button type="button" class="btn add" data-act="add" data-id="${id}">Add</button>`;
function refreshCtl(id) { document.querySelectorAll(`.pc [data-ctl="${id}"]`).forEach(e => { e.innerHTML = ctl(id); }); }

/* ---------- pieces ---------- */
function pack(it) {
  const tag = it.stock === 'out' ? '<span class="pk-tag">Out of stock</span>' : it.stock === 'low' ? '<span class="pk-tag low">Few left</span>' : '';
  if (it.image) return `<div class="pk ph"><img src="${esc(it.image)}" alt="${esc(it.name)}" loading="lazy" width="400" height="400">${tag}</div>`;
  return `<div class="pk c${hue(it.cat || it.name)}" aria-hidden="true"><div class="pk-top"><span class="pk-seal">श्री</span><span class="pk-unit">per ${esc(it.unit)}</span></div><div><span class="pk-name">${esc(it.name)}</span>${it.brand ? `<span class="pk-brand">${esc(it.brand)}</span>` : ''}</div>${tag}</div>`;
}
function priceHtml(it) {
  if (it.price === undefined) return '<a class="ask" href="#/login">Sign in for rate</a>';
  if (!(it.price > 0)) return '<span class="ask mut">Rate on request</span>';
  return `<b>${inr(it.price)}</b><small>per ${esc(it.unit)}, +${it.gst}% GST</small>`;
}
function card(it) {
  S.known.set(it.id, it);
  const out = it.stock === 'out', ph = !!it.image;
  return `<li class="pc${out ? ' out' : ''}">${pack(it)}<div class="pc-b"><h3 class="pc-n${ph ? '' : ' sr'}">${esc(it.name)}</h3>${ph && it.brand ? `<p class="pc-m">${esc(it.brand)}</p>` : ''}<div class="pc-r"><div class="pc-p">${priceHtml(it)}</div><div class="pc-c" data-ctl="${it.id}">${ctl(it.id)}</div></div>${out ? '<span class="pc-o">Out of stock. We deliver it when it arrives.</span>' : ''}</div></li>`;
}
function gridHtml(items, heads) {
  let h = '';
  for (const it of items) {
    if (heads && it.cat !== S.lastCat) { h += `<li class="pg-h"><h2>${esc(it.cat)}</h2><span>${plural(S.counts[it.cat] || 0, 'item')}</span></li>`; S.lastCat = it.cat; }
    h += card(it);
  }
  return h;
}
const empty = (t, m, a = '') => `<div class="empty"><h3>${esc(t)}</h3><p class="mut">${esc(m)}</p>${a}</div>`;
const skel = n => '<div class="skel"></div>'.repeat(n);

/* The order slip. Same markup on the shop page, the order page and the confirmation. */
function slipLines(o) {
  return `<ul class="sl-list">${o.lines.map(l => `<li class="sl"><div class="sl-t"><span class="sl-n">${esc(l.name)}</span><span class="sl-lead"></span><span class="sl-a">${l.amount || l.rate ? inr(l.amount || l.rate * l.qty) : ''}</span></div><div class="sl-c"><span class="sl-r">${l.qty} ${esc(l.unit)}${l.rate ? ' at ' + inr(l.rate) : ''}</span></div></li>`).join('')}</ul>`;
}
function slipBody() {
  const lines = Object.entries(S.cart), t = totals();
  if (!lines.length) return '<p class="slip-empty">Nothing here yet. Press Add next to a product to start your order.</p>';
  return `<ul class="sl-list">${lines.map(([id, l]) => `<li class="sl"><div class="sl-t"><span class="sl-n">${esc(l.name)}</span><span class="sl-lead"></span><span class="sl-a">${l.price > 0 ? inr(l.price * l.qty) : ''}</span></div><div class="sl-c"><span class="sl-r">${l.price > 0 ? inr(l.price) + ' per ' + esc(l.unit) : 'Rate confirmed at billing'}</span>${stepper(id, l.qty, 'sm')}</div></li>`).join('')}</ul>
  ${t.sub > 0 ? `<div class="sl-s"><span>Subtotal</span><span>${inr(t.sub)}</span></div><div class="sl-s"><span>GST, estimate</span><span>${inr(t.gst)}</span></div><div class="sl-s tot"><span>Total</span><span>${inr(t.total)}</span></div>${t.unpriced ? '<p class="sl-note">Some rates are confirmed at billing.</p>' : ''}` : '<p class="sl-note">Rates show once your account is approved.</p>'}`;
}
function refreshCartSlip() {
  if (route().path !== '/cart' || !$('#cartslip')) return;
  if (!cartCount()) return renderCart();
  $('#cartslip').innerHTML = cartSlip(); refreshBadges();
}

function searchBox(v, cls) {
  return `<form class="find ${cls}" data-form="search" role="search"><input name="q" value="${esc(v)}" placeholder="Search products" aria-label="Search products" autocomplete="off"><button aria-label="Search">${IC.search}</button></form>`;
}
function shell(main, nav) {
  S.nav = nav;
  const i = S.info || {}, n = cartCount(), on = k => nav === k ? ' class="on"' : '';
  $('#app').innerHTML = `<a class="skip" href="#/shop">Skip to products</a>${i.enabled === false ? '<div class="pause">Online ordering is paused for a short while. Please call us to place an order.</div>' : ''}
  <header class="top"><div class="wrap top-in"><a class="brand" href="#/" aria-label="Sri Company home"><img src="/logo.png" alt="Sri Company" width="96" height="38"></a>
  <nav class="tnav" aria-label="Main"><a href="#/"${on('shop')}>Products</a><a href="#/orders"${on('orders')}>My orders</a></nav>${searchBox('', 'find-d').replace('value=""', `value="${esc(route().q.q || '')}"`)}<span class="grow"></span>
  <a class="who" href="#/account" aria-label="Account">${IC.user}<span>${S.user ? esc(S.user.name.split(' ')[0]) : 'Sign in'}</span></a>
  <a class="bag" href="#/cart" aria-label="Your order">${IC.bag}<span>Order</span><b class="${n ? '' : 'hidden'}" data-cartn>${n}</b><i data-carttot></i></a></div></header>
  <main id="main">${main}</main>
  <footer class="foot"><span class="glyph" aria-hidden="true">श्री</span><div class="wrap foot-in"><div><img src="/logo.png" alt="Sri Company" width="106" height="42"><p class="mt12">${esc(i.tagline || '')}</p></div>
  <div><h4>Contact</h4>${i.phone ? `<p><a href="tel:${esc(i.phone)}">${esc(i.phone)}</a></p>` : ''}${i.email ? `<p><a href="mailto:${esc(i.email)}">${esc(i.email)}</a></p>` : ''}<p>${esc([i.address, i.city].filter(Boolean).join(', '))}</p></div>
  <div><h4>Paying and billing</h4><p>Pay cash when your order arrives.</p><p>Every order comes with a GST invoice.</p></div></div>
  <div class="copy">© 2026 Sri Company. All rights reserved. Developed By <a href="https://www.webriseglobal.com" target="_blank" rel="noopener noreferrer">Webrise Global</a></div></footer>
  <a class="obar hidden" href="#/cart"><span class="n" data-itemsn>${plural(n, 'item')}</span><span class="t" data-carttot></span><span class="go">View order</span></a>
  <nav class="tabs" aria-label="Main"><a href="#/"${on('shop')}>${IC.list}Products</a><a href="#/orders"${on('orders')}>${IC.receipt}Orders</a><a href="#/account"${on('account')}>${IC.user}${S.user ? 'Account' : 'Sign in'}</a></nav>`;
  refreshBadges(); window.scrollTo(0, 0);
}

/* ---------- router ---------- */
function route() {
  const h = (location.hash || '#/').slice(1), [p, qs] = h.split('?'), q = {};
  for (const [k, v] of new URLSearchParams(qs || '')) q[k] = v;
  const parts = p.split('/').filter(Boolean);
  return { path: '/' + (parts[0] || ''), id: parts[1], q };
}
const go = h => { if (location.hash === h) go2(); else location.hash = h; };
async function go2() {
  const r = route();
  try {
    if (r.path === '/' || r.path === '/shop') return await viewShop(r.q);
    if (r.path === '/cart' || r.path === '/checkout') return await viewCart();
    if (r.path === '/done') return await viewDone(r.id);
    if (r.path === '/orders') return await viewOrders();
    if (r.path === '/order') return await viewOrder(r.id);
    if (r.path === '/account') return viewAccount();
    if (r.path === '/login') return viewLogin();
    if (r.path === '/register') return viewRegister();
    return await viewShop({});
  } catch (e) { shell(`<div class="wrap page">${empty('Something went wrong', e.message, '<a class="btn" href="#/">Back to products</a>')}</div>`, ''); }
}

/* ---------- views ---------- */
const PAGE = 40;
async function viewShop(q) {
  const qs = encodeURIComponent(q.q || ''), cs = encodeURIComponent(q.cat || ''), home = !q.q && !q.cat;
  const [c, usual] = await Promise.all([api('GET', `/catalog?size=${PAGE}&page=1&q=${qs}&cat=${cs}`), approved() && home ? api('GET', '/frequent').catch(() => []) : []]);
  if (!['/', '/shop'].includes(route().path)) return;
  S.counts = Object.fromEntries(c.categories.map(x => [x.name, x.n])); S.lastCat = ''; S.page = 1;
  const cur = q.cat || '', u = S.user;
  const href = n => '#/shop' + (n ? '?cat=' + encodeURIComponent(n) : '');
  const hr = new Date().getHours(), greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const top = !home ? '' : u ? `<section class="welcome"><div class="wrap welcome-in"><div><h1>${greet}, ${esc(u.name.split(' ')[0])}</h1><p>${u.business ? esc(u.business) + '. ' : ''}Choose what you need and we deliver.</p></div><div class="emblem" aria-hidden="true"><span class="glyph">श्री</span></div></div></section>`
    : `<section class="hero"><div class="wrap hero-in"><div class="hero-t"><div class="emblem" aria-hidden="true"><span class="glyph">श्री</span></div><h1 class="mt16">The pantry behind Hyderabad’s kitchens.</h1><p>Spices, flours, oils, dry fruits and bakery supplies for restaurants, cafes, bakeries and shops. Sign in to see your rates and pay cash on delivery.</p><div class="acts"><a class="btn gold" href="#/login">Sign in</a><a class="btn line-l" href="#/register">Create an account</a></div></div><div class="hero-m" aria-hidden="true"><div class="emblem lg"><span class="glyph">श्री</span></div></div></div></section>`;
  const head = q.q ? `<div class="lhead"><h1>Results for “${esc(q.q)}”</h1><p>${plural(c.total, 'product')}</p></div>` : q.cat ? `<div class="lhead"><h1>${esc(q.cat)}</h1><p>${plural(c.total, 'product')}</p></div>` : '';
  shell(`${top}<nav class="cats" aria-label="Categories"><div class="wrap cats-in"><a href="${href('')}" class="${cur ? '' : 'on'}">All products</a>${c.categories.map(x => `<a href="${href(x.name)}" class="${cur === x.name ? 'on' : ''}">${esc(x.name)}</a>`).join('')}</div></nav>
  <div class="wrap">${searchBox(q.q || '', 'find-m')}${u && !approved() ? '<div class="note">Your account is waiting for approval. You can browse now. Rates and ordering open as soon as we approve it.</div>' : ''}${head}
  ${usual.length ? `<section class="sec"><div class="sec-h"><h2>Your usual items</h2></div><ul class="pgrid">${usual.slice(0, 8).map(card).join('')}</ul></section>` : ''}
  ${home && c.categories.length > 1 ? `<section class="sec"><div class="sec-h"><h2>Shop by category</h2></div><div class="ctgrid">${c.categories.map((x, k) => `<a class="ct c${k % 8}" href="${href(x.name)}"><span class="pk-seal" aria-hidden="true">श्री</span><div><h3>${esc(x.name)}</h3><span class="n">${plural(x.n, 'product')}</span></div></a>`).join('')}</div></section>` : ''}
  <section class="sec">${home ? `<div class="sec-h"><h2>All products</h2><span class="mut small">${plural(c.total, 'product')}</span></div>` : ''}${c.items.length ? `<ul class="pgrid" id="rows">${gridHtml(c.items, !q.cat)}</ul><div class="more ${c.more ? '' : 'hidden'}" id="more"><button class="btn line" data-act="more">Show more products</button></div>` : empty('Nothing found', 'Try a different word, or pick a category.', '<a class="btn" href="#/shop">See all products</a>')}</section></div>
  ${!u && home ? `<section class="how"><div class="wrap"><h2>How ordering works</h2><ol class="hw"><li><b>1</b><h3>Choose your items</h3><p>Add what you need from the range. Sign in to see your own rates.</p></li><li><b>2</b><h3>Pick a delivery day</h3><p>Tell us the day and a time that suits your kitchen.</p></li><li><b>3</b><h3>Pay cash on delivery</h3><p>Pay our delivery person when the order arrives. A GST invoice comes with it.</p></li></ol></div></section>` : ''}`, 'shop');
}

function cartSlip() {
  const ok = approved(), n = cartCount();
  return `<div class="slip"><h2>Your order</h2><p class="sub">${plural(n, 'item')}</p>${slipBody()}${ok ? `<button class="btn block only-d" form="orderform" id="placebtn">Place order<b data-carttot></b></button>` : ''}</div>`;
}
async function viewCart() {
  const ids = Object.keys(S.cart);
  if (ids.length) { // refresh prices and drop anything that is no longer sold
    try { const c = await api('GET', '/catalog?ids=' + ids.join(',')), by = new Map(c.items.map(i => [String(i.id), i]));
      for (const id of ids) { const i = by.get(id); if (!i) { delete S.cart[id]; continue; } S.known.set(+id, i); Object.assign(S.cart[id], { name: i.name, unit: i.unit, image: i.image, price: i.price, gst: i.gst, stock: i.stock }); }
      saveCart(); } catch (e) { /* show what we have */ }
  }
  renderCart();
}
function renderCart() {
  const i = S.info || {}, lines = Object.entries(S.cart), u = S.user;
  if (!lines.length) return shell(`<div class="wrap page"><h1>Your order</h1>${empty('Your order is empty', 'Add products from the list and they will show up here.', '<a class="btn" href="#/">Browse products</a>')}</div>`, 'cart');
  let left;
  if (!u) left = `<div class="signin-box"><h2>Sign in to place your order</h2><p class="mut mt8">Your items are saved. Sign in or create an account and come straight back to this page.</p><div class="acts"><a class="btn" href="#/login" data-next="#/cart">Sign in</a><a class="btn line" href="#/register" data-next="#/cart">Create an account</a></div></div>`;
  else if (!approved()) left = `<div class="signin-box"><h2>Your account is waiting for approval</h2><p class="mut mt8">We check every new business before the first order. This is usually done within a few hours.${i.phone ? ` Call us on <a href="tel:${esc(i.phone)}">${esc(i.phone)}</a> to speed it up.` : ''}</p></div>`;
  else {
    const minD = ymd(i.lead_days ?? 1), maxD = ymd(i.days_ahead ?? 7), t = totals();
    left = `<form id="orderform" data-form="order"><h2>Delivery</h2>
    <div class="fld"><label for="f_addr">Delivery address</label><textarea id="f_addr" name="address" required minlength="8" maxlength="300" autocomplete="street-address">${esc([u.address, u.city, u.pincode].filter(Boolean).filter((x, k, a) => !a.slice(0, k).join(' ').toLowerCase().includes(String(x).toLowerCase())).join(', '))}</textarea></div>
    <div class="two"><div class="fld"><label for="f_date">Delivery date</label><input id="f_date" name="delivery_date" type="date" required min="${minD}" max="${maxD}" value="${minD}"></div></div>
    <div class="fld"><span class="lab">Preferred time</span><div class="seg"><label><input type="radio" name="slot" value="" checked><span>Any time</span></label>${Object.entries(SLOTS).map(([k, v]) => `<label><input type="radio" name="slot" value="${k}"><span>${v}</span></label>`).join('')}</div></div>
    <div class="fld"><label for="f_note">Note for us (optional)</label><textarea id="f_note" name="note" maxlength="300" placeholder="Gate number, contact person, anything we should know"></textarea></div>
    <div class="paynote">${IC.cash}<div><b>Cash on delivery</b><p class="mut small">${esc(i.cod_note || 'Pay the delivery person in cash when your order arrives.')} The final amount is on your GST invoice.</p></div></div>
    <div id="oerr"></div>
    <div class="placebar only-m"><button class="btn block" form="orderform" id="placebtn2">Place order<b data-carttot></b></button></div></form>`;
  }
  shell(`<div class="wrap page"><h1>Place your order</h1><div class="cart"><aside class="cart-r" id="cartslip">${cartSlip()}</aside><div class="cart-l">${left}</div></div></div>`, 'cart');
}
async function viewDone(id) {
  if (!S.user) return go('#/login');
  const o = await api('GET', '/orders/' + encodeURIComponent(id));
  shell(`<div class="wrap page"><div class="done"><div class="slip"><span class="stamp"><b>COD</b><span>Cash on delivery</span></span><h1>Order placed</h1><p class="sub">Order ${esc(o.number)}</p>
  <dl><dt>Delivery</dt><dd>${esc(day(o.delivery_date, true))}${o.delivery_slot ? ', ' + esc(SLOTS[o.delivery_slot] || '') : ''}</dd><dt>Payment</dt><dd>${esc(o.cod_note || 'Pay cash to the delivery person.')}</dd></dl>
  ${slipLines(o)}${o.est_total ? `<div class="sl-s tot"><span>Estimated total</span><span>${inr(o.est_total)}</span></div>` : ''}<p class="sl-note">The final amount is on your GST invoice.</p></div>
  <div class="acts"><a class="btn" href="#/order/${o.id}">View order</a><a class="btn line" href="#/">Keep shopping</a></div></div></div>`, 'orders');
}
async function viewOrders() {
  if (!S.user) { S.next = '#/orders'; return go('#/login'); }
  shell('<div class="wrap page"><h1>My orders</h1><div id="ob">' + skel(3) + '</div></div>', 'orders');
  const os = await api('GET', '/orders');
  if (route().path !== '/orders') return;
  $('#ob').innerHTML = !approved() ? empty('Waiting for approval', 'Your orders will show here once your account is approved.') : os.length ? `<div class="ords">${os.map(o => `<a class="ord" href="#/order/${o.id}"><span class="ord-no">${esc(o.number)}</span><span class="ord-d">${esc(day(o.created_at))}, ${plural(o.n, 'item')}${o.delivery_date ? '. Delivery ' + esc(day(o.delivery_date)) : ''}</span><span class="ord-t">${o.total ? inr(o.total) : ''}</span><span class="ord-s"><span class="st st-${o.stage}">${esc(STAGES[o.stage])}</span></span></a>`).join('')}</div>` : empty('No orders yet', 'Orders you place show up here, with their delivery status.', '<a class="btn" href="#/">Browse products</a>');
}
async function viewOrder(id) {
  if (!S.user) { S.next = '#/order/' + id; return go('#/login'); }
  const o = await api('GET', '/orders/' + encodeURIComponent(id)), at = ['placed', 'preparing', 'dispatched'].indexOf(o.stage);
  shell(`<div class="wrap page"><a class="back" href="#/orders">All orders</a><h1>${esc(o.number)}</h1><p class="mt8"><span class="st st-${o.stage}">${esc(STAGES[o.stage])}</span></p>
  <div class="det"><div>${o.stage === 'cancelled' ? '<div class="track x"><div class="on">Cancelled</div><div></div><div></div></div>' : `<div class="track"><div class="${at >= 0 ? 'on' : ''}">Placed</div><div class="${at >= 1 ? 'on' : ''}">Preparing</div><div class="${at >= 2 ? 'on' : ''}">Dispatched</div></div>`}
  <div class="slip">${slipLines(o)}${o.invoice ? `<div class="sl-s tot"><span>Invoice total</span><span>${inr(o.invoice.total)}</span></div>` : o.est_total ? `<div class="sl-s tot"><span>Estimated total</span><span>${inr(o.est_total)}</span></div>` : ''}</div></div>
  <div><dl class="kv"><div><dt>Delivery date</dt><dd>${esc(day(o.delivery_date))}</dd></div>${o.delivery_slot ? `<div><dt>Time</dt><dd>${esc(SLOTS[o.delivery_slot] || '')}</dd></div>` : ''}<div><dt>Payment</dt><dd>Cash on delivery</dd></div>${o.invoice ? `<div><dt>Invoice</dt><dd>${esc(o.invoice.number)}</dd></div>` : ''}</dl>
  ${o.address ? `<p class="block-t">Delivering to</p><p class="block-p">${esc(o.address)}</p>` : ''}${o.note ? `<p class="block-t">Your note</p><p class="block-p">${esc(o.note)}</p>` : ''}
  <div class="btnrow"><button class="btn" data-act="reorder" data-id="${o.id}">Order these again</button>${o.can_cancel ? `<button class="btn red" data-act="cancel" data-id="${o.id}">Cancel order</button>` : ''}</div></div></div></div>`, 'orders');
  M.order = o;
}
const M = {};
const authSide = (h, p) => `<aside class="auth-side"><span class="glyph" aria-hidden="true">श्री</span><img src="/logo.png" alt="Sri Company" width="142" height="56"><div><h2>${h}</h2><p>${p}</p></div></aside>`;
function viewLogin() {
  if (S.user) return go('#/account');
  shell(`<div class="auth">${authSide('Your usual order, ready in a minute.', 'Sign in to see your rates, repeat what you buy every week and follow each delivery.')}<div class="auth-main"><h1>Sign in</h1><p class="mut">Use the mobile number you registered with.</p><form data-form="login"><div class="fld"><label for="l_ph">Mobile number</label><input id="l_ph" name="phone" inputmode="numeric" autocomplete="username" required maxlength="14" placeholder="10 digit mobile number"></div><div class="fld"><label for="l_pw">Password</label><input id="l_pw" name="password" type="password" autocomplete="current-password" required></div><div id="lerr"></div><button class="btn block">Sign in</button></form><p class="auth-alt">New here? <a href="#/register">Create an account</a>.<br>Forgot your password? Call us and we will reset it.</p></div></div>`, 'account');
}
function viewRegister() {
  if (S.user) return go('#/account');
  shell(`<div class="auth">${authSide('Open a trade account.', 'We check every new business before the first order. This is usually done within a few hours.')}<div class="auth-main"><h1>Create your account</h1><p class="mut">For restaurants, cafes, bakeries and shops.</p><form data-form="register"><div class="fld"><label for="r_n">Your name</label><input id="r_n" name="name" required maxlength="80" autocomplete="name"></div><div class="fld"><label for="r_b">Business name</label><input id="r_b" name="business" maxlength="100" autocomplete="organization"></div><div class="fld"><label for="r_p">Mobile number</label><input id="r_p" name="phone" inputmode="numeric" required maxlength="14" autocomplete="tel" placeholder="10 digit mobile number"></div><div class="fld"><label for="r_e">Email (optional)</label><input id="r_e" name="email" type="email" maxlength="100" autocomplete="email"></div><div class="fld"><label for="r_a">Delivery address</label><textarea id="r_a" name="address" required maxlength="300" autocomplete="street-address"></textarea></div><div class="two"><div class="fld"><label for="r_c">City</label><input id="r_c" name="city" maxlength="60" value="Hyderabad"></div><div class="fld"><label for="r_z">Pincode</label><input id="r_z" name="pincode" inputmode="numeric" maxlength="6" pattern="[0-9]{6}"></div></div><div class="fld"><label for="r_g">GSTIN (optional)</label><input id="r_g" name="gstin" maxlength="15" autocapitalize="characters"></div><div class="fld"><label for="r_w">Password, 8 or more characters</label><input id="r_w" name="password" type="password" minlength="8" required autocomplete="new-password"></div><div id="rerr"></div><button class="btn block">Create account</button></form><p class="auth-alt">Already have an account? <a href="#/login">Sign in</a>.</p></div></div>`, 'account');
}
function viewAccount() {
  if (!S.user) return viewLogin();
  const u = S.user;
  shell(`<div class="wrap page"><h1>My account</h1>${approved() ? '' : '<div class="note">Your account is waiting for approval. You can browse now. Rates and ordering open as soon as we approve it.</div>'}<div class="acct"><form data-form="profile"><h2>Details</h2><div class="fld"><label for="a_n">Name</label><input id="a_n" name="name" value="${esc(u.name)}" required></div><div class="fld"><label for="a_b">Business name</label><input id="a_b" name="business" value="${esc(u.business || '')}"></div><div class="fld"><label for="a_m">Mobile number</label><input id="a_m" value="${esc(u.phone)}" disabled></div><div class="fld"><label for="a_e">Email</label><input id="a_e" name="email" type="email" value="${esc(u.email || '')}"></div><div class="fld"><label for="a_a">Delivery address</label><textarea id="a_a" name="address">${esc(u.address || '')}</textarea></div><div class="two"><div class="fld"><label for="a_c">City</label><input id="a_c" name="city" value="${esc(u.city || '')}"></div><div class="fld"><label for="a_z">Pincode</label><input id="a_z" name="pincode" value="${esc(u.pincode || '')}" inputmode="numeric" maxlength="6"></div></div><div class="fld"><label for="a_g">GSTIN</label><input id="a_g" name="gstin" value="${esc(u.gstin || '')}" maxlength="15"></div><div id="perr"></div><button class="btn">Save details</button></form>
  <div><form data-form="password"><h2>Password</h2><div class="fld"><label for="p_o">Current password</label><input id="p_o" name="old" type="password" autocomplete="current-password" required></div><div class="fld"><label for="p_n">New password</label><input id="p_n" name="password" type="password" minlength="8" autocomplete="new-password" required></div><div id="pwerr"></div><button class="btn line">Change password</button></form><hr><p class="mt16"><button class="tbtn red" data-act="logout">Sign out</button></p></div></div></div>`, 'account');
}

/* ---------- events ---------- */
document.addEventListener('click', async e => {
  const nx = e.target.closest('[data-next]'); if (nx) S.next = nx.dataset.next;
  const t = e.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act, id = Number(t.dataset.id);
  try {
    if (a === 'add') setQty(id, 1);
    else if (a === 'inc') setQty(id, (S.cart[id] ? S.cart[id].qty : 0) + 1);
    else if (a === 'dec') setQty(id, (S.cart[id] ? S.cart[id].qty : 0) - 1);
    else if (a === 'more') {
      t.disabled = true; S.page++; const q = route().q;
      const c = await api('GET', `/catalog?size=${PAGE}&page=${S.page}&q=${encodeURIComponent(q.q || '')}&cat=${encodeURIComponent(q.cat || '')}`);
      $('#rows').insertAdjacentHTML('beforeend', gridHtml(c.items, !q.cat)); if (!c.more) $('#more').classList.add('hidden'); t.disabled = false;
    } else if (a === 'logout') { try { await api('POST', '/logout'); } catch (x) {} setToken(null); S.user = null; toast('Signed out'); go('#/'); }
    else if (a === 'reorder') { for (const l of M.order.lines) { const it = S.known.get(l.item_id) || { name: l.name, unit: l.unit, image: l.image, cat: l.cat }; S.known.set(l.item_id, { id: l.item_id, ...it }); setQty(l.item_id, Math.max(1, Math.round(l.qty))); } toast('Items added to your order'); go('#/cart'); }
    else if (a === 'cancel') { if (!confirm('Cancel this order?')) return; await api('POST', `/orders/${id}/cancel`); toast('Order cancelled'); go2(); }
  } catch (x) { toast(x.message, true); if (t.disabled) t.disabled = false; }
});
document.addEventListener('change', e => { const t = e.target; if (t.dataset && t.dataset.qty) setQty(Number(t.dataset.qty), t.value); });
document.addEventListener('submit', async e => {
  const f = e.target.closest('form[data-form]'); if (!f) return; e.preventDefault();
  const n = f.dataset.form, fd = Object.fromEntries(new FormData(f).entries()), box = f.querySelector('[id$=err]');
  const btns = [...f.querySelectorAll('button:not([type=button])'), ...(f.id ? document.querySelectorAll(`button[form="${f.id}"]`) : [])];
  const fail = m => { if (box) box.innerHTML = `<div class="err" role="alert">${esc(m)}</div>`; else toast(m, true); };
  btns.forEach(b => { b.disabled = true; });
  try {
    if (n === 'search') return go('#/shop?q=' + encodeURIComponent(fd.q || ''));
    if (n === 'login' || n === 'register') {
      const r = await api('POST', '/' + n, fd); setToken(r.token); S.user = r.user;
      toast(n === 'register' ? (r.user.approved ? 'Welcome. Your account is ready.' : 'Account created. We will approve it shortly.') : 'Welcome back, ' + r.user.name.split(' ')[0]);
      const nx = S.next || '#/'; S.next = null; return go(nx);
    }
    if (n === 'order') {
      const lines = Object.entries(S.cart).map(([id, l]) => ({ item_id: Number(id), qty: l.qty }));
      const r = await api('POST', '/orders', { lines, delivery_date: fd.delivery_date, slot: fd.slot, address: fd.address, note: fd.note });
      S.cart = {}; saveCart(); return go('#/done/' + r.id);
    }
    if (n === 'profile') { S.user = { ...S.user, ...(await api('PUT', '/me', fd)) }; toast('Details saved'); }
    if (n === 'password') { await api('POST', '/password', fd); f.reset(); toast('Password changed'); }
  } catch (x) { fail(x.message); }
  btns.forEach(b => { b.disabled = false; });
});
window.addEventListener('hashchange', go2);

(async () => {
  try { S.info = await api('GET', '/info'); } catch (e) { S.info = { name: 'Sri Company', enabled: true }; }
  if (S.token) { try { S.user = await api('GET', '/me'); } catch (e) { S.user = null; } }
  go2();
})();
})();
