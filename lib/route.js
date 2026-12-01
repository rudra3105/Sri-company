'use strict';
/* Delivery route from the godown. Customers who asked for a delivery time are visited in time order; customers with no time are fitted in
   wherever they add the fewest kilometres without making a timed customer late. Distances are straight-line x a road factor. */
const { km } = require('./geo');

const toMin = t => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || '')); return m ? +m[1] * 60 + +m[2] : null; };
const hhmm = m => String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(Math.round(m) % 60).padStart(2, '0');

function plan(depot, stops, o = {}) {
  const f = o.roadFactor || 1.3, speed = o.speedKmph || 22, svc = o.stopMinutes ?? 10, start = toMin(o.startTime || '08:00'), maxStops = o.maxStops || 30, grace = o.graceMin ?? 15, early = o.earlyMin ?? 60;
  const d = (a, b) => km(a, b) * f;
  const located = stops.filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lng)), missing = stops.filter(s => !(Number.isFinite(s.lat) && Number.isFinite(s.lng)));
  const want = s => toMin(s.time);
  const stay = s => (s.service_min > 0 ? s.service_min : svc);

  /* Walks a visiting order and returns arrival times, distance, and how many timed customers would be late. */
  function walk(seq, st = start) {
    let pos = depot, t = st, dist = 0, late = 0; const legs = [];
    for (const s of seq) {
      const leg = d(pos, s); let arr = t + leg / speed * 60;
      /* A timed customer is not visited long before the time asked: the vehicle waits instead. */
      if (want(s) != null && arr < want(s) - early) arr = want(s) - early;
      legs.push({ leg, arr }); dist += leg; t = arr + stay(s); pos = s;
      if (want(s) != null && arr > want(s) + grace) late++;
    }
    return { legs, dist: dist + d(pos, depot), late, end: t + d(pos, depot) / speed * 60 };
  }
  const nn = (items, from) => { const left = items.slice(), out = []; let p = from; while (left.length) { let bi = 0, bd = Infinity; left.forEach((s, i) => { const x = d(p, s); if (x < bd) { bd = x; bi = i; } }); p = left.splice(bi, 1)[0]; out.push(p); } return out; };
  const twoOpt = seq => {
    let best = seq.slice(), improved = true, bd = walk(best).dist;
    for (let n = 0; improved && n < 30; n++) { improved = false;
      for (let i = 0; i < best.length - 1; i++) for (let j = i + 1; j < best.length; j++) { const c = best.slice(0, i).concat(best.slice(i, j + 1).reverse(), best.slice(j + 1)), cd = walk(c).dist; if (cd + 1e-9 < bd) { best = c; bd = cd; improved = true; } } }
    return best;
  };

  const timed = located.filter(s => want(s) != null).sort((a, b) => want(a) - want(b) || a.id - b.id), free = located.filter(s => want(s) == null);
  let seq = [];
  if (!timed.length) seq = located.length > 2 && located.length <= 120 ? twoOpt(nn(located, depot)) : nn(located, depot);
  else {
    /* Customers asking for the same time are ordered by distance among themselves. */
    let p = depot;
    for (let i = 0; i < timed.length;) { let j = i; while (j < timed.length && want(timed[j]) === want(timed[i])) j++; const grp = nn(timed.slice(i, j), p); seq.push(...grp); p = grp[grp.length - 1]; i = j; }
    for (const s of free.slice().sort((a, b) => d(depot, b) - d(depot, a))) {
      let best = null;
      for (let i = 0; i <= seq.length; i++) {
        const c = seq.slice(0, i).concat([s], seq.slice(i)), w = walk(c);
        if (!best || w.late < best.late || (w.late === best.late && w.dist < best.dist)) best = { c, late: w.late, dist: w.dist };
      }
      seq = best.c;
    }
  }
  /* Trips of at most maxStops, each starting and ending at the godown. */
  const trips = []; for (let i = 0; i < seq.length; i += maxStops) trips.push(seq.slice(i, i + maxStops));
  const out = [], summary = [];
  trips.forEach((tr, ti) => {
    let w = walk(tr), leave = start;
    if (tr.length) { const free0 = start + w.legs[0].leg / speed * 60, wait = w.legs[0].arr - free0; if (wait > 0) { leave = start + wait; w = walk(tr, leave); } }
    let cum = 0;
    tr.forEach((s, i) => { cum += w.legs[i].leg; const w0 = want(s), arr = w.legs[i].arr; out.push({ ...s, trip: ti + 1, seq: out.length + 1, leg_km: Math.round(w.legs[i].leg * 10) / 10, cum_km: Math.round(cum * 10) / 10, eta: hhmm(arr), want: w0 != null ? hhmm(w0) : '', late_min: w0 != null && arr > w0 + grace ? Math.round(arr - w0) : 0 }); });
    summary.push({ trip: ti + 1, leave_at: hhmm(leave), stops: tr.length, km: Math.round(w.dist * 10) / 10, back_at: hhmm(w.end), late: w.late, links: mapLinks(depot, tr) });
  });
  return { stops: out, trips: summary, no_location: missing, total_km: Math.round(summary.reduce((a, t) => a + t.km, 0) * 10) / 10, late: summary.reduce((a, t) => a + t.late, 0) };
}
/* Google Maps accepts a start, an end and up to 9 stops in between, so long trips are split into parts that join up. */
function mapLinks(depot, tr) {
  const pt = p => p.lat + ',' + p.lng, links = []; let from = depot;
  for (let i = 0; i < tr.length; i += 9) {
    const part = tr.slice(i, i + 9), last = i + 9 >= tr.length, dest = last ? depot : part[part.length - 1], via = last ? part : part.slice(0, -1);
    links.push('https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=' + pt(from) + '&destination=' + pt(dest) + (via.length ? '&waypoints=' + via.map(pt).join('%7C') : ''));
    from = part[part.length - 1];
  }
  return links;
}
module.exports = { plan, toMin, hhmm };
