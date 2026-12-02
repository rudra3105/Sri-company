'use strict';
/* Pick tasks: every order with stock set aside needs one person to collect and pack it.
   A task is created by itself, handed to a picker automatically, and a countdown starts when the picker begins.
   The time allowed depends on the work (containers, racks), the delivery route and the picker's level. Finishing on time earns XP and raises the level. */
const { one, all, run, settings, HttpError } = require('./db');
const B = require('./billing');
const bad = (m, c = 400) => { throw new HttpError(c, m); };
const ACTIVE = `('unassigned','assigned','picking')`;
const iso = ms => new Date(ms).toISOString();

const LEVELS = [
  { n: 1, name: 'Trainee', xp: 0, mult: 1.5 },
  { n: 2, name: 'Picker', xp: 100, mult: 1.25 },
  { n: 3, name: 'Skilled', xp: 300, mult: 1.0 },
  { n: 4, name: 'Expert', xp: 700, mult: 0.85 },
  { n: 5, name: 'Master', xp: 1500, mult: 0.75 }
];
function levelOf(xp) {
  xp = Math.max(0, Number(xp) || 0); let L = LEVELS[0]; for (const l of LEVELS) if (xp >= l.xp) L = l;
  const nx = LEVELS[L.n] || null;
  return { ...L, xp, next: nx ? { n: nx.n, name: nx.name, xp: nx.xp } : null, to_next: nx ? nx.xp - xp : 0, pct: nx ? Math.round((xp - L.xp) / (nx.xp - L.xp) * 100) : 100 };
}

/* ---- delivery route rank: orders that leave first are picked first ---- */
let rankCache = { at: 0, date: '', map: new Map() };
function routeRank(db, now) {
  const date = B.day(now), sig = (() => { const r = one(db, `SELECT COUNT(*) n,IFNULL(MAX(id),0) m FROM so WHERE status NOT IN ('dispatched','cancelled')`); return r.n + ':' + r.m; })();
  if (rankCache.date === date && rankCache.sig === sig && now - rankCache.at < 60000 && rankCache.db === db) return rankCache.map;
  const map = new Map();
  try {
    const R = require('./dayroute').build(db, date), lv = new Map((R.trips || []).map(t => [t.trip, t.leave_at]));
    for (const st of R.stops || []) for (const o of st.orders || []) map.set(o.id, { seq: st.seq, leave_at: lv.get(st.trip) || null });
  } catch (e) { /* the route is only a help */ }
  rankCache = { at: now, date, map, db, sig };
  return map;
}
const clock = (date, hhmm) => hhmm && /^\d{1,2}:\d{2}$/.test(hhmm) ? new Date(`${date}T${hhmm.padStart(5, '0')}:00`).getTime() : null;

/* ---- how long a task may take ---- */
function allowedSec(db, so_id, xp, now) {
  const S = settings(db), c = one(db, `SELECT COUNT(*) n,COUNT(DISTINCT location_id) racks FROM containers WHERE order_id=?`, so_id);
  const base = (Number(S.pick_base_sec) || 90) + c.n * (Number(S.pick_sec_per_container) || 45) + Math.max(0, c.racks - 1) * 15;
  let sec = Math.max(90, Math.round(base * levelOf(xp).mult)), rushed = false;
  const rk = routeRank(db, now).get(so_id), leave = rk && rk.leave_at ? clock(B.day(now), rk.leave_at) : null;
  if (leave) { const cap = Math.floor((leave - now) / 1000) - 300; if (cap >= 90 && cap < sec) { sec = cap; rushed = true; } }
  return { sec, rushed };
}

function pickers(db) {
  return all(db, `SELECT u.id,u.username,u.role,u.pick_xp xp,(SELECT COUNT(*) FROM pick_tasks t WHERE t.assignee_id=u.id AND t.status IN ${ACTIVE}) open_tasks,
    (SELECT COUNT(*) FROM pick_tasks t WHERE t.assignee_id=u.id AND t.status='done' AND t.done_at>=?) done_today
    FROM users u WHERE u.active=1 AND u.picker=1 ORDER BY u.username`, B.day(Date.now())).map(p => ({ ...p, level: levelOf(p.xp).n, level_name: levelOf(p.xp).name }));
}
/* The least busy picker. For urgent work, among the least busy, the highest level. */
function leastBusy(db, urgent) {
  const l = pickers(db); if (!l.length) return null;
  return l.sort((a, b) => a.open_tasks - b.open_tasks || (urgent ? b.xp - a.xp : a.xp - b.xp) || a.username.localeCompare(b.username))[0];
}
function assignTo(db, now, id, userId, by, o = {}) {
  const p = one(db, 'SELECT id,pick_xp FROM users WHERE id=? AND active=1 AND picker=1', userId); if (!p) bad('Choose a user who is marked as a picker (Setup, Users)');
  const t = one(db, 'SELECT so_id FROM pick_tasks WHERE id=?', id), a = allowedSec(db, t.so_id, p.pick_xp, now), sec = o.minutes ? Math.round(Number(o.minutes) * 60) : a.sec;
  run(db, `UPDATE pick_tasks SET assignee_id=?,status=CASE WHEN status='picking' THEN 'picking' ELSE 'assigned' END,assigned_at=?,assigned_by=?,allowed_sec=?,priority=COALESCE(?,priority) WHERE id=?`, userId, iso(now), by || null, sec, o.priority === 'urgent' || o.priority === 'normal' ? o.priority : null, id);
}
function begin(db, now, id) {
  const t = one(db, 'SELECT allowed_sec FROM pick_tasks WHERE id=?', id);
  run(db, `UPDATE pick_tasks SET status='picking',started_at=?,due_at=? WHERE id=?`, iso(now), iso(now + (t.allowed_sec || 600) * 1000), id);
}

/* Finishing: on time earns XP, late costs a little. */
function complete(db, now, id) {
  const t = one(db, 'SELECT * FROM pick_tasks WHERE id=?', id); if (!t || ['done', 'cancelled'].includes(t.status)) return;
  let ot = null, xp = 0;
  if (t.started_at && t.assignee_id) { ot = t.due_at && iso(now) <= t.due_at ? 1 : 0; xp = ot ? 10 + ((now - Date.parse(t.started_at)) / 1000 <= (t.allowed_sec || 1) * 0.7 ? 5 : 0) : -3; }
  run(db, `UPDATE pick_tasks SET status='done',done_at=?,on_time=?,xp_delta=? WHERE id=?`, iso(now), ot, xp, id);
  if (xp) run(db, 'UPDATE users SET pick_xp=MAX(0,pick_xp+?) WHERE id=?', xp, t.assignee_id);
}
/* Called by the engine the moment the last container of an order is packed. */
function onPacked(db, now, so_id) { for (const t of all(db, `SELECT id FROM pick_tasks WHERE so_id=? AND status IN ${ACTIVE}`, so_id)) complete(db, now, t.id); }

/* Keeps the tasks in line with the orders. Safe to call as often as needed. */
function sync(db, now = Date.now(), by = null) {
  const today = B.day(now);
  for (const o of all(db, `SELECT s.id,s.delivery_date FROM so s WHERE s.status IN ('allocated','picking') AND s.hold=0
      AND NOT EXISTS(SELECT 1 FROM pick_tasks t WHERE t.so_id=s.id AND t.status!='cancelled')`)) {
    run(db, `INSERT INTO pick_tasks(so_id,status,priority,created_at) VALUES(?,?,?,?)`, o.id, 'unassigned', o.delivery_date && o.delivery_date <= today ? 'urgent' : 'normal', iso(now));
  }
  for (const t of all(db, `SELECT t.id FROM pick_tasks t JOIN so s ON s.id=t.so_id WHERE t.status IN ${ACTIVE} AND s.status IN ('packed','loading','dispatched')`)) complete(db, now, t.id);
  run(db, `UPDATE pick_tasks SET status='cancelled' WHERE status IN ${ACTIVE} AND so_id IN (SELECT id FROM so WHERE status IN ('cancelled','new') OR hold=1)`);
  if (settings(db).pick_auto_assign) autoAssign(db, now, by);
  autoStart(db, now);
}
/* Orders that leave first on the route are handed out first. */
function autoAssign(db, now = Date.now(), by = null) {
  const rk = routeRank(db, now); let n = 0;
  const open = all(db, `SELECT id,so_id,priority FROM pick_tasks WHERE status='unassigned'`).sort((a, b) => (b.priority === 'urgent') - (a.priority === 'urgent') || (rk.get(a.so_id)?.seq ?? 9999) - (rk.get(b.so_id)?.seq ?? 9999) || a.id - b.id);
  for (const t of open) { const p = leastBusy(db, t.priority === 'urgent'); if (!p) break; assignTo(db, now, t.id, p.id, by); n++; }
  return n;
}
/* A picker with nothing in hand gets the next task started, and the clock runs. */
function autoStart(db, now) {
  const rk = routeRank(db, now);
  for (const p of all(db, `SELECT DISTINCT assignee_id id FROM pick_tasks WHERE status='assigned'`)) {
    if (one(db, `SELECT 1 x FROM pick_tasks WHERE assignee_id=? AND status='picking'`, p.id)) continue;
    const next = all(db, `SELECT id,so_id,priority FROM pick_tasks WHERE assignee_id=? AND status='assigned'`, p.id).sort((a, b) => (b.priority === 'urgent') - (a.priority === 'urgent') || (rk.get(a.so_id)?.seq ?? 9999) - (rk.get(b.so_id)?.seq ?? 9999) || a.id - b.id)[0];
    if (next) begin(db, now, next.id);
  }
}

const SELECT = `SELECT t.*,s.number,s.status order_status,s.delivery_date,s.hold,c.name customer,c.delivery_time,u.username picker,u.pick_xp xp,
  (SELECT COUNT(*) FROM so_lines l WHERE l.so_id=s.id) lines,
  (SELECT COUNT(*) FROM containers k WHERE k.order_id=s.id) containers,
  (SELECT COUNT(*) FROM containers k WHERE k.order_id=s.id AND k.status IN ('packed','verified','dispatched')) packed
  FROM pick_tasks t JOIN so s ON s.id=t.so_id JOIN customers c ON c.id=s.customer_id LEFT JOIN users u ON u.id=t.assignee_id`;
function decorate(rows, now, db) {
  const rk = routeRank(db, now);
  return rows.map(t => ({ ...t, level: t.assignee_id ? levelOf(t.xp).n : null, stop_no: rk.get(t.so_id)?.seq ?? null, left_sec: t.status === 'picking' && t.due_at ? Math.round((Date.parse(t.due_at) - now) / 1000) : null, overdue: !!(t.due_at && t.status === 'picking' && t.due_at < iso(now)) }));
}
function list(db, { status, assignee_id, so_id } = {}, now = Date.now()) {
  const w = [], p = [];
  if (status === 'open' || !status) w.push(`t.status IN ${ACTIVE}`); else if (status !== 'all') { w.push('t.status=?'); p.push(status); }
  if (assignee_id) { w.push('t.assignee_id=?'); p.push(assignee_id); }
  if (so_id) { w.push('t.so_id=?'); p.push(so_id); }
  return decorate(all(db, `${SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY (t.status='done'), (t.priority='urgent') DESC, t.id LIMIT 300`, ...p), now, db);
}
const forOrder = (db, so_id) => one(db, `${SELECT} WHERE t.so_id=? AND t.status!='cancelled' ORDER BY t.id DESC LIMIT 1`, so_id) || null;
const get = (db, id) => one(db, `${SELECT} WHERE t.id=?`, id) || bad('Task not found', 404);
function counts(db, now = Date.now()) {
  const q = s => one(db, s).n;
  return { unassigned: q(`SELECT COUNT(*) n FROM pick_tasks WHERE status='unassigned'`), assigned: q(`SELECT COUNT(*) n FROM pick_tasks WHERE status='assigned'`), picking: q(`SELECT COUNT(*) n FROM pick_tasks WHERE status='picking'`),
    overdue: one(db, `SELECT COUNT(*) n FROM pick_tasks WHERE status='picking' AND due_at<?`, iso(now)).n, done_today: one(db, `SELECT COUNT(*) n FROM pick_tasks WHERE status='done' AND done_at>=?`, B.day(now)).n };
}
function assign(db, now, id, userId, by, o) { const t = get(db, id); if (['done', 'cancelled'].includes(t.status)) bad('This task is already ' + t.status); assignTo(db, now, id, userId, by, o); autoStart(db, now); return get(db, id); }
function setPriority(db, id, priority) { if (!['normal', 'urgent'].includes(priority)) bad('Priority must be normal or urgent'); run(db, 'UPDATE pick_tasks SET priority=? WHERE id=?', priority, id); return get(db, id); }
function unassign(db, id) { const t = get(db, id); if (['picking', 'done', 'cancelled'].includes(t.status)) bad('A task that has started or finished cannot be taken back'); run(db, `UPDATE pick_tasks SET assignee_id=NULL,status='unassigned',assigned_at=NULL,due_at=NULL,allowed_sec=NULL WHERE id=?`, id); return get(db, id); }
function start(db, now, id, user) {
  const t = get(db, id); if (t.status === 'picking') return t; if (t.status !== 'assigned' && t.status !== 'unassigned') bad('This task is already ' + t.status);
  if (t.assignee_id && t.assignee_id !== user.id && !['manager', 'admin'].includes(user.role)) bad('This task is assigned to ' + t.picker, 403);
  if (!t.assignee_id) { if (!one(db, 'SELECT 1 x FROM users WHERE id=? AND picker=1', user.id)) bad('Only pickers can take a task. A manager can assign it.'); assignTo(db, now, id, user.id, user.id); }
  begin(db, now, id); return get(db, id);
}
function finish(db, now, id, user) {
  const t = get(db, id); if (t.status === 'done') return t; if (t.status === 'cancelled') bad('This task was cancelled');
  if (t.assignee_id && t.assignee_id !== user.id && !['manager', 'admin'].includes(user.role)) bad('This task is assigned to ' + t.picker, 403);
  if (t.containers && t.packed < t.containers && !['manager', 'admin'].includes(user.role)) bad(`${t.containers - t.packed} container(s) are not scanned at the packing table yet`);
  complete(db, now, id); autoStart(db, now); return get(db, id);
}

/* ---- the picker's own screen ---- */
function walk(db, so_id) {
  const rows = all(db, `SELECT c.code,c.status,c.batch_no,c.expiry,c.qty,i.sku,i.name item,i.unit,g.name godown,l.code location
    FROM containers c LEFT JOIN items i ON i.id=c.item_id LEFT JOIN godowns g ON g.id=c.godown_id LEFT JOIN locations l ON l.id=c.location_id WHERE c.order_id=?`, so_id);
  const nat = s => String(s || '~').replace(/\d+/g, d => d.padStart(6, '0'));
  return rows.sort((a, b) => nat(a.godown).localeCompare(nat(b.godown)) || nat(a.location).localeCompare(nat(b.location)) || String(a.expiry || '').localeCompare(String(b.expiry || '')));
}
function stats(db, userId, now) {
  const u = one(db, 'SELECT username,pick_xp xp FROM users WHERE id=?', userId) || { username: '', xp: 0 }, L = levelOf(u.xp);
  const last = all(db, `SELECT on_time,started_at,done_at,allowed_sec,(SELECT COUNT(*) FROM containers k WHERE k.order_id=t.so_id) n FROM pick_tasks t WHERE assignee_id=? AND status='done' AND started_at IS NOT NULL ORDER BY id DESC LIMIT 30`, userId);
  const rate = last.length ? Math.round(last.filter(x => x.on_time).length / last.length * 100) : null;
  let streak = 0; for (const x of last) { if (x.on_time) streak++; else break; }
  const cont = last.reduce((s, x) => s + (x.n || 0), 0), secs = last.reduce((s, x) => s + (Date.parse(x.done_at) - Date.parse(x.started_at)) / 1000, 0);
  return { username: u.username, level: L, on_time_rate: rate, streak, sec_per_container: cont ? Math.round(secs / cont) : null, done_today: one(db, `SELECT COUNT(*) n FROM pick_tasks WHERE assignee_id=? AND status='done' AND done_at>=?`, userId, B.day(now)).n };
}
function mine(db, user, now = Date.now()) {
  const rows = list(db, { status: 'open', assignee_id: user.id }, now), current = rows.find(t => t.status === 'picking') || null;
  const recent = all(db, `SELECT t.id,s.number,t.on_time,t.xp_delta,t.done_at,t.allowed_sec,t.started_at FROM pick_tasks t JOIN so s ON s.id=t.so_id WHERE t.assignee_id=? AND t.status='done' ORDER BY t.id DESC LIMIT 5`, user.id);
  return { stats: stats(db, user.id, now), current: current && { ...current, picks: walk(db, current.so_id) }, queue: rows.filter(t => t !== current), recent, now };
}
function board(db, now = Date.now()) { return pickers(db).map(p => ({ ...p, ...stats(db, p.id, now) })).sort((a, b) => b.xp - a.xp); }

module.exports = { LEVELS, levelOf, allowedSec, pickers, sync, autoAssign, autoStart, onPacked, complete, list, forOrder, get, counts, assign, setPriority, unassign, start, finish, mine, board, walk };
