'use strict';
/* Scheduled and event-driven automation. Nothing here needs a person: each job logs what it did. */
const fs = require('node:fs');
const path = require('node:path');
const { one, all, run, settings, nextNo, tx } = require('./db');
const E = require('./engine');

const log = (ctx, job, detail) => run(ctx.db, 'INSERT INTO automation_log(ts,job,detail) VALUES(?,?,?)', E.iso(ctx.now), job, detail);

/* Issue tags for every line of a purchase order (used when an order is created). */
function issueAll(ctx, po_id) {
  let n = 0;
  for (const l of all(ctx.db, 'SELECT id FROM po_lines WHERE po_id=?', po_id)) n += E.issueTags(ctx, { po_id, line_id: l.id }).tags.length;
  return n;
}

/* Close a delivery by itself when every ordered container has been read at the gate.
   With timeout=true, also close deliveries that have been waiting too long, which raises PO_SHORT. */
function arrivals(ctx, { timeout = false } = {}) {
  const S = settings(ctx.db), done = [];
  for (const a of all(ctx.db, `SELECT * FROM arrivals WHERE status IN ('arrived','receiving')`)) {
    const lines = E.arrivalLines(ctx.db, a), short = lines.reduce((s, l) => s + Math.max(0, l.short), 0);
    const waited = ctx.now - Date.parse(a.arrived_at);
    if (short === 0) { E.verifyArrival(ctx, a.id, { extra_untagged: 0, note: 'Closed automatically: everything ordered was read at the gate' }); done.push(`${a.number} verified, nothing short`); }
    else if (timeout && S.arrival_close_minutes > 0 && waited > S.arrival_close_minutes * 60000) { E.verifyArrival(ctx, a.id, { extra_untagged: 0, note: `Closed automatically after ${S.arrival_close_minutes} minutes` }); done.push(`${a.number} closed with ${short} short`); }
  }
  return done.length ? done.join('; ') : null;
}

function expiry(ctx) {
  const S = settings(ctx.db), today = E.day(ctx.now), limit = E.day(ctx.now + S.expiry_alert_days * 864e5);
  let n = 0;
  const groups = all(ctx.db, `SELECT c.item_id,c.batch_no,c.expiry,MIN(c.id) cid,COUNT(*) qty,i.name FROM containers c JOIN items i ON i.id=c.item_id WHERE c.status='in_stock' AND c.expiry<=? GROUP BY c.item_id,c.batch_no,c.expiry`, limit);
  for (const g of groups) {
    const days = Math.round((Date.parse(g.expiry) - Date.parse(today)) / 864e5), expired = days < 0;
    const before = one(ctx.db, 'SELECT COUNT(*) n FROM exceptions').n;
    E.raise(ctx, { type: expired ? 'EXPIRED' : 'EXPIRY_NEAR', severity: expired ? 'high' : 'medium', container_id: g.cid, reader_id: null, detail: `${g.name} batch ${g.batch_no}: ${g.qty} container(s) ${expired ? 'expired ' + (-days) + ' day(s) ago' : 'expire in ' + days + ' day(s)'} (${g.expiry}). Sell or move these first.` });
    if (one(ctx.db, 'SELECT COUNT(*) n FROM exceptions').n > before) n++;
  }
  run(ctx.db, `UPDATE exceptions SET status='resolved',resolved_note='No longer in stock',resolved_at=? WHERE status='open' AND type IN ('EXPIRED','EXPIRY_NEAR') AND NOT EXISTS (SELECT 1 FROM containers c WHERE c.id=exceptions.container_id AND c.status='in_stock')`, E.iso(ctx.now));
  return n ? `${n} expiry alert(s) raised` : null;
}

function reorder(ctx) {
  const S = settings(ctx.db), out = [];
  for (const it of all(ctx.db, `SELECT * FROM items WHERE active=1 AND reorder_level>0`)) {
    const have = one(ctx.db, `SELECT COUNT(*) n FROM containers WHERE item_id=? AND status IN ('in_stock','allocated','packed')`, it.id).n;
    const incoming = one(ctx.db, `SELECT IFNULL(SUM(l.qty-(SELECT COUNT(*) FROM containers c WHERE c.po_line_id=l.id AND c.status<>'pending')),0) n FROM po_lines l JOIN po p ON p.id=l.po_id WHERE l.item_id=? AND p.status IN ('open','partial')`, it.id).n;
    const total = have + incoming;
    if (total >= it.reorder_level) { run(ctx.db, `UPDATE exceptions SET status='resolved',resolved_note='Stock is back above the reorder level',resolved_at=? WHERE status='open' AND type='REORDER' AND ref_type='item' AND ref_id=?`, E.iso(ctx.now), it.id); continue; }
    const want = it.reorder_qty > 0 ? it.reorder_qty : Math.max(1, Math.ceil(it.reorder_level * S.reorder_cover) - total);
    const godown = it.default_godown_id || one(ctx.db, 'SELECT id FROM godowns ORDER BY id LIMIT 1')?.id;
    if (it.default_supplier_id && godown) {
      const number = nextNo(ctx.db, 'PO', 'PO-'), t = E.iso(ctx.now);
      const id = run(ctx.db, `INSERT INTO po(number,supplier_id,godown_id,created_at,updated_at,source) VALUES(?,?,?,?,?,'auto')`, number, it.default_supplier_id, godown, t, t).lastInsertRowid;
      run(ctx.db, 'INSERT INTO po_lines(po_id,item_id,qty) VALUES(?,?,?)', id, it.id, want);
      if (S.auto_issue_tags) issueAll(ctx, id);
      out.push(`${number}: ${want} x ${it.name}`);
    } else {
      E.raise(ctx, { type: 'REORDER', severity: 'low', ref_type: 'item', ref_id: it.id, reader_id: null, detail: `${it.name}: ${total} container(s) in stock or on order, reorder level ${it.reorder_level}. Suggested order: ${want}. Set a default supplier on the item and this will be ordered automatically.` });
    }
  }
  return out.length ? 'Purchase orders created: ' + out.join(', ') : null;
}

function cycleCount(ctx) {
  const S = settings(ctx.db), made = [];
  if (!(S.cycle_count_days > 0)) return null;
  for (const g of all(ctx.db, 'SELECT * FROM godowns')) {
    if (one(ctx.db, `SELECT 1 x FROM audits WHERE godown_id=? AND status='open'`, g.id)) continue;
    const last = one(ctx.db, `SELECT MAX(started_at) t FROM audits WHERE godown_id=? AND source='auto'`, g.id).t;
    if (last && ctx.now - Date.parse(last) < S.cycle_count_days * 864e5) continue;
    const loc = one(ctx.db, `SELECT l.id,l.code FROM locations l WHERE l.godown_id=? AND EXISTS (SELECT 1 FROM containers c WHERE c.location_id=l.id AND c.status='in_stock') ORDER BY (SELECT MAX(started_at) FROM audits a WHERE a.location_id=l.id) ASC,l.id ASC LIMIT 1`, g.id);
    if (!loc) continue;
    const number = nextNo(ctx.db, 'AUD', 'AUD-');
    run(ctx.db, `INSERT INTO audits(number,godown_id,location_id,started_at,source) VALUES(?,?,?,?,'auto')`, number, g.id, loc.id, E.iso(ctx.now));
    made.push(`${number} (${g.name}, rack ${loc.code})`);
  }
  return made.length ? 'Cycle count started: ' + made.join(', ') : null;
}

function backup(ctx) {
  const S = settings(ctx.db);
  if (!ctx.backupDir) return null;
  fs.mkdirSync(ctx.backupDir, { recursive: true });
  const file = path.join(ctx.backupDir, `wms-${E.day(ctx.now)}.db`);
  if (fs.existsSync(file)) return null;
  ctx.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const old = fs.readdirSync(ctx.backupDir).filter(f => /^wms-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - S.backup_keep))) fs.unlinkSync(path.join(ctx.backupDir, f));
  return `Backup saved: ${path.basename(file)}`;
}

/* Webhook alerts (works with Slack, Teams, or any URL that accepts JSON with a "text" field). */
function post(url, body) {
  if (typeof fetch !== 'function') return;
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) }).catch(() => {});
}
function alerts(ctx) {
  const S = settings(ctx.db);
  const st = one(ctx.db, `SELECT last_run FROM automation_state WHERE job='alerts_cursor'`);
  const maxId = one(ctx.db, 'SELECT IFNULL(MAX(id),0) n FROM exceptions').n;
  if (!st) { run(ctx.db, `INSERT INTO automation_state(job,last_run) VALUES('alerts_cursor',?)`, maxId); return null; }
  const fresh = all(ctx.db, `SELECT * FROM exceptions WHERE id>? AND severity='high' AND status='open' ORDER BY id LIMIT 20`, st.last_run);
  run(ctx.db, `UPDATE automation_state SET last_run=? WHERE job='alerts_cursor'`, maxId);
  if (!fresh.length) return null;
  post(S.alert_webhook_url, { text: `${S.company_name}: ${fresh.length} new high-priority exception(s)\n` + fresh.map(x => `- ${x.type}: ${x.detail}`).join('\n') });
  return `Alert sent for ${fresh.length} exception(s)`;
}
function digest(ctx) {
  const S = settings(ctx.db), n = (sql, ...p) => one(ctx.db, sql, ...p).n;
  const text = `${S.company_name} daily summary\nOpen exceptions: ${n(`SELECT COUNT(*) n FROM exceptions WHERE status='open'`)}\nOrders waiting: ${n(`SELECT COUNT(*) n FROM so WHERE status IN ('new','allocated','picking','loading')`)}\nContainers with customers: ${n(`SELECT COUNT(*) n FROM containers WHERE status='dispatched'`)}\nStock on hand: ${Math.round(n(`SELECT IFNULL(SUM(qty),0) n FROM containers WHERE status='in_stock'`))} kg`;
  post(S.alert_webhook_url, { text });
  return 'Daily summary sent';
}

const MIN = 60e3, HOUR = 3600e3;
const JOBS = {
  sweep: { label: 'Check for missed reads, late transfers and overdue containers', every: MIN, on: () => true, run: ctx => { const r = E.sweep(ctx); return r.raised ? `${r.raised} exception(s) raised` : null; } },
  arrivals: { label: 'Close supplier deliveries automatically', every: 5 * MIN, on: S => S.auto_verify_arrival, run: ctx => arrivals(ctx, { timeout: true }) },
  alerts: { label: 'Send high-priority exceptions to the alert webhook', every: MIN, on: S => !!S.alert_webhook_url, run: alerts },
  expiry: { label: 'Raise expiry alerts for stock close to its date', every: 6 * HOUR, on: S => S.auto_expiry_alert, run: expiry },
  reorder: { label: 'Reorder items that fall below their level', every: 6 * HOUR, on: S => S.auto_reorder, run: reorder },
  cycle: { label: 'Start a rack cycle count', every: 6 * HOUR, on: S => S.cycle_count_days > 0, run: cycleCount },
  backup: { label: 'Back up the database', every: HOUR, on: S => S.auto_backup, run: backup, noTx: true },
  digest: { label: 'Send the daily summary to the alert webhook', every: 24 * HOUR, on: S => !!S.alert_webhook_url, run: digest }
};

/* Run every job that is due. force = job names to run now, whether due or not. */
function tick(base, { force = [] } = {}) {
  const S = settings(base.db), results = [];
  for (const [name, j] of Object.entries(JOBS)) {
    const forced = force.includes(name);
    if (force.length && !forced) continue;
    if (!forced && !j.on(S)) continue;
    const st = one(base.db, 'SELECT last_run FROM automation_state WHERE job=?', name);
    if (!forced && st && base.now - st.last_run < j.every) continue;
    let detail = null;
    try {
      const go = () => j.run(base);
      detail = j.noTx ? go() : tx(base.db, go);
    } catch (e) { detail = 'Failed: ' + e.message; }
    run(base.db, 'INSERT INTO automation_state(job,last_run) VALUES(?,?) ON CONFLICT(job) DO UPDATE SET last_run=excluded.last_run', name, base.now);
    if (detail) { tx(base.db, () => log(base, name, detail)); results.push({ job: name, detail }); }
  }
  return results;
}
function status(db) {
  const S = settings(db);
  return Object.entries(JOBS).map(([name, j]) => {
    const st = one(db, 'SELECT last_run FROM automation_state WHERE job=?', name);
    const lastLog = one(db, 'SELECT ts,detail FROM automation_log WHERE job=? ORDER BY id DESC LIMIT 1', name);
    return { job: name, label: j.label, enabled: !!j.on(S), every_minutes: Math.round(j.every / MIN), last_run: st ? new Date(st.last_run).toISOString() : null, last_result: lastLog || null };
  });
}
module.exports = { issueAll, arrivals, tick, status, JOBS };
