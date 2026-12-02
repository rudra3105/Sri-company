'use strict';
const { one, all, run, settings, nextNo, HttpError } = require('./db');

const MODE_ZONE = { receive: 'DOCK_IN', putaway: 'RACK', pack: 'PACK', dispatch: 'DOCK_OUT', return: 'RETURN' };
const iso = ms => new Date(ms).toISOString();
const day = ms => new Date(ms).toISOString().slice(0, 10);
const norm = c => String(c == null ? '' : c).trim().toUpperCase();

function move(ctx, c, type, o = {}) {
  run(ctx.db, 'INSERT INTO movements(ts,container_id,type,from_godown,to_godown,location_id,ref,user_id) VALUES(?,?,?,?,?,?,?,?)',
    iso(ctx.now), c.id, type, o.from ?? null, o.to ?? null, o.loc ?? null, o.ref ?? null, ctx.user_id ?? null);
}
function setC(ctx, id, f) {
  const keys = Object.keys(f);
  run(ctx.db, `UPDATE containers SET ${keys.map(k => k + '=?').join(',')},updated_at=? WHERE id=?`, ...keys.map(k => f[k] ?? null), iso(ctx.now), id);
}
function raise(ctx, e) {
  const dup = one(ctx.db, `SELECT id FROM exceptions WHERE status='open' AND type=? AND IFNULL(container_id,0)=IFNULL(?,0) AND IFNULL(ref_type,'')=IFNULL(?,'') AND IFNULL(ref_id,0)=IFNULL(?,0)`,
    e.type, e.container_id ?? null, e.ref_type ?? null, e.ref_id ?? null);
  if (dup) return dup.id;
  return run(ctx.db, 'INSERT INTO exceptions(ts,type,severity,ref_type,ref_id,container_id,reader_id,detail) VALUES(?,?,?,?,?,?,?,?)',
    iso(ctx.now), e.type, e.severity || 'medium', e.ref_type ?? null, e.ref_id ?? null, e.container_id ?? null, e.reader_id ?? ctx.reader?.id ?? null, e.detail ?? null).lastInsertRowid;
}
function autoResolve(ctx, where, params, note) {
  run(ctx.db, `UPDATE exceptions SET status='resolved',resolved_note=?,resolved_at=? WHERE status='open' AND ${where}`, note, iso(ctx.now), ...params);
}

/* ---------- locations ---------- */
function suggestLocation(ctx, godown_id, item_id, batch) {
  const rows = all(ctx.db, `SELECT l.id,l.code,l.capacity,
    (SELECT COUNT(*) FROM containers c WHERE c.location_id=l.id AND c.status IN ('in_stock','allocated','packed')) AS load,
    (SELECT COUNT(*) FROM containers c WHERE c.location_id=l.id AND c.item_id=? AND IFNULL(c.batch_no,'')=IFNULL(?,'') AND c.status IN ('in_stock','allocated','packed')) AS same
    FROM locations l WHERE l.godown_id=?`, item_id, batch ?? null, godown_id);
  const free = rows.filter(r => r.capacity === 0 || r.load < r.capacity);
  free.sort((a, b) => (b.same > 0) - (a.same > 0) || a.load - b.load || a.code.localeCompare(b.code));
  return free[0] || null;
}

/* ---------- allocation (FEFO) ---------- */
function fefo(ctx, godown_id, item_id, qty) {
  const S = settings(ctx.db);
  const minDate = day(ctx.now + S.min_shelf_days * 864e5);
  return all(ctx.db, `SELECT * FROM containers WHERE status='in_stock' AND item_id=? AND godown_id=? AND expiry>=? ORDER BY expiry ASC, location_id ASC, id ASC LIMIT ?`, item_id, godown_id, minDate, qty);
}
function availability(ctx, godown_id, item_id) {
  const S = settings(ctx.db);
  const minDate = day(ctx.now + S.min_shelf_days * 864e5);
  return one(ctx.db, `SELECT COUNT(*) n FROM containers WHERE status='in_stock' AND item_id=? AND godown_id=? AND expiry>=?`, item_id, godown_id, minDate).n;
}
function releaseOrder(ctx, so_id) {
  for (const c of all(ctx.db, `SELECT * FROM containers WHERE order_id=? AND status IN ('allocated','packed','verified')`, so_id)) {
    setC(ctx, c.id, { status: 'in_stock', order_id: null });
    move(ctx, c, 'release', { ref: 'order ' + so_id });
  }
}
function allocateOrder(ctx, so_id) {
  const so = one(ctx.db, 'SELECT * FROM so WHERE id=?', so_id);
  if (!so) throw new HttpError(404, 'Order not found');
  if (!['new', 'allocated'].includes(so.status)) throw new HttpError(409, 'Order is already ' + so.status + ' and cannot be re-allocated');
  if (all(ctx.db, `SELECT 1 FROM containers WHERE order_id=? AND status IN ('packed','verified')`, so_id).length) throw new HttpError(409, 'Packing has started; cancel the order to re-allocate');
  releaseOrder(ctx, so_id);
  const lines = all(ctx.db, 'SELECT * FROM so_lines WHERE so_id=?', so_id);
  let g = so.godown_id;
  if (!g) {
    let best = null;
    for (const gd of all(ctx.db, 'SELECT id FROM godowns ORDER BY id')) {
      const score = lines.reduce((s, l) => s + Math.min(l.qty, availability(ctx, gd.id, l.item_id)), 0);
      if (!best || score > best.score) best = { id: gd.id, score };
    }
    g = best && best.score > 0 ? best.id : null;
  }
  let short = 0, picked = 0; const shortages = [];
  for (const l of lines) {
    const got = g ? fefo(ctx, g, l.item_id, l.qty) : [];
    for (const c of got) { setC(ctx, c.id, { status: 'allocated', order_id: so_id }); move(ctx, c, 'allocate', { ref: so.number }); }
    picked += got.length;
    if (got.length < l.qty) { short = 1; shortages.push(`item ${l.item_id}: need ${l.qty}, found ${got.length}`); }
  }
  run(ctx.db, 'UPDATE so SET godown_id=?,short=?,status=?,updated_at=? WHERE id=?', g, short, picked > 0 ? 'allocated' : 'new', iso(ctx.now), so_id);
  autoResolve(ctx, `type='SHORT_STOCK' AND ref_type='order' AND ref_id=?`, [so_id], 'Re-allocated');
  if (short) raise(ctx, { type: 'SHORT_STOCK', severity: 'medium', ref_type: 'order', ref_id: so_id, detail: shortages.join('; ') });
  return pickList(ctx.db, so_id);
}
function pickList(db, so_id) {
  return all(db, `SELECT c.code,c.status,c.batch_no,c.expiry,i.sku,i.name item,g.name godown,l.code location
    FROM containers c LEFT JOIN items i ON i.id=c.item_id LEFT JOIN godowns g ON g.id=c.godown_id LEFT JOIN locations l ON l.id=c.location_id
    WHERE c.order_id=? ORDER BY l.code, c.expiry`, so_id);
}
function cancelOrder(ctx, so_id) {
  const so = one(ctx.db, 'SELECT * FROM so WHERE id=?', so_id);
  if (!so) throw new HttpError(404, 'Order not found');
  if (['dispatched', 'cancelled'].includes(so.status)) throw new HttpError(409, 'Order is already ' + so.status);
  releaseOrder(ctx, so_id);
  run(ctx.db, `UPDATE so SET status='cancelled',updated_at=? WHERE id=?`, iso(ctx.now), so_id);
  autoResolve(ctx, `ref_type='order' AND ref_id=?`, [so_id], 'Order cancelled');
}
function refreshOrder(ctx, so_id) {
  const rows = all(ctx.db, 'SELECT status FROM containers WHERE order_id=?', so_id);
  const n = s => rows.filter(r => r.status === s).length;
  const total = rows.length, packed = n('packed'), ver = n('verified');
  const status = ver > 0 ? 'loading' : packed === total && total > 0 ? 'packed' : packed > 0 ? 'picking' : 'allocated';
  run(ctx.db, `UPDATE so SET status=?,updated_at=? WHERE id=? AND status NOT IN ('dispatched','cancelled')`, status, iso(ctx.now), so_id);
  if (['packed', 'loading'].includes(status)) require('./picking').onPacked(ctx.db, ctx.now, so_id);
}
function dispatchOrder(ctx, so_id, force = false) {
  const so = one(ctx.db, 'SELECT * FROM so WHERE id=?', so_id);
  if (!so) throw new HttpError(404, 'Order not found');
  if (so.status === 'dispatched') throw new HttpError(409, 'Already dispatched');
  if (so.status === 'cancelled') throw new HttpError(409, 'Order is cancelled');
  if (so.hold) throw new HttpError(409, 'Order is on hold: ' + (so.hold_reason || 'approval needed'));
  const cs = all(ctx.db, 'SELECT * FROM containers WHERE order_id=?', so_id);
  if (!cs.length) throw new HttpError(409, 'No containers are allocated to this order');
  if (!force && cs.some(c => c.status !== 'verified')) throw new HttpError(409, 'Not every container has been verified at the dispatch gate');
  for (const c of cs) {
    setC(ctx, c.id, { status: 'dispatched', customer_id: so.customer_id, godown_id: null, location_id: null, loc_confirmed: 0, cycles: c.cycles + 1 });
    move(ctx, c, 'dispatch', { from: c.godown_id, ref: so.number });
  }
  const noteNo = nextNo(ctx.db, 'DN', 'DN-');
  const id = run(ctx.db, 'INSERT INTO dispatch_notes(number,so_id,created_at) VALUES(?,?,?)', noteNo, so_id, iso(ctx.now)).lastInsertRowid;
  run(ctx.db, `UPDATE so SET status='dispatched',dispatched_at=?,updated_at=? WHERE id=?`, iso(ctx.now), iso(ctx.now), so_id);
  autoResolve(ctx, `ref_type='order' AND ref_id=?`, [so_id], 'Dispatched');
  return { id, number: noteNo };
}
function maybeAutoDispatch(ctx, so_id) {
  const S = settings(ctx.db);
  const so = one(ctx.db, 'SELECT * FROM so WHERE id=?', so_id);
  if (!S.auto_dispatch || S.gate_requires_invoice || !so || so.short || so.hold || so.status === 'dispatched') return null;
  const cs = all(ctx.db, 'SELECT status FROM containers WHERE order_id=?', so_id);
  if (!cs.length || cs.some(c => c.status !== 'verified')) return null;
  if (one(ctx.db, `SELECT 1 x FROM exceptions WHERE status='open' AND ref_type='order' AND ref_id=?`, so_id)) return null;
  return dispatchOrder(ctx, so_id);
}

/* ---------- transfers ---------- */
function createTransfer(ctx, { from_godown, to_godown, lines }) {
  if (from_godown === to_godown) throw new HttpError(400, 'Choose two different godowns');
  const picks = [];
  for (const l of lines) {
    const got = fefo(ctx, from_godown, l.item_id, l.qty);
    if (got.length < l.qty) throw new HttpError(409, `Only ${got.length} of ${l.qty} containers available for item ${l.item_id} in the source godown`);
    picks.push(...got);
  }
  const number = nextNo(ctx.db, 'TR', 'TR-');
  const id = run(ctx.db, 'INSERT INTO transfers(number,from_godown,to_godown,created_at,updated_at) VALUES(?,?,?,?,?)', number, from_godown, to_godown, iso(ctx.now), iso(ctx.now)).lastInsertRowid;
  for (const c of picks) { setC(ctx, c.id, { status: 'allocated', transfer_id: id }); move(ctx, c, 'allocate', { ref: number }); }
  return { id, number, count: picks.length };
}

/* ---------- tags ---------- */
function issueTags(ctx, { po_id, line_id, qty, codes, reuse_empty = true, qty_per_container }) {
  const po = one(ctx.db, 'SELECT * FROM po WHERE id=?', po_id);
  const line = one(ctx.db, 'SELECT * FROM po_lines WHERE id=? AND po_id=?', line_id, po_id);
  if (!po || !line) throw new HttpError(404, 'Purchase order line not found');
  const item = one(ctx.db, 'SELECT * FROM items WHERE id=?', line.item_id);
  const issued = one(ctx.db, 'SELECT COUNT(*) n FROM containers WHERE po_line_id=?', line_id).n;
  const remaining = line.qty - issued;
  const want = codes ? codes.length : (qty ?? remaining);
  if (!Number.isInteger(want) || want < 1) throw new HttpError(400, 'Nothing to issue');
  if (want > remaining) throw new HttpError(409, `Only ${remaining} tags are left to issue on this line`);
  const batch = line.batch_no || 'B' + day(ctx.now).replace(/-/g, '').slice(2) + '-' + po.number.slice(-3);
  const expiry = line.expiry || day(ctx.now + item.shelf_days * 864e5);
  const unitQty = qty_per_container != null ? Number(qty_per_container) : item.unit_qty;
  if (!(unitQty >= 0)) throw new HttpError(400, 'qty_per_container must be a number');
  const out = [];
  let reuse = [];
  if (reuse_empty && !codes) reuse = all(ctx.db, `SELECT * FROM containers WHERE status='empty' AND container_type=? ORDER BY cycles ASC,id ASC LIMIT ?`, item.container_type, want);
  for (const c of reuse) {
    setC(ctx, c.id, { item_id: item.id, batch_no: batch, expiry, qty: unitQty, tag_verified: 0, status: 'pending', po_id, po_line_id: line_id, location_id: null, loc_confirmed: 0 });
    move(ctx, c, 'reuse', { ref: po.number });
    out.push({ code: c.code, reused: true });
  }
  for (let i = out.length; i < want; i++) {
    let code;
    if (codes) code = norm(codes[i]);
    else code = 'SRI-' + (Number(nextNo(ctx.db, 'TAG', '').replace(/^0+/, '')) + 100000).toString(36).toUpperCase().padStart(6, '0');
    if (!/^[A-Z0-9._:-]{4,64}$/.test(code)) throw new HttpError(400, 'Tag codes must be 4-64 letters, digits, dot, colon, dash or underscore: ' + code);
    if (one(ctx.db, 'SELECT 1 x FROM containers WHERE code=?', code)) throw new HttpError(409, 'Tag code already exists: ' + code);
    const id = run(ctx.db, `INSERT INTO containers(code,item_id,container_type,batch_no,expiry,qty,status,po_id,po_line_id,created_at,updated_at) VALUES(?,?,?,?,?,?,'pending',?,?,?,?)`,
      code, item.id, item.container_type, batch, expiry, unitQty, po_id, line_id, iso(ctx.now), iso(ctx.now)).lastInsertRowid;
    move(ctx, { id }, 'tag_issued', { ref: po.number });
    out.push({ code, reused: false });
  }
  return { batch, expiry, tags: out };
}

/* ---------- tag replacement ---------- */
const TAG_REASONS = ['damaged', 'lost_tag', 'unreadable', 'other'];
function replaceTag(ctx, { code, new_code, reason }) {
  const c = one(ctx.db, 'SELECT * FROM containers WHERE code=?', norm(code));
  if (!c) throw new HttpError(404, 'Container not found');
  if (!TAG_REASONS.includes(reason)) throw new HttpError(400, 'reason must be one of ' + TAG_REASONS.join(', '));
  const nc = norm(new_code);
  if (!/^[A-Z0-9._:-]{4,64}$/.test(nc)) throw new HttpError(400, 'New tag code must be 4-64 letters, digits, dot, colon, dash or underscore');
  if (one(ctx.db, 'SELECT 1 x FROM containers WHERE code=?', nc) || one(ctx.db, 'SELECT 1 x FROM tag_history WHERE old_code=?', nc)) throw new HttpError(409, 'That tag code has been used already');
  run(ctx.db, 'INSERT INTO tag_history(ts,container_id,old_code,new_code,reason,user_id) VALUES(?,?,?,?,?,?)', iso(ctx.now), c.id, c.code, nc, reason, ctx.user_id ?? null);
  setC(ctx, c.id, { code: nc, tag_verified: 0 });
  move(ctx, c, 'tag_replaced', { ref: `${c.code} -> ${nc} (${reason})` });
  return { old_code: c.code, new_code: nc };
}

/* ---------- supplier arrival verification ---------- */
function arrivalLines(db, arrival) {
  return all(db, `SELECT l.id line_id,i.name item,l.qty ordered,
    (SELECT COUNT(*) FROM containers WHERE po_line_id=l.id) tagged,
    (SELECT COUNT(*) FROM containers WHERE po_line_id=l.id AND status<>'pending') received
    FROM po_lines l JOIN items i ON i.id=l.item_id WHERE l.po_id=?`, arrival.po_id)
    .map(x => ({ ...x, short: x.ordered - x.received, untagged: x.ordered - x.tagged }));
}
function verifyArrival(ctx, id, { extra_untagged = 0, note }) {
  const a = one(ctx.db, 'SELECT * FROM arrivals WHERE id=?', id);
  if (!a) throw new HttpError(404, 'Arrival not found');
  if (a.status === 'verified') throw new HttpError(409, 'Already verified');
  const extra = Number(extra_untagged);
  if (!Number.isInteger(extra) || extra < 0) throw new HttpError(400, 'extra_untagged must be a whole number');
  const po = one(ctx.db, 'SELECT * FROM po WHERE id=?', a.po_id);
  const lines = arrivalLines(ctx.db, a);
  const short = lines.reduce((s, l) => s + Math.max(0, l.short), 0);
  if (short > 0) raise(ctx, { type: 'PO_SHORT', severity: 'medium', ref_type: 'po', ref_id: a.po_id, reader_id: null, detail: `${a.number} / ${po.number}: ${short} container(s) ordered but not received${note ? '. ' + note : ''}` });
  if (extra > 0) raise(ctx, { type: 'PO_EXTRA', severity: 'high', ref_type: 'po', ref_id: a.po_id, reader_id: null, detail: `${a.number} / ${po.number}: ${extra} container(s) arrived without an order or tag${note ? '. ' + note : ''}` });
  run(ctx.db, `UPDATE arrivals SET status='verified',verified_at=?,extra_untagged=?,note=COALESCE(?,note) WHERE id=?`, iso(ctx.now), extra, note || null, id);
  return { lines, short, extra, matched: short === 0 && extra === 0 };
}

/* ---------- read handlers ---------- */
const R = (result, action, detail, exception_id) => ({ result, action, detail, exception_id: exception_id ?? null });
const ignored = d => R('ignored', 'none', d);

function attachOrder(ctx) {
  const rows = all(ctx.db, `SELECT id FROM so WHERE godown_id=? AND status IN ('picking','packed','loading')`, ctx.reader.godown_id);
  return rows.length === 1 ? rows[0].id : null;
}
function reject(ctx, c, type, detail, severity = 'high', ref) {
  const oid = ref === undefined ? attachOrder(ctx) : ref;
  const id = raise(ctx, { type, severity, ref_type: oid ? 'order' : null, ref_id: oid, container_id: c.id, detail });
  return R('rejected', type, detail, id);
}

function receivePO(ctx, c) {
  const g = ctx.reader.godown_id;
  let grn = one(ctx.db, 'SELECT * FROM grns WHERE po_id=? AND godown_id=? AND closed=0', c.po_id, g);
  if (!grn) {
    const number = nextNo(ctx.db, 'GRN', 'GRN-');
    const id = run(ctx.db, 'INSERT INTO grns(number,po_id,godown_id,created_at) VALUES(?,?,?,?)', number, c.po_id, g, iso(ctx.now)).lastInsertRowid;
    grn = { id, number };
  }
  const loc = ctx.S.auto_putaway ? suggestLocation(ctx, g, c.item_id, c.batch_no) : null;
  const arr = one(ctx.db, `SELECT * FROM arrivals WHERE po_id=? AND godown_id=? AND status IN ('arrived','receiving') ORDER BY id DESC`, c.po_id, g);
  if (arr) { run(ctx.db, `UPDATE arrivals SET status='receiving' WHERE id=?`, arr.id); run(ctx.db, 'UPDATE grns SET arrival_id=? WHERE id=? AND arrival_id IS NULL', arr.id, grn.id); }
  setC(ctx, c.id, { status: 'in_stock', godown_id: g, location_id: loc?.id ?? null, loc_confirmed: 0 });
  run(ctx.db, 'INSERT INTO grn_lines(grn_id,container_id,ts) VALUES(?,?,?)', grn.id, c.id, iso(ctx.now));
  move(ctx, c, 'receive', { to: g, loc: loc?.id, ref: grn.number });
  const left = one(ctx.db, `SELECT COUNT(*) n FROM containers WHERE po_id=? AND status='pending'`, c.po_id).n;
  run(ctx.db, 'UPDATE po SET status=?,updated_at=? WHERE id=?', left === 0 ? 'received' : 'partial', iso(ctx.now), c.po_id);
  if (left === 0) { run(ctx.db, 'UPDATE grns SET closed=1 WHERE po_id=?', c.po_id); autoResolve(ctx, `type='MISSED_READ' AND ref_type='po' AND ref_id=?`, [c.po_id], 'All containers received'); }
  return R('ok', 'received', `${grn.number}${loc ? ', put away to ' + loc.code : ''}${c.tag_verified ? '' : ' (tag was not encoded-checked)'}`);
}
function receiveTransfer(ctx, c) {
  const t = one(ctx.db, 'SELECT * FROM transfers WHERE id=?', c.transfer_id);
  if (!t) return reject(ctx, c, 'UNEXPECTED_STATUS', 'In transit with no transfer record', 'high', null);
  if (t.to_godown !== ctx.reader.godown_id) return reject(ctx, c, 'WRONG_GODOWN', `Transfer ${t.number} is for another godown`, 'high', null);
  const loc = ctx.S.auto_putaway ? suggestLocation(ctx, t.to_godown, c.item_id, c.batch_no) : null;
  setC(ctx, c.id, { status: 'in_stock', godown_id: t.to_godown, location_id: loc?.id ?? null, loc_confirmed: 0, transfer_id: null });
  move(ctx, c, 'transfer_in', { from: t.from_godown, to: t.to_godown, loc: loc?.id, ref: t.number });
  const left = one(ctx.db, `SELECT COUNT(*) n FROM containers WHERE transfer_id=?`, t.id).n;
  run(ctx.db, 'UPDATE transfers SET status=?,updated_at=? WHERE id=?', left === 0 ? 'received' : 'in_transit', iso(ctx.now), t.id);
  if (left === 0) autoResolve(ctx, `type='TRANSFER_MISSING' AND ref_type='transfer' AND ref_id=?`, [t.id], 'All containers received');
  return R('ok', 'transfer_received', t.number + (loc ? ', put away to ' + loc.code : ''));
}
function returnContainer(ctx, c) {
  const found = c.status === 'lost';
  setC(ctx, c.id, { status: 'empty', godown_id: ctx.reader.godown_id, location_id: null, loc_confirmed: 0, customer_id: null, order_id: null });
  move(ctx, c, found ? 'found' : 'return', { to: ctx.reader.godown_id });
  autoResolve(ctx, `type='OVERDUE_CONTAINER' AND container_id=?`, [c.id], 'Container returned');
  return R('ok', found ? 'found' : 'returned', 'Container is back and empty');
}

function handle(ctx, c, touched) {
  const zone = ctx.zone, g = ctx.reader.godown_id;
  switch (zone) {
    case 'DOCK_IN':
      if (c.status === 'pending') return receivePO(ctx, c);
      if (c.status === 'in_transit') return receiveTransfer(ctx, c);
      if (['dispatched', 'empty', 'lost'].includes(c.status)) return c.status === 'empty' ? ignored('Already recorded as empty') : returnContainer(ctx, c);
      return ignored('Already ' + c.status);
    case 'ENCODE':
      if (c.status !== 'pending') return ignored('Not waiting for tagging (' + c.status + ')');
      if (c.tag_verified) return ignored('Tag already checked');
      setC(ctx, c.id, { tag_verified: 1 });
      move(ctx, c, 'tag_verified', { ref: 'encoder ' + ctx.reader.code });
      return R('ok', 'tag_verified', 'Tag read back correctly');
    case 'RETURN':
      if (['dispatched', 'lost'].includes(c.status)) return returnContainer(ctx, c);
      return ignored(c.status === 'empty' ? 'Already recorded as empty' : 'Not out with a customer (' + c.status + ')');
    case 'RACK': {
      const loc = ctx.loc;
      if (c.status === 'in_stock') {
        if (c.godown_id === g && c.location_id === loc.id && c.loc_confirmed) return ignored('Already at ' + loc.code);
        const type = c.loc_confirmed ? 'relocate' : 'putaway';
        setC(ctx, c.id, { godown_id: g, location_id: loc.id, loc_confirmed: 1 });
        move(ctx, c, type, { to: g, loc: loc.id });
        return R('ok', type, loc.code);
      }
      if (['allocated', 'packed'].includes(c.status)) return ignored('Reserved container seen at ' + loc.code);
      return reject(ctx, c, 'UNEXPECTED_STATUS', `Container is ${c.status} but was scanned at rack ${loc.code}`, 'medium', null);
    }
    case 'PACK': {
      if (c.status === 'packed') return ignored('Already packed');
      if (c.status === 'allocated' && c.order_id) {
        if (c.expiry < day(ctx.now)) return reject(ctx, c, 'EXPIRED_STOCK', 'Container expired on ' + c.expiry, 'high', c.order_id);
        setC(ctx, c.id, { status: 'packed' });
        move(ctx, c, 'pack', { ref: 'order ' + c.order_id });
        touched.add(c.order_id); refreshOrder(ctx, c.order_id);
        return R('ok', 'packed', 'Matches order');
      }
      return reject(ctx, c, 'WRONG_PICK', `Container is ${c.status} and not on any order being packed`);
    }
    case 'DOCK_OUT': {
      if (c.status === 'verified') return ignored('Already verified');
      if (c.status === 'allocated' && c.transfer_id) {
        if (c.godown_id !== g) return reject(ctx, c, 'WRONG_GODOWN', 'Container belongs to another godown', 'high', null);
        const t = one(ctx.db, 'SELECT * FROM transfers WHERE id=?', c.transfer_id);
        setC(ctx, c.id, { status: 'in_transit', godown_id: null, location_id: null, loc_confirmed: 0 });
        move(ctx, c, 'transfer_out', { from: g, to: t.to_godown, ref: t.number });
        run(ctx.db, `UPDATE transfers SET status='in_transit',updated_at=? WHERE id=?`, iso(ctx.now), t.id);
        return R('ok', 'transfer_out', t.number);
      }
      if (['packed', 'allocated'].includes(c.status) && c.order_id) {
        if (c.status === 'allocated' && ctx.S.require_pack) return reject(ctx, c, 'SKIPPED_PACK', 'Container has not been through packing', 'medium', c.order_id);
        if (c.godown_id !== g) return reject(ctx, c, 'WRONG_GODOWN', 'Container belongs to another godown', 'high', c.order_id);
        if (c.expiry < day(ctx.now)) return reject(ctx, c, 'EXPIRED_STOCK', 'Container expired on ' + c.expiry, 'high', c.order_id);
        setC(ctx, c.id, { status: 'verified' });
        move(ctx, c, 'verify', { ref: 'order ' + c.order_id });
        touched.add(c.order_id); refreshOrder(ctx, c.order_id);
        return R('ok', 'verified', 'Matches order');
      }
      return reject(ctx, c, 'WRONG_DISPATCH', `Container is ${c.status} and not on any order being loaded`);
    }
  }
  return ignored('Reader zone does not process scans');
}

function ingest(ctx, { reader, codes, mode, location_code, manual = false }) {
  const S = settings(ctx.db);
  if (!Array.isArray(codes) || !codes.length) throw new HttpError(400, 'codes must be a non-empty list');
  if (codes.length > 2000) throw new HttpError(400, 'Too many codes in one request (max 2000)');
  let zone = reader.zone;
  if (zone === 'MOBILE') {
    zone = MODE_ZONE[mode];
    if (!zone) throw new HttpError(400, 'Handheld scans need a mode: receive, putaway, pack, dispatch or return');
  }
  let loc = null;
  if (zone === 'RACK') {
    loc = reader.location_id ? one(ctx.db, 'SELECT * FROM locations WHERE id=?', reader.location_id)
      : one(ctx.db, 'SELECT * FROM locations WHERE code=? AND godown_id=?', norm(location_code), reader.godown_id);
    if (!loc) throw new HttpError(400, 'Putaway needs a valid location code in this godown');
  }
  const c2 = { ...ctx, reader, zone, loc, S };
  const touched = new Set(), results = [], seen = new Set();
  const win = ctx.now - S.dedupe_seconds * 1000;
  for (const raw of codes) {
    const code = norm(raw);
    if (!code) continue;
    let r;
    let c = one(ctx.db, 'SELECT * FROM containers WHERE code=?', code);
    if (seen.has(code) || (!manual && one(ctx.db, `SELECT 1 x FROM scan_events WHERE reader_id=? AND code=? AND ts>=? AND result<>'duplicate' AND IFNULL(zone,?)=?`, reader.id, code, win, zone, zone))) {
      r = R('duplicate', 'none', 'Repeat read filtered');
    } else if (!c) {
      const old = one(ctx.db, 'SELECT new_code FROM tag_history WHERE old_code=? ORDER BY id DESC', code);
      if (old) { const id = raise(c2, { type: 'RETIRED_TAG', severity: 'medium', detail: `Tag ${code} was replaced by ${old.new_code}. Remove the old tag.`, ref_type: null }); r = R('rejected', 'RETIRED_TAG', 'Old tag was replaced by ' + old.new_code, id); }
      else { const id = raise(c2, { type: 'UNKNOWN_TAG', severity: 'medium', detail: `Tag ${code} is not in the system`, ref_type: null }); r = R('unknown', 'UNKNOWN_TAG', 'Tag is not in the system', id); }
    } else r = handle(c2, c, touched);
    seen.add(code);
    run(ctx.db, 'INSERT INTO scan_events(ts,reader_id,code,result,detail,container_id,zone) VALUES(?,?,?,?,?,?,?)', ctx.now, reader.id, code, r.result, r.detail, c?.id ?? null, zone);
    results.push({ code, ...r });
  }
  const dispatched = [];
  for (const oid of touched) { const d = maybeAutoDispatch(c2, oid); if (d) dispatched.push({ order_id: oid, note: d.number, note_id: d.id }); }
  const summary = { total: results.length };
  for (const r of results) summary[r.result] = (summary[r.result] || 0) + 1;
  return { reader: reader.code, zone, results, summary, dispatched, alarm: results.some(x => x.result === 'rejected' || x.result === 'unknown') };
}

/* ---------- manual fallback for exceptions ---------- */
function resolveException(ctx, id, { note, action }) {
  const e = one(ctx.db, 'SELECT * FROM exceptions WHERE id=?', id);
  if (!e) throw new HttpError(404, 'Exception not found');
  if (e.status !== 'open') throw new HttpError(409, 'Already resolved');
  if (!note || String(note).trim().length < 3) throw new HttpError(400, 'A short note explaining the resolution is required');
  let outcome = null;
  if (action === 'mark_lost') {
    if (!e.container_id) throw new HttpError(400, 'This exception has no container');
    const c = one(ctx.db, 'SELECT * FROM containers WHERE id=?', e.container_id);
    setC(ctx, c.id, { status: 'lost', godown_id: null, location_id: null, order_id: null, transfer_id: null });
    move(ctx, c, 'lost', { ref: 'exception ' + id });
  } else if (action === 'manual_read') {
    if (!e.container_id || !e.reader_id) throw new HttpError(400, 'Manual read needs a container and a reader');
    const reader = one(ctx.db, 'SELECT * FROM readers WHERE id=?', e.reader_id);
    const c = one(ctx.db, 'SELECT code FROM containers WHERE id=?', e.container_id);
    if (reader.zone === 'MOBILE' || reader.zone === 'RACK') throw new HttpError(400, 'Manual read is not available for this reader type');
    run(ctx.db, `UPDATE exceptions SET status='resolved',resolved_by=?,resolved_note=?,resolved_at=? WHERE id=?`, ctx.user_id ?? null, note, iso(ctx.now), id);
    outcome = ingest(ctx, { reader, codes: [c.code], manual: true });
    return { ok: true, outcome };
  } else if (action && action !== 'ignore') throw new HttpError(400, 'Unknown action');
  run(ctx.db, `UPDATE exceptions SET status='resolved',resolved_by=?,resolved_note=?,resolved_at=? WHERE id=?`, ctx.user_id ?? null, note, iso(ctx.now), id);
  if (e.ref_type === 'order') { refreshOrder(ctx, e.ref_id); maybeAutoDispatch({ ...ctx, S: settings(ctx.db) }, e.ref_id); }
  return { ok: true, outcome };
}

/* ---------- periodic checks for missed reads ---------- */
function sweep(ctx) {
  const S = settings(ctx.db);
  const raised = [];
  const idle = iso(ctx.now - S.missed_read_minutes * 60000);
  for (const so of all(ctx.db, `SELECT * FROM so WHERE status IN ('picking','loading') AND updated_at<?`, idle)) {
    const want = so.status === 'picking' ? ['allocated'] : ['allocated', 'packed'];
    const miss = all(ctx.db, `SELECT code FROM containers WHERE order_id=? AND status IN (${want.map(() => '?').join(',')})`, so.id, ...want).map(r => r.code);
    if (miss.length) raised.push(raise(ctx, { type: 'MISSED_READ', severity: 'high', ref_type: 'order', ref_id: so.id, reader_id: null, detail: `${so.number}: ${miss.length} container(s) not scanned yet: ${miss.slice(0, 10).join(', ')}` }));
  }
  for (const p of all(ctx.db, `SELECT * FROM po WHERE status='partial' AND updated_at<?`, idle)) {
    const miss = one(ctx.db, `SELECT COUNT(*) n FROM containers WHERE po_id=? AND status='pending'`, p.id).n;
    if (miss) raised.push(raise(ctx, { type: 'MISSED_READ', severity: 'medium', ref_type: 'po', ref_id: p.id, reader_id: null, detail: `${p.number}: ${miss} tagged container(s) not read at the inbound gate` }));
  }
  for (const t of all(ctx.db, `SELECT * FROM transfers WHERE status='in_transit' AND updated_at<?`, iso(ctx.now - S.transfer_missing_hours * 3600000))) {
    const miss = one(ctx.db, `SELECT COUNT(*) n FROM containers WHERE transfer_id=?`, t.id).n;
    if (miss) raised.push(raise(ctx, { type: 'TRANSFER_MISSING', severity: 'high', ref_type: 'transfer', ref_id: t.id, reader_id: null, detail: `${t.number}: ${miss} container(s) not received at the destination` }));
  }
  for (const c of all(ctx.db, `SELECT * FROM containers WHERE status='dispatched' AND updated_at<? LIMIT 500`, iso(ctx.now - S.return_overdue_days * 864e5))) {
    raised.push(raise(ctx, { type: 'OVERDUE_CONTAINER', severity: 'low', container_id: c.id, reader_id: null, detail: `${c.code} has been out since ${c.updated_at.slice(0, 10)}` }));
  }
  return { raised: raised.length };
}

module.exports = { arrivalLines, replaceTag, verifyArrival, ingest, allocateOrder, cancelOrder, dispatchOrder, createTransfer, issueTags, resolveException, sweep, pickList, refreshOrder, raise, move, setC, iso, day, norm };
