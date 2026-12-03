/* The way the software is used: Today, a picker's own screen with a countdown, pick tasks, order history, one clear order page, delivery.
   Plugs in after route.js. English only. */
(prev => { window.WMS_EXT = K => { prev && prev(K); extSimple(K); }; })(window.WMS_EXT);
function extSimple(K) {
'use strict';
const { $, esc, api, toast, bt, bd, opts, can, go, render, dialog, yes, ask, V, A, F, M, MODULES, PARENT, CH, IN } = K;
const inr0 = n => '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN');
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const key = s => String(s == null ? '' : s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
const dmy = d => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';
const me0 = () => K.me;
const mod = id => MODULES.find(m => m[0] === id);
const mmss = s => { s = Math.round(s); const a = Math.abs(s); return (s < 0 ? '-' : '') + String(Math.floor(a / 60)).padStart(2, '0') + ':' + String(a % 60).padStart(2, '0'); };
const hm = iso => iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';

/* ---------- menus ---------- */
mod('out')[2].unshift(['punch', 'New order']);
const FULL = MODULES.map(m => [m[0], m[1], m[2].map(t => t.slice())]);
const fm = id => FULL.find(m => m[0] === id);
fm('work')[2].unshift(['w_tasks', 'Pick tasks']);
fm('work')[2].unshift(['mypick', 'My picking']);
if (fm('set')) fm('set')[2].push(['set_auto', 'Automation']);
const simpleMenu = () => {
  const u = me0() || {}, picker = !!u.picker && !can('manager');
  if (picker) return [['pick', 'My picking', [['mypick', 'My picking'], ['w_pick', 'Pack scan']]], ['orders', 'Orders', [['orders', 'Order history']]]];
  return [
    ['home', 'Today', [['today', 'Today']]],
    ['orders', 'Orders', [['punch', 'New order'], ['orders', 'Order history'], ['route', 'Delivery route']]],
    ['work', 'Warehouse', [['w_tasks', 'Pick tasks'], ['w_pick', 'Pack'], ['w_dispatch', 'Dispatch check and gate'], ['w_receive', 'Receive stock'], ['w_putaway', 'Put away'], ['w_return', 'Returns']]],
    ['bill', 'Billing', fm('bill')[2]],
    ['stock', 'Stock', [['stock', 'Stock'], ['receiving', 'Supplier arrivals'], ['pos', 'Purchase orders']]],
    ...(fm('set') ? [['set', 'Setup', fm('set')[2]]] : [])
  ];
};
let simple = true; try { simple = localStorage.getItem('wms_menu') !== 'full'; } catch (e) {}
function applyMenu() { MODULES.length = 0; MODULES.push(...(simple ? simpleMenu() : FULL)); M.menu = simple ? 'simple' : 'full'; }
window.WMS_MENU = applyMenu;
applyMenu();
const dash0 = V.dashboard;
V.dashboard = (...a) => { applyMenu(); return (me0() && me0().picker && !can('manager')) ? V.mypick() : simple ? V.today(...a) : dash0(...a); };
A.menu = () => { simple = !simple; try { localStorage.setItem('wms_menu', simple ? 'simple' : 'full'); } catch (e) {} applyMenu(); render(true); };

/* ---------- shared pieces ---------- */
const AUTO = '<span class="chip auto">Automatic</span>', YOU = '<span class="chip you">You do this</span>';
const go1 = (v, t, cls = 'btn') => `<button class="${cls}" data-act="go" data-v="${v}">${t}</button>`;
const TONE = { placed: 'pending', hold: 'high', picking: 'pending', noinvoice: 'high', review: 'high', ready: 'pending', gate: 'pending', out: 'pending', delivered: 'pending', paid: 'done', cancelled: 'high' };
const stageChip = o => bt(TONE[o.stage] || 'neutral', o.stage_label);
const cd = t => t && t.status === 'picking' && t.due_at ? `<span class="cd" data-due="${esc(t.due_at)}" data-total="${t.allowed_sec || 600}">--:--</span>` : '';
setInterval(() => {
  document.querySelectorAll('[data-w]').forEach(e => { e.style.width = e.dataset.w + '%'; });
  document.querySelectorAll('.cd').forEach(el => {
    const left = (Date.parse(el.dataset.due) - Date.now()) / 1000, total = +el.dataset.total || 600;
    el.textContent = mmss(left); el.classList.toggle('late', left < 0); el.classList.toggle('warn', left >= 0 && left < Math.min(120, total * 0.25));
    const bar = el.closest('.cdbox'); if (bar) { const i = bar.querySelector('.cdbar i'); if (i) { i.style.width = Math.max(0, Math.min(100, left / total * 100)) + '%'; i.className = left < 0 ? 'late' : left < Math.min(120, total * 0.25) ? 'warn' : ''; } }
  });
}, 1000);
const lvl = (n, name) => `<span class="lvl l${n}">Level ${n}${name ? ' · ' + esc(name) : ''}</span>`;
const LEVEL_NAMES = ['', 'Trainee', 'Picker', 'Skilled', 'Expert', 'Master'];
function pickLine(p) {
  if (!p || p.status === 'cancelled') return '';
  if (p.status === 'unassigned') return '<br><small class="bad">Waiting for a picker</small>';
  return `<br><small class="muted">Picker: <b>${esc(p.picker || '')}</b>${p.status === 'picking' ? ' (picking ' + (cd(p)) + ')' : p.status === 'done' ? ' (done)' : ' (next up)'}</small>`;
}
/* The one button that moves an order forward. */
function nextBtn(o, cls = 'btn sm') {
  const n = o.next; if (!n) return '';
  const id = o.id, att = {
    pay: can('manager') ? `data-act="paycust" data-a="${o.customer_id}"` : '', approve: can('manager') ? `data-act="open" data-v="order" data-a="${id}"` : '',
    deliver: `data-act="deliver" data-a="${id}"`, gate: `data-act="open" data-v="order" data-a="${id}"`, check: `data-act="godispatch" data-a="${id}"`,
    pick: can('manager') ? `data-act="go" data-v="w_tasks"` : `data-act="go" data-v="mypick"`, draft: `data-act="billnow" data-a="${id}"`, stock: `data-act="open" data-v="order" data-a="${id}"`, hold: `data-act="open" data-v="order" data-a="${id}"`
  }[n.act];
  if (!att) return n.act === 'approve' ? '<small class="muted">Waiting for the admin</small>' : '';
  if (n.act === 'pick' && o.pick && o.pick.status === 'unassigned') return can('manager') ? `<button class="${cls}" data-act="go" data-v="w_tasks">Assign a picker</button>` : '<small class="muted">Waiting for a picker</small>';
  if (n.act === 'pick') return `<small class="muted">${o.pick ? 'Picker: ' + esc(o.pick.picker || '') : 'Waiting for the picker'}</small>`;
  return `<button class="${cls}" ${att}>${esc(n.label)}</button>`;
}
const needsM = id => { M.w = Object.assign({ results: [], rack: '' }, M.w || {}, { order: String(id) }); };
A.gopack = d => { needsM(d.a); go('w_pick'); };
A.godispatch = d => { needsM(d.a); go('w_dispatch'); };
A.billnow = async d => { const r = await api('POST', `/api/orders/${d.a}/bill`); toast(r.existing ? 'The invoice already exists' : 'Draft invoice created'); go('order', d.a); };
/* The prices typed in the draft card, in the form the invoice needs. */
const priceLines = inv => inv.lines.map(l => {
  const r = document.querySelector(`input[data-k="rate"][data-i="${l.id}"]`), p = document.querySelector(`input[data-k="disc"][data-i="${l.id}"]`);
  return { item_id: l.item_id, description: l.description, hsn: l.hsn, qty: l.qty, unit: l.unit, gst_rate: l.gst_rate, rate: r && r.value !== '' ? Number(r.value) : l.rate, discount_pct: p && p.value !== '' ? Number(p.value) : l.discount_pct };
});
const savePrices = async id => {
  const inv = await api('GET', '/api/invoices/' + id);
  if (inv.status !== 'draft') throw new Error('This invoice is already approved. Use a credit note to change it.');
  await api('PUT', '/api/invoices/' + id, { lines: priceLines(inv) });
};
A.saveprices = async d => { await savePrices(d.a); toast('Prices saved'); render(); };
A.approve = async d => {
  const inv = (await api('GET', `/api/orders/${d.a}/review`)).invoice;
  if (inv && inv.status === 'draft' && document.querySelector('input[data-k="rate"]')) await savePrices(inv.id);
  const veh = ($('#appveh') || {}).value || '';
  const r = await api('POST', `/api/orders/${d.a}/approve`, { vehicle_no: veh.trim() || undefined });
  toast(`Invoice ${r.number} approved${r.einvoice ? ' and the e-invoice is created' : ''}.` + (r.warnings && r.warnings.length ? ' ' + r.warnings[0] : ''), !!(r.warnings && r.warnings.length)); render();
};
A.gatepass = async d => { const r = await api('POST', `/api/orders/${d.a}/gate-pass`, {}); toast('Gate pass ' + r.gate_pass + '. The order is out.'); render(); };
A.gateforce = async d => {
  if (!await yes('The order does not match its invoice. Passing it anyway is recorded under your name. Only do this if you have checked the goods yourself.', { ok: 'Pass anyway', danger: true })) return;
  const r = await api('POST', `/api/orders/${d.a}/gate-pass`, { force: true }); toast('Gate pass ' + r.gate_pass + ' (forced)'); render();
};
A.deliver = async d => {
  const fd = await dialog('Mark as delivered', '<label>Who received the goods? (optional)</label><input name="v" autocomplete="off" placeholder="Name of the person">', { ok: 'Delivered' }); if (!fd) return;
  const who = String(fd.get('v') || '').trim();
  await api('POST', `/api/orders/${d.a}/delivered`, { received_by: who || undefined }); toast('Marked as delivered'); render();
};
A.quickship = async d => {
  if (!await yes('This marks every container as packed and checked, approves the invoice and passes the gate, all without scanning. Use it only for testing, or when the goods have really left the godown.', { ok: 'Dispatch without scanning' })) return;
  try { const r = await api('POST', `/api/orders/${d.a}/dispatch-bill`); toast(`Dispatched. Invoice ${r.number || ''} approved.`); render(); }
  catch (x) { toast(/No containers/.test(x.message) ? 'No stock is set aside for this order, so it cannot be dispatched. Check the stock first.' : x.message, true); }
};

/* ---------- the picker's own screen ---------- */
let RD = null;
async function scanReader(godownName) {
  if (!RD) { const [rd, gd] = await Promise.all([api('GET', '/api/readers'), api('GET', '/api/godowns')]); RD = { rd, gd }; }
  const g = RD.gd.find(x => x.name === godownName), man = RD.rd.filter(r => r.kind === 'manual' && r.active);
  return man.find(r => g && r.godown_id === g.id) || man[0] || null;
}
V.mypick = async () => {
  const m = await api('GET', '/api/my-pick'), s = m.stats, L = s.level, c = m.current;
  M.mp = M.mp || {}; if (c) M.mp.task = c.id;
  const head = `<div class="card lvlcard"><div>${lvl(L.n, L.name)}<div class="xpbar"><i data-w="${L.pct}"></i></div><small class="muted">${L.xp} XP${L.next ? ` · ${L.to_next} more to reach Level ${L.next.n} (${esc(L.next.name)})` : ' · top level'}</small></div>
    <div class="mini"><div><b>${s.on_time_rate == null ? '-' : s.on_time_rate + '%'}</b><small>on time</small></div><div><b>${s.streak}</b><small>in a row</small></div><div><b>${s.sec_per_container ? mmss(s.sec_per_container) : '-'}</b><small>per container</small></div><div><b>${s.done_today}</b><small>done today</small></div></div></div>
    <p class="muted">Finish an order inside its time to earn XP. Higher levels get less time per order, so you move to the next level by being fast and accurate.</p>`;
  let cur = '<div class="card okc"><h3>No picking right now</h3><p>When an order is ready, it appears here by itself and the clock starts. Nothing to press.</p></div>';
  if (c) {
    const done = c.picks.filter(p => ['packed', 'verified', 'dispatched'].includes(p.status)).length, tot = c.picks.length;
    cur = `<div class="card cdbox big"><div class="cdhead"><div><small class="muted">Pick this order${c.priority === 'urgent' ? ' · <b class="bad">URGENT</b>' : ''}${c.stop_no ? ' · delivery stop ' + c.stop_no : ''}</small><h2>${esc(c.number)}</h2><div>${esc(c.customer)}${c.delivery_time ? ' · needs it by ' + esc(c.delivery_time) : ''}</div></div>
      <div class="cdtime">${cd(c)}<small class="muted">of ${mmss(c.allowed_sec || 0)} allowed</small></div></div><div class="cdbar"><i></i></div>
      <p><b>${done} of ${tot}</b> containers scanned at the packing table</p>
      <form data-form="mpscan" autocomplete="off" class="mpscan"><input id="mpcode" placeholder="Scan the tag of each container, then press Enter" aria-label="Container tag" autofocus><button class="btn">Scan</button></form>
      ${K.table([['Go to rack', p => `<span class="rack">${esc(p.location || '-')}</span><br><small class="muted">${esc(p.godown || '')}</small>`], ['Item', p => `<b>${esc(p.item)}</b><br><small class="muted">${esc(p.sku || '')}</small>`], ['Tag', p => `<code>${esc(p.code)}</code>`], ['Quantity', p => esc(p.qty + ' ' + (p.unit || ''))], ['Expiry', p => esc(p.expiry || '')], ['', p => ['packed', 'verified', 'dispatched'].includes(p.status) ? '<span class="tick">✓ Scanned</span>' : '<b>Pick</b>']], c.picks)}
      <p class="muted">The list is in walking order and the oldest expiry comes first. Scan the tag on each container you collect. When the last one is scanned the order is complete and the next one starts by itself.</p></div>`;
  }
  const q = m.queue.length ? `<div class="card"><h3>Next in your queue (${m.queue.length})</h3>${K.table([['Order', t => `<b>${esc(t.number)}</b>${t.priority === 'urgent' ? ' ' + bt('high', 'Urgent') : ''}`], ['Customer', t => esc(t.customer)], ['Containers', t => String(t.containers)], ['Time allowed', t => mmss(t.allowed_sec || 0)]], m.queue)}<p class="muted">The next order starts by itself when you finish the one in hand.</p></div>` : '';
  const rec = m.recent.length ? `<div class="card"><h3>Your last orders</h3>${K.table([['Order', t => esc(t.number)], ['Result', t => t.on_time == null ? '<small class="muted">no score</small>' : t.on_time ? bt('done', 'On time') : bt('high', 'Late')], ['Time used', t => t.started_at && t.done_at ? mmss((Date.parse(t.done_at) - Date.parse(t.started_at)) / 1000) + ' of ' + mmss(t.allowed_sec || 0) : ''], ['XP', t => t.xp_delta == null ? '' : (t.xp_delta > 0 ? '+' : '') + t.xp_delta]], m.recent)}</div>` : '';
  return `<h2>My picking</h2>${head}${cur}${q}${rec}`;
};
F.mpscan = async (fd, f) => {
  const code = String(fd.get('code') || ($('#mpcode') || {}).value || '').trim(); if (!code) return;
  const m0 = await api('GET', '/api/my-pick'), c = m0.current; if (!c) return toast('You have no order in hand', true);
  const rd = await scanReader(c.picks[0] && c.picks[0].godown); if (!rd) return toast('No scanning point is set up for this godown. Ask your manager.', true);
  const last = m0.recent[0] ? m0.recent[0].id : 0;
  const r = await api('POST', '/api/scan', { reader: rd.code, mode: 'pack', codes: [code.toUpperCase()] });
  const x = r.results && r.results[0], text = { ok: 'Scanned', duplicate: 'Already scanned', ignored: 'No change', rejected: 'Wrong container, put it back', unknown: 'This tag is not in the system' }[x && x.result] || 'Done';
  toast(text + (x && x.result === 'rejected' && x.detail ? ': ' + x.detail : ''), !x || ['rejected', 'unknown'].includes(x.result)); try { navigator.vibrate && navigator.vibrate(x && x.result === 'ok' ? 60 : [120, 60, 120]); } catch (e) {}
  const m1 = await api('GET', '/api/my-pick');
  if (m1.recent[0] && m1.recent[0].id !== last) { const d = m1.recent[0]; toast(`Order complete. ${d.on_time ? 'On time' : 'Late'}${d.xp_delta ? ', ' + (d.xp_delta > 0 ? '+' : '') + d.xp_delta + ' XP' : ''}.`, !d.on_time); }
  render(true);
};
setInterval(() => { if (K.view === 'mypick' && document.visibilityState === 'visible') { const i = $('#mpcode'); if (!i || !i.value) render(true); } }, 15000);

/* ---------- pick tasks: the manager's view ---------- */
const PSTAT = { unassigned: 'Waiting for a picker', assigned: 'Queued', picking: 'Picking', done: 'Done', cancelled: 'Cancelled' };
M.pt = M.pt || { f: 'open' };
V.w_tasks = async () => {
  const f = M.pt.f, q = f === 'mine' ? 'status=open&mine=1' : 'status=' + (f === 'done' ? 'done' : 'open');
  const [rows, c, pk, board] = await Promise.all([api('GET', '/api/pick-tasks?' + q), api('GET', '/api/pick-tasks/counts'), api('GET', '/api/pickers'), api('GET', '/api/pick-board')]);
  const mgr = can('manager'), auto = c.auto;
  const sel = t => `<select class="ptsel" aria-label="Picker">${t.assignee_id ? '' : '<option value="">Choose a picker</option>'}${pk.map(p => `<option value="${p.id}" ${p.id === t.assignee_id ? 'selected' : ''}>${esc(p.username)} (L${p.level}, ${p.open_tasks} open)</option>`).join('')}</select> <button class="btn sm" data-act="ptassign" data-a="${t.id}">${t.assignee_id ? 'Change' : 'Assign'}</button>`;
  const act = t => {
    const mine = t.assignee_id === me0().id, out = [];
    if (t.status === 'assigned' && mine) out.push(`<button class="btn sm" data-act="ptstart" data-a="${t.id}" data-o="${t.so_id}">Start now</button>`);
    if (['assigned', 'picking'].includes(t.status) && mine) out.push(go1('mypick', 'My picking', 'btn g sm'));
    if (t.status === 'picking' && mgr) out.push(`<button class="btn g sm" data-act="ptfinish" data-a="${t.id}">Mark done</button>`);
    if (mgr && ['unassigned', 'assigned', 'picking'].includes(t.status)) out.push(`<button class="btn g sm" data-act="ptprio" data-a="${t.id}" data-p="${t.priority === 'urgent' ? 'normal' : 'urgent'}">${t.priority === 'urgent' ? 'Make normal' : 'Make urgent'}</button>`);
    return out.join(' ');
  };
  const tabs = [['open', 'Open', c.unassigned + c.assigned + c.picking], ['mine', 'My tasks', c.mine], ['done', 'Done', c.done_today]];
  return `<h2>Pick tasks</h2><p class="lead">Every order with stock set aside gets a pick task. It goes to a picker by itself, the clock starts when the picker begins, and the time allowed depends on the work, the delivery route and the picker's level.</p>
  <div class="stats"><div class="stat ${c.unassigned ? 'bad' : ''}"><b>${c.unassigned}</b><span>Waiting for a picker</span></div><div class="stat"><b>${c.assigned + c.picking}</b><span>With pickers</span></div><div class="stat ${c.overdue ? 'bad' : ''}"><b>${c.overdue}</b><span>Running late</span></div><div class="stat ok"><b>${c.done_today}</b><span>Done today</span></div></div>
  ${pk.length ? '' : `<div class="note"><b>No pickers yet.</b> Open Setup, Users, and press "Make picker" next to the people who pick and pack.${can('admin') ? ' ' + go1('set_users', 'Go to Users', 'btn sm') : ''}</div>`}
  <div class="card noprint"><p>${auto ? `${AUTO} New tasks go to the least busy picker (the highest level for urgent orders), in route order.` : 'Automatic assigning is off. Assign each task yourself.'}</p>
  ${mgr ? `<p><button class="btn" data-act="ptauto">Assign all waiting tasks now</button> ${can('admin') ? go1('set_auto', 'Change the rules', 'btn g') : ''}</p>` : ''}</div>
  <div class="tabsrow noprint">${tabs.map(([k, l, n]) => `<button class="pill ${f === k ? 'on' : ''}" data-act="ptf" data-s="${k}">${l} <span class="n">${n}</span></button>`).join('')}</div>
  <div class="card">${K.table([['Order', t => `<b>${esc(t.number)}</b>${t.stop_no ? ' <small class="muted">stop ' + t.stop_no + '</small>' : ''}<br><small class="muted">${esc(t.customer)}</small>`], ['Work', t => `${t.containers} container(s)<br><small class="muted">${t.packed} scanned</small>`], ['Priority', t => t.priority === 'urgent' ? bt('high', 'Urgent') : bt('neutral', 'Normal')], ['Time', t => t.status === 'picking' ? `<span class="cdbox">${cd(t)}</span><br><small class="muted">of ${mmss(t.allowed_sec || 0)}</small>` : t.status === 'done' ? (t.on_time == null ? '' : t.on_time ? bt('done', 'On time') : bt('high', 'Late')) : t.allowed_sec ? `<small class="muted">${mmss(t.allowed_sec)} allowed</small>` : ''], ['Picker', t => (mgr && ['unassigned', 'assigned', 'picking'].includes(t.status) && pk.length ? sel(t) : esc(t.picker || '')) + (t.level ? ' ' + lvl(t.level) : '')], ['Status', t => bt(t.status === 'done' ? 'done' : t.status === 'unassigned' ? 'high' : 'pending', PSTAT[t.status])], ['', t => act(t)]], rows, null, f === 'mine' ? 'No pick tasks for you right now.' : f === 'done' ? 'Nothing finished yet today.' : 'No open pick tasks. New orders appear here by themselves once their stock is set aside.')}</div>
  ${board.length ? `<div class="card"><h3>Picker levels</h3>${K.table([['Picker', p => `<b>${esc(p.username)}</b>`], ['Level', p => lvl(p.level.n, p.level.name)], ['XP', p => String(p.xp)], ['On time', p => p.on_time_rate == null ? '' : p.on_time_rate + '%'], ['In a row', p => String(p.streak)], ['Per container', p => p.sec_per_container ? mmss(p.sec_per_container) : ''], ['Done today', p => String(p.done_today)], ['Open', p => String(p.open_tasks)]], board)}</div>` : ''}`;
};
A.ptf = d => { M.pt.f = d.s; render(); };
A.ptassign = async d => { const v = window.event.target.closest('tr').querySelector('.ptsel').value; if (!v) return toast('Choose a picker first', true); const r = await api('POST', `/api/pick-tasks/${d.a}/assign`, { user_id: +v }); toast(`${r.number} is assigned to ${r.picker}`); render(); };
A.ptauto = async () => { const r = await api('POST', '/api/pick-tasks/auto-assign'); toast(r.pickers ? `${r.assigned} task(s) assigned` : 'There are no pickers yet. Make some under Setup, Users.', !r.pickers); render(); };
A.ptstart = async d => { const r = await api('POST', `/api/pick-tasks/${d.a}/start`); toast(r.number + ': the clock is running'); go('mypick'); };
A.ptfinish = async d => { await api('POST', `/api/pick-tasks/${d.a}/finish`); toast('Pick task done'); render(); };
A.ptprio = async d => { await api('POST', `/api/pick-tasks/${d.a}/priority`, { priority: d.p }); render(); };

/* ---------- today ---------- */
const step = (n, title, who, big, label, body, btns) => `<div class="stepc"><div class="stepc-h"><span class="stepn">${n}</span><b>${title}</b></div>${who}<div class="stepbig">${big}</div><div class="muted">${label}</div>${body ? `<div class="stepx">${body}</div>` : ''}<div class="stepb">${btns}</div></div>`;
V.today = async () => {
  const [r, pc] = await Promise.all([api('GET', '/api/today'), api('GET', '/api/pick-tasks/counts')]), s = r.steps;
  const att = r.attention.length ? `<div class="card"><h3>Needs you</h3>${r.attention.map(a => `<div class="attn ${a.tone}"><span><b>${a.count}</b> ${esc(a.text)}</span>${can('operator') ? go1(a.view, esc(a.button), 'btn sm') : ''}</div>`).join('')}</div>` : '<div class="card okc"><h3>✓ All good. Nothing needs you right now.</h3></div>';
  return `<h2>Today</h2><p class="lead">The path of every order. Each step says whether the software does it by itself or you do it.</p>
  ${att}
  <div class="steps5">
  ${step(1, 'Order comes in', YOU, s.orders.today, 'orders today', `Website orders arrive by themselves (${s.orders.web} waiting). Phone, WhatsApp and Excel orders are punched by you.`, go1('punch', 'New order'))}
  ${step(2, 'Draft invoice', AUTO, s.invoice.drafts, 'draft invoices', s.invoice.blocked ? `<b class="bad">${s.invoice.blocked} order(s) could not get a draft. A price or detail is missing.</b>` : 'Made the moment the order is placed.', go1('orders', 'Order history', 'btn g'))}
  ${step(3, 'Picking', AUTO, pc.assigned + pc.picking + pc.unassigned, 'orders being picked', `Picker is chosen by itself and has a countdown. Running late: <b class="${pc.overdue ? 'bad' : ''}">${pc.overdue}</b>. Waiting for a picker: <b class="${pc.unassigned ? 'bad' : ''}">${pc.unassigned}</b>.`, go1('w_tasks', 'Pick tasks'))}
  ${step(4, 'Approve the invoice', s.invoice.auto_approve ? AUTO : YOU, s.invoice.to_approve, 'packed orders to approve', `Check the draft, then press approve. The e-invoice is created. Approved today: <b>${s.invoice.approved_today}</b>.`, go1('orders', 'Review', 'btn'))}
  ${step(5, 'Dispatch check and gate', r.auto.gate ? AUTO : YOU, s.dispatch.to_check + s.dispatch.to_gate, 'orders at the gate', `Each container is checked against the invoice.${r.auto.gate ? ' When everything matches, the gate pass is automatic.' : ' Gate staff press "Pass the gate" when it matches.'} Out today: <b>${s.dispatch.dispatched_today}</b>.`, go1('w_dispatch', 'Dispatch check', 'btn g'))}
  ${step(6, 'Delivery', YOU, s.deliver.out, 'out for delivery', s.deliver.no_position ? `<b class="bad">${s.deliver.no_position} customer(s) have no map position</b>` : `Delivered today: <b>${s.deliver.delivered_today}</b>. The route is made from the godown by itself.`, go1('route', 'Delivery route', 'btn g'))}
  ${step(7, 'Payment', YOU, inr0(s.money.outstanding), 'still to collect' + (s.money.overdue ? ` (${inr0(s.money.overdue)} overdue)` : ''), `Delivered and waiting for payment: <b>${s.money.unpaid}</b>.`, go1('pay', 'Record payment'))}
  </div>`;
};

/* ---------- order history ---------- */
const GROUPS = [['all', 'All'], ['review', 'To approve'], ['open', 'In progress'], ['out', 'Out for delivery'], ['unpaid', 'Payment due'], ['paid', 'Paid'], ['cancelled', 'Cancelled']];
M.oh = M.oh || { stage: 'all', q: '', from: '', to: '' };
V.orders = async () => {
  const o = M.oh, qs = new URLSearchParams({ stage: o.stage }); if (o.q) qs.set('q', o.q); if (o.from) qs.set('from', o.from); if (o.to) qs.set('to', o.to);
  const [rows, cnt] = await Promise.all([api('GET', '/api/orders?' + qs), api('GET', '/api/orders/counts')]);
  return `<h2>Order history</h2><p class="lead">Every order, where it stands, its invoice, and the next step. Press the button on the right to move an order forward.</p>
  <p class="noprint">${can('operator') ? go1('punch', 'New order') : ''}</p>
  <div class="tabsrow noprint">${GROUPS.map(([k, l]) => `<button class="pill ${o.stage === k ? 'on' : ''}" data-act="ohstage" data-s="${k}">${l} <span class="n">${cnt[k] ?? 0}</span></button>`).join('')}</div>
  <form class="card noprint" data-form="ohq"><div class="row"><div><label>Search order number or customer</label><input name="q" value="${esc(o.q)}"></div><div><label>From</label><input type="date" name="from" value="${esc(o.from)}"></div><div><label>To</label><input type="date" name="to" value="${esc(o.to)}"></div><button class="btn">Search</button><button type="button" class="btn g" data-act="ohclear">Clear</button></div></form>
  <div class="card">${K.table([['Order', r => `<b>${esc(r.number)}</b><br><small class="muted">${esc(dmy(r.created_at))}${r.source === 'web' ? ' · website' : ''}</small>`], ['Customer', r => esc(r.customer)], ['Deliver by', r => esc(dmy(r.delivery_date))], ['Value', r => `<span class="num">${r.value ? inr0(r.value) : ''}</span>`], ['Stage', r => stageChip(r) + (r.short ? ' ' + bt('high', 'short') : '') + pickLine(r.pick)], ['Invoice', r => r.invoice ? `<button class="btn g sm" data-act="open" data-v="invoice" data-a="${r.invoice.id}">${esc(r.invoice.number || 'Draft')}</button><br><small class="muted">${inr0(r.invoice.total)}${r.invoice.status === 'issued' ? ' · paid ' + inr0(r.invoice.paid) : ''}</small>` : '<small class="muted">none yet</small>'], ['Next step', r => nextBtn(r) || '<small class="muted">Nothing to do</small>'], ['', r => `<button class="btn g sm" data-act="open" data-v="order" data-a="${r.id}">Open</button>`]], rows, null, 'No orders here. Change the filter above, or punch a new order.')}</div>`;
};
A.ohstage = d => { M.oh.stage = d.s; render(); };
A.ohclear = () => { M.oh = { stage: 'all', q: '', from: '', to: '' }; render(); };
F.ohq = async fd => { M.oh = Object.assign(M.oh, { q: fd.get('q') || '', from: fd.get('from') || '', to: fd.get('to') || '', stage: (fd.get('q') || fd.get('from') || fd.get('to')) ? 'all' : M.oh.stage }); render(); };

/* ---------- order page: where it stands and what to do ---------- */
const GUIDE = {
  placed: 'No stock is set aside for this order yet, because the stock is short or has not been received. Change the quantities below, or receive stock under Stock, Supplier arrivals.',
  hold: 'This customer is over the credit limit, so the order is on hold. Record their payment, or approve it under Billing, Autopilot.',
  picking: 'The draft invoice is ready. A picker is collecting the containers; their clock is running. Nothing for you to do until it is packed.',
  noinvoice: 'The order is packed but has no draft invoice. A price or a customer detail is missing. Fix it, then create the draft.',
  review: 'Packed. Check the draft invoice below against what was packed, then approve it. The e-invoice is created when you approve.',
  ready: 'The invoice is approved. Now scan each container at the dispatch point. Each one is checked against the invoice.',
  gate: 'Every container matches the invoice. The gate pass is next.',
  out: 'The order has passed the gate and is on its way. When it reaches the customer, mark it delivered.',
  delivered: 'Delivered. The only thing left is the payment.',
  paid: 'Everything is done: delivered, invoiced and paid.',
  cancelled: 'This order was cancelled.'
};
const order0 = V.order;
V.order = async id => {
  const [html, o, rv, gate] = await Promise.all([order0(id), api('GET', '/api/orders/' + id), api('GET', `/api/orders/${id}/review`), api('GET', `/api/orders/${id}/gate`)]);
  const inv = o.invoice, dots = o.steps.map((l, i) => `<li class="${o.flags[i] ? 'done' : i === o.done ? 'cur' : ''}"><span>${o.flags[i] ? '✓' : i + 1}</span>${esc(l)}</li>`).join('');
  const early = ['placed', 'picking', 'review', 'noinvoice', 'ready', 'gate'].includes(o.stage) && can('manager');
  const quick = early ? `<button class="btn g" data-act="quickship" data-a="${id}">Dispatch without scanning</button>` : '';
  const flow = `<div class="card flowc"><ol class="track">${dots}</ol><h3>${o.next ? 'Next: ' + esc(o.next.label) : esc(o.stage_label)}</h3><p>${esc(GUIDE[o.stage] || '')}${o.stage === 'hold' && o.hold_reason ? ' ' + esc(o.hold_reason) : ''}</p><p class="noprint">${nextBtn({ ...o, id: o.id }, 'btn')} ${quick}</p></div>`;
  const pk = o.pick, pickCard = pk ? `<div class="card cdbox"><h3>Picker</h3><p>${pk.status === 'unassigned' ? 'No picker yet. ' + (can('manager') ? go1('w_tasks', 'Assign a picker', 'btn sm') : '') : `<b>${esc(pk.picker)}</b> ${pk.level ? lvl(pk.level) : ''} · ${PSTAT[pk.status].toLowerCase()}${pk.status === 'picking' ? ' · time left ' + cd(pk) : pk.status === 'done' ? (pk.on_time == null ? '' : pk.on_time ? ' · on time' : ' · late') : ' · ' + mmss(pk.allowed_sec || 0) + ' allowed'}${pk.stop_no ? ' · delivery stop ' + pk.stop_no : ''}`}</p>${pk.status === 'picking' ? '<div class="cdbar"><i></i></div>' : ''}</div>` : '';
  let invCard = '';
  if (inv && inv.status === 'draft' && rv.invoice) {
    const d = rv.invoice, warn = [...(rv.warnings || []), ...(d.problems || [])];
    invCard = `<div class="card"><h3>Draft invoice: review</h3>${warn.length ? `<div class="note"><b>Check before approving:</b><br>${[...new Set(warn)].map(w => esc(w)).join('<br>')}</div>` : '<p class="okc">✓ Prices and details look right.</p>'}
    ${K.table([['Item', l => esc(l.description)], ['Quantity', l => esc(l.qty + ' ' + (l.unit || ''))], ['Rate (₹)', l => can('manager') ? `<input class="pr" data-k="rate" data-i="${l.id}" type="number" min="0" step="0.01" value="${l.rate > 0 ? l.rate : ''}" placeholder="Enter price" aria-label="Rate for ${esc(l.description)}">` : inr(l.rate)], ['Discount %', l => can('manager') ? `<input class="pr sm" data-k="disc" data-i="${l.id}" type="number" min="0" max="100" step="0.01" value="${l.discount_pct || 0}" aria-label="Discount for ${esc(l.description)}">` : (l.discount_pct || 0) + '%'], ['Total', l => inr(l.total)]], d.lines)}<p><b>Invoice total ${inr(d.total)}</b> <small class="muted">(GST included: ${inr((d.cgst || 0) + (d.sgst || 0) + (d.igst || 0))})</small></p>
    ${can('manager') ? `<p class="noprint"><button class="btn g" data-act="saveprices" data-a="${inv.id}">Save prices</button> <small class="muted">The price you save is remembered for this customer's next orders.</small></p>` : ''}
    ${rv.check.length ? `<h4>Invoice against what is packed</h4>${K.table([['Item', r => esc(r.item)], ['Invoice needs', r => r.expected + ' container(s)'], ['Packed', r => r.packed + ' container(s)'], ['', r => r.packed === r.expected ? '<span class="tick">✓</span>' : o.stage === 'picking' ? '<small class="muted">still packing</small>' : '<b class="bad">differs</b>']], rv.check)}` : ''}
    <div class="noprint">${can('manager') ? `<div class="row"><div><label>Vehicle number (for the e-way bill, optional)</label><input id="appveh" placeholder="TS09AB1234"></div></div><p><button class="btn" data-act="approve" data-a="${id}">Approve and create the e-invoice</button> <button class="btn g" data-act="open" data-v="invoice" data-a="${inv.id}">Edit the draft</button></p>${['picking', 'placed'].includes(o.stage) ? '<p class="muted">You can approve now, but it is better to wait until packing is done, so the quantities are final.</p>' : ''}` : '<p class="muted">Only a manager or admin can approve the invoice.</p>'}</div></div>`;
  } else if (inv && inv.status === 'issued') {
    const d = rv.invoice;
    invCard = `<div class="card"><h3>Invoice ${esc(inv.number)}</h3><p>${inr(inv.total)} · paid ${inr(inv.paid)}${d && d.irn ? ' · e-invoice ' + bt('done', 'created') : d && d.einv_status === 'failed' ? ' · e-invoice ' + bt('high', 'failed, it will retry') : ''}</p><p class="noprint"><button class="btn g sm" data-act="open" data-v="invoice" data-a="${inv.id}">Open invoice</button> ${o.stage === 'delivered' && can('manager') ? `<button class="btn sm" data-act="paycust" data-a="${o.customer_id}">Record payment</button>` : ''}</p></div>`;
  } else if (!inv && o.status !== 'cancelled') invCard = `<div class="card"><h3>Invoice</h3><p class="bad">No draft invoice yet. ${esc(rv.note || '')}</p><p class="noprint"><button class="btn" data-act="billnow" data-a="${id}">Create the draft invoice</button></p></div>`;
  let gateCard = '';
  if (inv && ['packed', 'loading', 'picking', 'allocated'].includes(o.status) && gate.rows.length && !['picking', 'reserved'].includes(o.stage)) {
    gateCard = `<div class="card"><h3>Dispatch check against the invoice</h3>${K.table([['Item', r => esc(r.item)], ['Invoice needs', r => r.expected + ' container(s)'], ['Scanned at the gate', r => r.verified + ''], ['', r => r.ok ? '<span class="tick">✓ Matches</span>' : '<b class="bad">Not yet</b>']], gate.rows)}
    ${gate.ok ? '<p class="okc">✓ Everything matches the approved invoice.</p>' : `<div class="note">${gate.problems.map(p => esc(p)).join('<br>')}</div>`}
    <p class="noprint">${go1('w_dispatch', 'Go to the dispatch scan', 'btn g')} ${gate.ok && can('operator') ? `<button class="btn" data-act="gatepass" data-a="${id}">Pass the gate</button>` : ''} ${!gate.ok && can('manager') && gate.containers.total ? `<button class="btn g" data-act="gateforce" data-a="${id}">Pass anyway (manager)</button>` : ''}</p></div>`;
  }
  const dl = o.status === 'dispatched' ? `<div class="card"><h3>Delivery</h3>${o.delivered_at ? `<p>Delivered on ${esc(dmy(o.delivered_at))} at ${esc(hm(o.delivered_at))}${o.received_by ? ', received by <b>' + esc(o.received_by) + '</b>' : ''}.</p>` : `<p>Left the godown on ${esc(dmy(o.dispatched_at))} at ${esc(hm(o.dispatched_at))}.</p><p class="noprint"><button class="btn" data-act="deliver" data-a="${id}">Mark delivered</button></p>`}</div>` : '';
  return flow + pickCard + invCard + gateCard + dl + html;
};
window.gateCard = async id => {
  const g = await api('GET', `/api/orders/${id}/gate`); if (!g.rows.length && !g.problems.length) return '';
  return `<div class="card"><h3>Check against the invoice</h3>${g.rows.length ? K.table([['Item', r => esc(r.item)], ['Invoice needs', r => r.expected + ''], ['Scanned', r => r.verified + ''], ['', r => r.ok ? '<span class="tick">✓</span>' : '<b class="bad">!</b>']], g.rows) : ''}${g.ok ? '<p class="okc">✓ Everything matches. ' + (g.invoice ? '' : '') + '</p>' : `<div class="note">${g.problems.map(p => esc(p)).join('<br>')}</div>`}<p><button class="btn" data-act="gatepass" data-a="${id}" ${g.ok ? '' : 'disabled'}>Pass the gate</button></p></div>`;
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
  const orders = r.stops.concat(r.no_location || []).flatMap(s => s.orders || []), n = f => orders.filter(f).length;
  const notPacked = n(o => ['placed', 'picking', 'hold'].includes(o.stage)), toApprove = n(o => ['review', 'noinvoice'].includes(o.stage)), ready = n(o => ['ready', 'gate'].includes(o.stage));
  const li = (ok, text, btn) => `<li class="${ok ? 'done' : 'cur'}"><span>${ok ? '✓' : '•'}</span><div>${text}${btn ? '<div class="stepb">' + btn + '</div>' : ''}</div></li>`;
  const guide = `<div class="card flowc"><h3>What happens with this route</h3><ol class="todo">
  ${li(!r.no_location.length, r.no_location.length ? `<b>${r.no_location.length} customer(s) have no map position.</b> Enter their position in the list at the bottom of this page. They are left out of the route until then.` : 'Every customer on the route has a position.')}
  ${li(!notPacked && orders.length > 0, notPacked ? `<b>${notPacked} order(s) are being picked.</b> Pickers get orders in route order and have a countdown.` : orders.length ? 'Every order is picked and packed.' : 'No open orders.', notPacked ? go1('w_tasks', 'Pick tasks', 'btn sm') : '')}
  ${li(!toApprove && orders.length > 0, toApprove ? `<b>${toApprove} packed order(s) need their invoice approved.</b>` : 'No invoice is waiting for approval.', toApprove ? go1('orders', 'Review invoices', 'btn sm') : '')}
  ${li(false, `Load the vehicle with the <b>last stop first</b>. At the dispatch point each container is checked against the invoice, then the gate pass is given${ready ? ` (${ready} ready)` : ''}.`, go1('w_dispatch', 'Dispatch check', 'btn sm') + `<button class="btn g sm" data-act="print">Print run sheet</button>`)}
  ${li(false, 'When an order leaves, it moves to <b>Out for delivery</b> below. Mark it delivered at the customer. Then you record the payment.')}</ol></div>`;
  const out = r.dispatched && r.dispatched.length ? `<div class="card"><h3>Out for delivery and delivered (${r.dispatched.length})</h3>${K.table([['Order', o => `<b>${esc(o.number)}</b>`], ['Customer', o => esc(o.customer) + (o.address ? '<br><small class="muted">' + esc(o.address) + '</small>' : '')], ['Left', o => esc(hm(o.dispatched_at))], ['Stage', o => stageChip(o)], ['Invoice', o => o.invoice ? esc(o.invoice.number || 'Draft') + ' · ' + inr0(o.invoice.total) : '<small class="muted">none</small>'], ['Next step', o => nextBtn({ ...o }) || '<small class="muted">Nothing to do</small>'], ['', o => `<button class="btn g sm" data-act="open" data-v="order" data-a="${o.id}">Open</button>`]], r.dispatched)}</div>` : '';
  return html.replace('<form class="card noprint" data-form="routeq">', guide + '<form class="card noprint" data-form="routeq">') + out;
};

/* ---------- Setup: Automation ---------- */
V.set_auto = async () => {
  if (!can('admin')) return '<div class="note">Only an admin can change these rules.</div>';
  const s = await api('GET', '/api/settings'), chk = (k, label, help) => `<div class="rule"><label><input type="checkbox" name="${k}" ${Number(s[k]) ? 'checked' : ''}> <b>${label}</b></label><div class="muted">${help}</div></div>`;
  return `<h2>Automation</h2><p class="lead">Choose what the software does by itself and what waits for a person.</p>
  <form class="card" data-form="autoset"><h3>Order to delivery</h3>
  ${chk('pick_auto_assign', 'Give pick tasks to pickers automatically', 'The least busy picker gets the next order, in delivery route order. Urgent orders go to the highest level.')}
  ${chk('inv_auto_approve', 'Approve invoices automatically', 'Off is recommended: the admin reviews each draft and approves it. When on, a packed order whose invoice passes every check is approved by itself.')}
  ${chk('auto_dispatch', 'Pass the gate automatically', 'When every container matches the approved invoice, the order is dispatched by itself. When off, the gate staff press "Pass the gate".')}
  ${chk('gate_requires_invoice', 'The gate needs an approved invoice', 'Recommended on. An order cannot leave without an approved invoice that matches its containers.')}
  <h3>Picker time</h3><div class="row"><div><label>Seconds to walk to the first rack and start</label><input type="number" name="pick_base_sec" min="30" value="${esc(s.pick_base_sec)}"></div><div><label>Seconds for each container</label><input type="number" name="pick_sec_per_container" min="10" value="${esc(s.pick_sec_per_container)}"></div></div>
  <p class="muted">The time for an order is the first number plus the second number for every container, a little more for each extra rack, and less if the delivery vehicle leaves soon. Then it is changed by the picker's level.</p>
  <table class="lvltab"><tr><th>Level</th><th>XP needed</th><th>Time allowed</th></tr>${[['1', 'Trainee', 0, '150%'], ['2', 'Picker', 100, '125%'], ['3', 'Skilled', 300, '100%'], ['4', 'Expert', 700, '85%'], ['5', 'Master', 1500, '75%']].map(l => `<tr><td>${lvl(l[0], l[1])}</td><td>${l[2]}</td><td>${l[3]}</td></tr>`).join('')}</table>
  <p class="muted">Finishing on time earns 10 XP, and 5 more for finishing in under 70% of the time. Finishing late costs 3 XP.</p>
  <p><button class="btn">Save</button></p></form>`;
};
F.autoset = async (fd, f) => {
  const b = {}; for (const k of ['pick_auto_assign', 'inv_auto_approve', 'auto_dispatch', 'gate_requires_invoice']) b[k] = f.elements[k].checked ? 1 : 0;
  for (const k of ['pick_base_sec', 'pick_sec_per_container']) b[k] = Number(f.elements[k].value) || 0;
  await api('PUT', '/api/settings', b); toast('Saved'); render();
};
}
