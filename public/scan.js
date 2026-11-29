(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let token = null, readers = [], audits = [], counts = { ok: 0, bad: 0 };
const get = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const put = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
token = get('wms_token');
const queue = () => { try { return JSON.parse(get('wms_queue') || '[]'); } catch (e) { return []; } };
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let d = {}; try { d = await r.json(); } catch (e) {}
  if (r.status === 401) { token = null; put('wms_token', ''); loginPage(); throw new Error('Sign in again'); }
  if (!r.ok) { const er = new Error(d.error || 'Error ' + r.status); er.status = r.status; throw er; }
  return d;
}
function feedback(kind) {
  try { navigator.vibrate && navigator.vibrate(kind === 'ok' ? 40 : [120, 60, 120]); } catch (e) {}
  try { const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(); o.frequency.value = kind === 'ok' ? 880 : 220; o.connect(a.destination); o.start(); setTimeout(() => { o.stop(); a.close(); }, kind === 'ok' ? 80 : 300); } catch (e) {}
}
function loginPage() {
  $('#root').innerHTML = `<form class="card" id="login"><div class="hh-head"><img class="logo" src="/logo.png" alt="Sri Company"></div><h2>Sign in</h2><label>Username</label><input type="text" name="u" autocomplete="username" required><label>Password</label><input type="password" name="p" autocomplete="current-password" required><p><button class="btn big">Sign in</button></p><p id="err" class="muted"></p></form>`;
  $('#login').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    f.p.type = 'password';
    try { const r = await api('POST', '/api/login', { username: f.u.value, password: f.p.value }); token = r.token; put('wms_token', token); main(); } catch (x) { $('#err').textContent = x.message; }
  });
  $('#login').p.type = 'password';
}
async function main() {
  try {
    [readers, audits] = await Promise.all([api('GET', '/api/readers'), api('GET', '/api/audits')]);
  } catch (e) { return; }
  readers = readers.filter(r => r.active && r.zone === 'MOBILE'); audits = audits.filter(a => a.status === 'open');
  $('#root').innerHTML = `<div class="hh-head"><img class="logo" src="/logo.png" alt="Sri Company"><span id="net" class="muted"></span></div>
  <label>Handheld</label><select id="reader">${readers.map(r => `<option value="${esc(r.code)}">${esc(r.code)} (${esc(r.godown)})</option>`).join('')}</select>
  <label>What are you doing?</label><select id="mode"><option value="receive">Receiving at the inbound gate</option><option value="putaway">Putting away to a rack</option><option value="pack">Packing an order</option><option value="dispatch">Loading at the dispatch gate</option><option value="return">Taking returned containers</option>${audits.length ? '<option value="audit">Stock audit</option>' : ''}</select>
  <div id="locbox" class="hidden"><label>Rack location (scan or type)</label><input type="text" id="loc" autocapitalize="characters"></div>
  <div id="audbox" class="hidden"><label>Audit</label><select id="aud">${audits.map(a => `<option value="${a.id}">${esc(a.number)}</option>`).join('')}</select></div>
  <div class="scanbox"><label>Tag (pull the trigger)</label><input type="text" id="code" autocomplete="off" autocapitalize="characters" inputmode="text" autofocus>
  <p class="muted">Pull the trigger on the scanner or RFID handheld. It types the code into the box above. Or use the camera.</p>${window.CamScan && CamScan.supported() ? '<button type="button" class="btn g" id="camb">Use camera</button><div class="cam hidden" id="camw"><video id="video" playsinline muted></video></div>' : ''}</div>
  <div id="tally" class="muted"></div><div id="res"></div>`;
  const upd = () => { const m = $('#mode').value; $('#locbox').classList.toggle('hidden', m !== 'putaway'); $('#audbox').classList.toggle('hidden', m !== 'audit'); };
  $('#mode').addEventListener('change', () => { upd(); $('#code').focus(); }); upd();
  $('#code').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); const v = e.target.value.trim(); e.target.value = ''; if (v) send(v); } });
  const cb = $('#camb'); let cam = null;
  if (cb) cb.addEventListener('click', async () => {
    if (cam) { cam.stop(); cam = null; $('#camw').classList.add('hidden'); cb.textContent = 'Use camera'; return; }
    $('#camw').classList.remove('hidden');
    try { cam = await CamScan.start($('#video'), v => send(v)); cb.textContent = 'Stop camera'; } catch (e) { $('#camw').classList.add('hidden'); show('Camera', 'rejected', e.message, ''); }
  });
  window.addEventListener('online', flush); netState(); flush();
}
function netState() { const q = queue().length; const n = $('#net'); if (n) n.textContent = (navigator.onLine ? '' : 'Offline. ') + (q ? `${q} scan(s) waiting to send.` : ''); }
async function post(p) {
  if (p.mode === 'audit') return api('POST', `/api/audits/${p.audit}/scan`, { codes: [p.code] });
  return api('POST', '/api/scan', { reader: p.reader, mode: p.mode, location: p.location, codes: [p.code] });
}
async function flush() {
  const q = queue(); if (!q.length || !token) return netState();
  const rest = [];
  for (const p of q) { try { await post(p); } catch (e) { if (!e.status) rest.push(p); } }
  put('wms_queue', JSON.stringify(rest)); netState();
}
function show(code, cls, text, detail) {
  const d = document.createElement('div'); d.className = 'res ' + cls; d.innerHTML = `<b>${esc(code)}</b> ${esc(text)}<small>${esc(detail || '')}</small>`;
  $('#res').prepend(d); while ($('#res').children.length > 12) $('#res').lastChild.remove();
  $('#tally').textContent = `${counts.ok} good, ${counts.bad} need attention`;
}
async function send(code) {
  const mode = $('#mode').value, p = { code, mode, reader: $('#reader').value, location: $('#loc') ? $('#loc').value.trim() : '', audit: $('#aud') ? $('#aud').value : '' };
  if (mode === 'putaway' && !p.location) { feedback('bad'); return show(code, 'rejected', 'Scan the rack location first', ''); }
  try {
    const r = await post(p);
    if (mode === 'audit') { counts.ok += r.found; counts.bad += r.unknown; feedback(r.found ? 'ok' : 'bad'); return show(code, r.found ? 'ok' : 'unknown', r.found ? 'Counted' : 'Not in the system', `${r.missing} still missing`); }
    const x = r.results[0]; const good = x.result === 'ok';
    counts[good || x.result === 'ignored' || x.result === 'duplicate' ? 'ok' : 'bad']++;
    feedback(good ? 'ok' : x.result === 'rejected' || x.result === 'unknown' ? 'bad' : 'ok');
    show(code, x.result, x.result === 'ok' ? 'OK' : x.result === 'duplicate' ? 'Already scanned' : x.result === 'ignored' ? 'No change' : 'Check this container', x.detail);
    if (r.dispatched && r.dispatched.length) show('Order', 'ok', 'Dispatched automatically', 'Note ' + r.dispatched[0].note);
    if (r.alarm) feedback('bad');
  } catch (e) {
    if (!e.status) { const q = queue(); q.push(p); put('wms_queue', JSON.stringify(q.slice(-500))); netState(); return show(code, 'duplicate', 'Saved, will send when online', ''); }
    feedback('bad'); show(code, 'rejected', e.message, '');
  } finally { const c = $('#code'); if (c) c.focus(); }
}
if (token) main(); else loginPage();
})();
