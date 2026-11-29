/* Label drawing: QR codes and Code 128 barcodes as plain SVG (no inline styles, so it works under the strict security policy). */
(() => {
'use strict';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function qrSvg(text) {
  const q = qrcode(0, 'M'); q.addData(String(text)); q.make();
  const n = q.getModuleCount(), pad = 4; let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + pad} ${r + pad}h1v1h-1z`;
  const w = n + pad * 2;
  return `<svg class="qr" viewBox="0 0 ${w} ${w}" role="img" aria-label="QR code ${esc(text)}" shape-rendering="crispEdges"><rect width="${w}" height="${w}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
function code128Svg(text) {
  const o = {}; JsBarcode(o, String(text), { format: 'CODE128' });
  const bits = o.encodings[0].data, quiet = 12; let d = '', i = 0;
  while (i < bits.length) { if (bits[i] === '1') { let j = i; while (bits[j] === '1') j++; d += `M${i + quiet} 0h${j - i}v40h-${j - i}z`; i = j; } else i++; }
  const w = bits.length + quiet * 2;
  return `<svg class="bc" viewBox="0 0 ${w} 40" preserveAspectRatio="none" role="img" aria-label="Barcode ${esc(text)}" shape-rendering="crispEdges"><rect width="${w}" height="40" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
function label(it, o) {
  const qr = o.kind === 'code128' ? '' : qrSvg(it.code), bars = o.kind === 'qr' ? '' : code128Svg(it.code);
  return `<div class="lab s${o.size} k-${o.kind}"><div class="lab-top">${qr}<div class="lab-txt"><b>${esc(it.title)}</b>${it.l2 ? `<span>${esc(it.l2)}</span>` : ''}${it.l3 ? `<span>${esc(it.l3)}</span>` : ''}<code>${esc(it.code)}</code></div></div>${bars ? `<div class="lab-bars">${bars}</div>` : ''}</div>`;
}
window.Labels = { sheet: (items, o) => `<div class="labsheet ${o.layout} s${o.size}">${items.map(it => label(it, o)).join('')}</div>`, qrSvg, code128Svg };
})();
