/* Camera scanning for phones and tablets. Uses the browser's built-in detector when it has one, otherwise reads QR codes with jsQR. */
(() => {
'use strict';
const loadScript = src => new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load the scanner')); document.head.append(s); });
const supported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
async function start(video, onCode) {
  if (!supported()) throw new Error('This browser cannot use the camera. On a phone, open the address with https:// or use a scanner instead.');
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
  video.srcObject = stream; video.setAttribute('playsinline', ''); video.muted = true; await video.play();
  let det = null;
  if ('BarcodeDetector' in window) { try { det = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'data_matrix'] }); } catch (e) { det = null; } }
  if (!det) await loadScript('/vendor/jsQR.js');
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  let stopped = false, last = '', lastAt = 0;
  const emit = v => { v = String(v || '').trim(); if (!v) return; const now = Date.now(); if (v === last && now - lastAt < 2000) return; last = v; lastAt = now; onCode(v); };
  const tick = async () => {
    if (stopped) return;
    try {
      if (video.readyState >= 2) {
        if (det) { for (const b of await det.detect(video)) emit(b.rawValue); }
        else { const k = Math.min(1, 640 / (video.videoWidth || 640)); canvas.width = Math.round((video.videoWidth || 640) * k); canvas.height = Math.round((video.videoHeight || 480) * k); ctx.drawImage(video, 0, 0, canvas.width, canvas.height); const r = window.jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height); if (r) emit(r.data); }
      }
    } catch (e) { /* skip a bad frame */ }
    setTimeout(tick, 160);
  };
  tick();
  return { stop() { stopped = true; stream.getTracks().forEach(t => t.stop()); video.srcObject = null; } };
}
window.CamScan = { start, supported };
})();
