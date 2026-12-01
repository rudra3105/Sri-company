'use strict';
/* Reads a place from the ways people write it in a sheet: degrees-minutes-seconds, plain latitude/longitude, or a Google Maps link.
   A place that is only a name or an address cannot be read here; geocode() looks it up through a map service when one is set up. */
const num = v => Number(v);
const ok = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 } : null;

function parseLocation(text) {
  const t = String(text == null ? '' : text).trim(); if (!t) return null;
  let m = /(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′’]\s*([\d.]+)\s*["″”']{0,2}\s*([NS])[\s,;]*(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′’]\s*([\d.]+)\s*["″”']{0,2}\s*([EW])/i.exec(t)
    || /(\d{1,3})\D+(\d{1,2})\D+([\d.]+)\D{0,3}([NS])\D+(\d{1,3})\D+(\d{1,2})\D+([\d.]+)\D{0,3}([EW])/i.exec(t);
  if (m) {
    const a = (+m[1] + +m[2] / 60 + +m[3] / 3600) * (/s/i.test(m[4]) ? -1 : 1), b = (+m[5] + +m[6] / 60 + +m[7] / 3600) * (/w/i.test(m[8]) ? -1 : 1);
    return ok(a, b);
  }
  m = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(t) || /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(t) || /[?&](?:q|ll|query|destination)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i.exec(t);
  if (m) return ok(num(m[1]), num(m[2]));
  m = /^\s*(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{1,3}\.\d+)\s*$/.exec(t);
  return m ? ok(num(m[1]), num(m[2])) : null;
}
const isLink = t => /^https?:\/\//i.test(String(t || '').trim());

const R = 6371;
function km(a, b) {
  const rad = d => d * Math.PI / 180, dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* Follows a Google Maps short link (maps.app.goo.gl) to the full address, which holds the coordinates. */
async function resolveLink(url, fetchFn = fetch) {
  let u = String(url).trim();
  for (let i = 0; i < 4; i++) {
    const p = parseLocation(u); if (p) return p;
    if (!/^https:\/\/(maps\.app\.goo\.gl|goo\.gl|www\.google\.[a-z.]+|maps\.google\.[a-z.]+)\//i.test(u)) return null;
    const res = await fetchFn(u, { redirect: 'manual' }), next = res.headers && res.headers.get && res.headers.get('location');
    if (!next) return null; u = new URL(next, u).toString();
  }
  return parseLocation(u);
}

/* Looks up a name or address. provider: 'google' (needs an API key) or 'osm' (free, one request a second). Returns {lat,lng} or null. */
async function geocode(S, text, fetchFn = fetch) {
  const q = String(text || '').trim(); if (!q) return null;
  if (isLink(q)) return resolveLink(q, fetchFn);
  const query = /hyderabad|telangana|secunderabad|\d{6}/i.test(q) ? q : q + ', Hyderabad, Telangana';
  if (S.geo_provider === 'google' && S.geo_key) {
    const res = await fetchFn('https://maps.googleapis.com/maps/api/geocode/json?region=in&address=' + encodeURIComponent(query) + '&key=' + encodeURIComponent(S.geo_key)), j = await res.json();
    const g = j && j.results && j.results[0] && j.results[0].geometry && j.results[0].geometry.location;
    return g ? ok(g.lat, g.lng) : null;
  }
  if (S.geo_provider === 'osm') {
    const res = await fetchFn('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=' + encodeURIComponent(query), { headers: { 'User-Agent': 'SriWMS/1.0 (warehouse routing)' } }), j = await res.json();
    return j && j[0] ? ok(num(j[0].lat), num(j[0].lon)) : null;
  }
  return null;
}
module.exports = { parseLocation, isLink, km, resolveLink, geocode };
