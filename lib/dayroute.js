'use strict';
/* The day's delivery run: every open order that is due, grouped into one stop per customer, in the order to drive. */
const { all, settings } = require('./db');
const ST = require('./stages');
const R = require('./route');
const G = require('./geo');

function build(db, date) {
  const S = settings(db), depot = { lat: S.depot_lat, lng: S.depot_lng, name: S.depot_name };
  const rows = all(db, `SELECT s.id,s.number,s.status,s.hold,s.hold_reason,s.delivery_date,s.customer_id,(SELECT COUNT(*) FROM so_lines l WHERE l.so_id=s.id) lines,s.short,s.delivered_at,(SELECT COUNT(*) FROM containers k WHERE k.order_id=s.id) containers,(SELECT COUNT(*) FROM containers k WHERE k.order_id=s.id AND k.status IN ('verified','dispatched')) verified,
    c.name,c.phone,c.alt_phone,c.contact_person,c.address,c.city,c.map_location,c.delivery_time,c.lat,c.lng,c.geo_src,c.service_min,c.delivery_notes,c.area
    FROM so s JOIN customers c ON c.id=s.customer_id WHERE s.status NOT IN ('dispatched','cancelled') AND (s.delivery_date IS NULL OR s.delivery_date<=?) ORDER BY c.name,s.id`, date);
  const held = rows.filter(r => r.hold), by = new Map();
  for (const r of rows.filter(x => !x.hold)) {
    let s = by.get(r.customer_id);
    if (!s) by.set(r.customer_id, s = { id: r.customer_id, customer: r.name, time: r.delivery_time, lat: r.lat, lng: r.lng, geo_src: r.geo_src, service_min: r.service_min, phone: r.phone || r.alt_phone, contact: r.contact_person, address: [r.address, r.city].filter(Boolean).join(', '), place: r.map_location, notes: r.delivery_notes, orders: [], lines: 0, ready: true });
    { const st = ST.stageOf(r, ST.invoiceOf(db, r.id)); s.orders.push({ id: r.id, number: r.number, status: r.status, due: r.delivery_date, stage: st.key, stage_label: st.label, next: st.next }); } s.lines += r.lines;
    if (!['packed', 'loading', 'verified'].includes(r.status)) s.ready = false;
  }
  const p = R.plan(depot, [...by.values()], { roadFactor: S.route_road_factor, speedKmph: S.route_speed_kmph, stopMinutes: S.route_stop_minutes, startTime: S.route_start_time, maxStops: S.route_max_stops });
  const far = s => Number.isFinite(s.lat) && G.km(depot, s) > 150;
  p.stops.forEach(s => { s.approx = s.geo_src === 'approx'; s.far = far(s); });
  p.no_location.forEach(s => { s.has_place = !!s.place; });
  const done = all(db, `SELECT s.id,s.number,s.customer_id,s.status,s.dispatched_at,s.delivered_at,s.received_by,c.name customer,c.phone,c.address FROM so s JOIN customers c ON c.id=s.customer_id WHERE s.status='dispatched' AND (s.delivered_at IS NULL OR substr(s.delivered_at,1,10)>=?) ORDER BY (s.delivered_at IS NOT NULL), s.dispatched_at DESC LIMIT 150`, date).map(o => { const inv = ST.invoiceOf(db, o.id), st = ST.stageOf({ status: 'dispatched', hold: 0, delivered_at: o.delivered_at }, inv); return { ...o, stage: st.key, stage_label: st.label, next: st.next, invoice: inv }; });
  return { date, depot, ...p, dispatched: done, held: held.map(h => ({ id: h.id, number: h.number, customer: h.name, reason: h.hold_reason })), orders: rows.length };
}
module.exports = { build };
