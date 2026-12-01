'use strict';
/* Finds the position of customers who have only a place name or address, using the map service chosen in Setup. Positions found this way are
   marked "approximate" so a person can confirm them; the route never treats them as certain. */
const { all, run, settings, tx } = require('./db');
const G = require('./geo');

async function locateCustomers(ctx, o = {}) {
  const S = settings(ctx.db); if (S.geo_provider !== 'google' && S.geo_provider !== 'osm') return [];
  const fetchFn = o.fetchFn || fetch, limit = o.limit || 15, wait = o.delayMs ?? (S.geo_provider === 'osm' ? 1100 : 0), done = [];
  const todo = all(ctx.db, `SELECT c.id,c.name,c.map_location,c.address,c.city,c.pincode FROM customers c WHERE c.lat IS NULL AND c.geo_src IS NULL AND (IFNULL(c.map_location,'')<>'' OR IFNULL(c.address,'')<>'')
    ORDER BY (SELECT COUNT(*) FROM so s WHERE s.customer_id=c.id AND s.status NOT IN ('dispatched','cancelled')) DESC, c.id LIMIT ?`, limit);
  for (const c of todo) {
    const q = c.map_location || [c.address, c.city, c.pincode].filter(Boolean).join(', ');
    let p = null, failed = false; try { p = await G.geocode(S, q, fetchFn); } catch (e) { failed = true; /* network trouble: try again on a later run */ }
    if (!p && !failed) tx(ctx.db, () => run(ctx.db, `UPDATE customers SET geo_src='notfound' WHERE id=? AND lat IS NULL`, c.id));
    if (p) { tx(ctx.db, () => run(ctx.db, `UPDATE customers SET lat=?,lng=?,geo_src='approx' WHERE id=? AND lat IS NULL`, p.lat, p.lng, c.id)); done.push(c.name); }
    if (wait) await new Promise(r => setTimeout(r, wait));
  }
  return done;
}
module.exports = { locateCustomers };
