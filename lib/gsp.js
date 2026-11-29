'use strict';
/* E-invoice (IRN) and e-way bill through a GST Suvidha Provider (GSP).
   Test mode answers locally with clearly marked sample numbers, so the whole flow can be tried before any credentials exist.
   Live mode posts the government-format JSON to the GSP addresses saved in Setup. Every call is logged in gsp_log. */
const crypto = require('node:crypto');
const { run, settings, HttpError } = require('./db');

const UQC = { kg: 'KGS', g: 'GMS', pcs: 'PCS', btl: 'BTL', can: 'CAN', pkt: 'PAC', ctn: 'CTN', ltr: 'LTR', box: 'BOX', nos: 'NOS' };
const uqc = u => UQC[String(u || '').toLowerCase()] || 'OTH';
const dmy = d => { const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}/${m}/${y}`; };
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const fyOf = d => { const y = Number(String(d).slice(0, 4)), m = Number(String(d).slice(5, 7)); const a = m >= 4 ? y : y - 1; return String(a) + '-' + String(a + 1).slice(2); };

/* Everything the government system insists on. Returns plain-language problems so a person can fix the data. */
function missing(S, inv, cust, forEway) {
  const p = [];
  if (!S.company_gstin) p.push('Your GSTIN is not set (Setup, Rules, Company and GST)');
  if (!S.company_address) p.push('Your address is not set (Setup, Rules, Company and GST)');
  if (!/^\d{6}$/.test(S.company_pincode || '')) p.push('Your 6-digit pincode is not set (Setup, Rules, Company and GST)');
  if (!forEway || cust.gstin) {
    if (!cust.gstin && !forEway) p.push(`${cust.name} has no GSTIN`);
  }
  if (!cust.address) p.push(`${cust.name} has no address`);
  if (!/^\d{6}$/.test(cust.pincode || '')) p.push(`${cust.name} has no 6-digit pincode`);
  if (!cust.state_code && !cust.gstin) p.push(`${cust.name} has no state code`);
  return p;
}

function einvoicePayload(S, inv, lines, cust) {
  const sc = cust.state_code || (cust.gstin ? cust.gstin.slice(0, 2) : S.company_state_code);
  return {
    Version: '1.1',
    TranDtls: { TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N', IgstOnIntra: 'N' },
    DocDtls: { Typ: inv.kind === 'credit' ? 'CRN' : inv.kind === 'debit' ? 'DBN' : 'INV', No: inv.number, Dt: dmy(inv.date) },
    SellerDtls: { Gstin: S.company_gstin, LglNm: S.company_name, Addr1: S.company_address.slice(0, 100), Loc: 'Hyderabad', Pin: Number(S.company_pincode), Stcd: S.company_state_code },
    BuyerDtls: { Gstin: cust.gstin, LglNm: cust.name, Pos: inv.place_of_supply || sc, Addr1: String(cust.address || '').slice(0, 100), Loc: 'Hyderabad', Pin: Number(cust.pincode), Stcd: sc },
    ItemList: lines.map((l, i) => ({
      SlNo: String(i + 1), PrdDesc: l.description, IsServc: 'N', HsnCd: l.hsn, Qty: l.qty, Unit: uqc(l.unit), UnitPrice: l.rate,
      TotAmt: r2(l.qty * l.rate), Discount: r2(l.qty * l.rate - l.taxable), AssAmt: l.taxable, GstRt: l.gst_rate,
      IgstAmt: l.igst, CgstAmt: l.cgst, SgstAmt: l.sgst, TotItemVal: l.total
    })),
    ValDtls: { AssVal: inv.taxable, CgstVal: inv.cgst, SgstVal: inv.sgst, IgstVal: inv.igst, RndOffAmt: inv.round_off, TotInvVal: inv.total }
  };
}

function ewayPayload(S, inv, lines, cust) {
  const sc = cust.state_code || (cust.gstin ? cust.gstin.slice(0, 2) : S.company_state_code);
  return {
    supplyType: 'O', subSupplyType: 1, docType: inv.kind === 'credit' ? 'CHL' : 'INV', docNo: inv.number, docDate: dmy(inv.date),
    fromGstin: S.company_gstin, fromTrdName: S.company_name, fromAddr1: S.company_address.slice(0, 100), fromPlace: 'Hyderabad', fromPincode: Number(S.company_pincode), fromStateCode: Number(S.company_state_code), actFromStateCode: Number(S.company_state_code),
    toGstin: cust.gstin || 'URP', toTrdName: cust.name, toAddr1: String(cust.address || '').slice(0, 100), toPlace: 'Hyderabad', toPincode: Number(cust.pincode), toStateCode: Number(sc), actToStateCode: Number(sc),
    totalValue: inv.taxable, cgstValue: inv.cgst, sgstValue: inv.sgst, igstValue: inv.igst, cessValue: 0, totInvValue: inv.total,
    transMode: '1', transDistance: String(inv.distance_km || 0), transporterId: inv.transporter_id || '', vehicleNo: (inv.vehicle_no || '').replace(/\s+/g, '').toUpperCase(), vehicleType: 'R',
    itemList: lines.map(l => ({ productName: l.description.slice(0, 100), hsnCode: Number(l.hsn), quantity: l.qty, qtyUnit: uqc(l.unit), taxableAmount: l.taxable, sgstRate: inv.igst ? 0 : l.gst_rate / 2, cgstRate: inv.igst ? 0 : l.gst_rate / 2, igstRate: inv.igst ? l.gst_rate : 0, cessRate: 0 }))
  };
}

const logCall = (ctx, api, ref, ok, req, res) => run(ctx.db, 'INSERT INTO gsp_log(ts,api,ref,ok,request,response) VALUES(?,?,?,?,?,?)', new Date(ctx.now).toISOString(), api, ref, ok ? 1 : 0, JSON.stringify(req).slice(0, 20000), JSON.stringify(res).slice(0, 5000));

async function send(method, url, headers, body) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 25000);
  try {
    const r = await fetch(url, { method, signal: ac.signal, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); let d; try { d = JSON.parse(text); } catch (e) { d = { raw: text.slice(0, 500) }; }
    return { status: r.status, data: d };
  } catch (e) { throw new HttpError(502, e.name === 'AbortError' ? 'The GSP did not answer in time. Try again in a minute.' : 'Could not reach the GSP: ' + e.message); }
  finally { clearTimeout(t); }
}
/* "Other GSP": the government JSON is posted as it is, with the keys in the headers. */
const post = (S, url, body, extra = {}) => send('POST', url, { client_id: S.gsp_client_id, client_secret: S.gsp_client_secret, gstin: S.company_gstin, user_name: S.gsp_user, ...(S.gsp_password ? { password: S.gsp_password } : {}), ...extra }, body);
const isCT = S => S.gsp_provider === 'cleartax';

/* ClearTax: paste the address and the auth token in Setup. Endpoints and fields follow ClearTax's published e-invoicing API. */
function ctReady(S) {
  if (!S.gsp_host || !/^https?:\/\//.test(S.gsp_host)) throw new HttpError(409, 'The ClearTax address is not set (Setup, Billing setup, E-invoice and e-way bill connection)');
  if (!S.gsp_token) throw new HttpError(409, 'The ClearTax auth token is not set (Setup, Billing setup, E-invoice and e-way bill connection)');
  return S.gsp_host.replace(/\/+$/, '');
}
const ct = (S, method, path, body, govt) => send(method, ctReady(S) + path, { 'X-Cleartax-Auth-Token': S.gsp_token, gstin: S.company_gstin, ...(govt ? { 'x-cleartax-product': 'EInvoice' } : {}) }, body);
const ctAuth = r => { if (r.status === 401 || r.status === 403) throw new HttpError(401, `ClearTax did not accept the auth token (${r.status}). Paste a fresh token in Setup, Billing setup.`); };

/* GSP replies differ in wrapping; look for the fields that every provider passes through from the government response. */
const dig = (o, keys) => { if (!o || typeof o !== 'object') return undefined; for (const k of keys) if (o[k] != null && o[k] !== '') return o[k]; for (const v of Object.values(o)) { const x = dig(v, keys); if (x !== undefined) return x; } };
function apiError(d) {
  const list = dig(d, ['ErrorDetails', 'errorDetails', 'ErrorDtls']);
  if (Array.isArray(list) && list.length) return list.map(e => [e.error_code ?? e.ErrorCode, e.error_message ?? e.ErrorMessage].filter(x => x != null).join(': ')).join('; ').slice(0, 300);
  if (list && typeof list === 'object' && !Array.isArray(list) && (list.error_message || list.ErrorMessage)) return `${list.error_code ?? list.ErrorCode ?? ''}: ${list.error_message || list.ErrorMessage}`.slice(0, 300);
  const m = dig(d, ['ErrorMessage', 'errorMessage', 'error_message', 'message', 'error', 'raw']);
  return String(typeof m === 'object' ? JSON.stringify(m) : m || 'The GSP rejected the request').slice(0, 300);
}
const ewbDtls = inv => ({ Distance: Number(inv.distance_km) || 0, TransMode: '1', ...(inv.vehicle_no ? { VehNo: inv.vehicle_no.replace(/\s+/g, '').toUpperCase(), VehType: 'R' } : {}), ...(inv.transporter_id ? { TransId: inv.transporter_id } : {}) });

async function generateIrn(ctx, inv, lines, cust, opts = {}) {
  const S = settings(ctx.db), body = einvoicePayload(S, inv, lines, cust), withEwb = !!opts.ewb && (S.gsp_mode === 'test' || isCT(S));
  if (withEwb) body.EwbDtls = ewbDtls(inv);
  if (S.gsp_mode === 'test') {
    const irn = crypto.createHash('sha256').update(S.company_gstin + fyOf(inv.date) + body.DocDtls.Typ + inv.number).digest('hex');
    const res = { Irn: irn, AckNo: String(Math.floor(1e14 + Math.random() * 9e14)), AckDt: new Date(ctx.now).toISOString().slice(0, 19).replace('T', ' '), SignedQRCode: 'TEST-QR:' + irn.slice(0, 40), test: true };
    if (withEwb) { const days = Math.max(1, Math.ceil((inv.distance_km || 1) / 200)), until = new Date(ctx.now + days * 864e5); until.setHours(23, 59, 0, 0); Object.assign(res, { EwbNo: String(Math.floor(1e11 + Math.random() * 9e11)), EwbDt: res.AckDt, EwbValidTill: until.toISOString().slice(0, 16).replace('T', ' ') }); }
    logCall(ctx, 'einvoice.generate', inv.number, true, body, res); return res;
  }
  if (isCT(S)) {
    const r = await ct(S, 'PUT', '/einv/v2/eInvoice/generate', [{ transaction: body }]); ctAuth(r);
    const first = Array.isArray(r.data) ? r.data[0] : r.data, gr = (first && first.govt_response) || first || {}, irn = dig(gr, ['Irn', 'IRN', 'irn']);
    if (r.status >= 300 || !irn || gr.Success === 'N') { logCall(ctx, 'einvoice.generate', inv.number, false, body, r.data); throw new HttpError(422, apiError(first || r.data)); }
    const res = { Irn: irn, AckNo: String(gr.AckNo ?? ''), AckDt: String(gr.AckDt ?? ''), SignedQRCode: String(gr.SignedQRCode ?? ''), EwbNo: gr.EwbNo ? String(gr.EwbNo) : undefined, EwbDt: gr.EwbDt, EwbValidTill: gr.EwbValidTill };
    logCall(ctx, 'einvoice.generate', inv.number, true, body, res); return res;
  }
  if (!S.gsp_einv_url) throw new HttpError(409, 'The GSP e-invoice address is not set (Setup, Billing setup, E-invoice and e-way bill connection)');
  const r = await post(S, S.gsp_einv_url, body), irn = dig(r.data, ['Irn', 'irn']);
  if (r.status >= 300 || !irn) { logCall(ctx, 'einvoice.generate', inv.number, false, body, r.data); throw new HttpError(422, apiError(r.data)); }
  const res = { Irn: irn, AckNo: String(dig(r.data, ['AckNo', 'ackNo']) ?? ''), AckDt: String(dig(r.data, ['AckDt', 'ackDt']) ?? ''), SignedQRCode: String(dig(r.data, ['SignedQRCode', 'signedQRCode']) ?? '') };
  logCall(ctx, 'einvoice.generate', inv.number, true, body, res); return res;
}
async function cancelIrn(ctx, inv, reason) {
  const S = settings(ctx.db), rem = String(reason || 'Cancelled').slice(0, 100);
  if (S.gsp_mode === 'test') { logCall(ctx, 'einvoice.cancel', inv.number, true, { Irn: inv.irn }, { test: true }); return { ok: true }; }
  if (isCT(S)) {
    const body = [{ irn: inv.irn, CnlRsn: '2', CnlRem: rem }], r = await ct(S, 'PUT', '/einv/v2/eInvoice/cancel', body); ctAuth(r);
    const first = Array.isArray(r.data) ? r.data[0] : r.data;
    if (r.status >= 300 || !first || first.document_status !== 'IRN_CANCELLED') { logCall(ctx, 'einvoice.cancel', inv.number, false, body, r.data); throw new HttpError(422, apiError(first || r.data)); }
    logCall(ctx, 'einvoice.cancel', inv.number, true, body, first); return { ok: true };
  }
  const body = { Irn: inv.irn, CnlRsn: '1', CnlRem: rem, action: 'CANCEL' }, r = await post(S, S.gsp_einv_url, body);
  if (r.status >= 300) { logCall(ctx, 'einvoice.cancel', inv.number, false, body, r.data); throw new HttpError(422, apiError(r.data)); }
  logCall(ctx, 'einvoice.cancel', inv.number, true, body, r.data); return { ok: true };
}
async function generateEwb(ctx, inv, lines, cust) {
  const S = settings(ctx.db);
  if (S.gsp_mode === 'test') {
    const body = ewayPayload(S, inv, lines, cust), days = Math.max(1, Math.ceil((inv.distance_km || 1) / 200)), until = new Date(ctx.now + days * 864e5); until.setHours(23, 59, 0, 0);
    const res = { ewayBillNo: String(Math.floor(1e11 + Math.random() * 9e11)), ewayBillDate: new Date(ctx.now).toISOString().slice(0, 19).replace('T', ' '), validUpto: until.toISOString().slice(0, 16).replace('T', ' '), test: true };
    logCall(ctx, 'ewaybill.generate', inv.number, true, body, res); return res;
  }
  if (isCT(S) && inv.irn) {
    const body = { Irn: inv.irn, Distance: Number(inv.distance_km) || 0, TransMode: '1', ...(inv.vehicle_no ? { VehNo: inv.vehicle_no, VehType: 'R' } : {}), ...(inv.transporter_id ? { TransId: inv.transporter_id } : {}) };
    const r = await ct(S, 'POST', '/einv/v1/govt/api/einvewb/ewaybill', body, true); ctAuth(r);
    const no = dig(r.data, ['EwbNo', 'ewayBillNo', 'ewbNo']);
    if (r.status >= 300 || !no) { logCall(ctx, 'ewaybill.generate', inv.number, false, body, r.data); throw new HttpError(422, apiError(r.data)); }
    const res = { ewayBillNo: String(no), ewayBillDate: String(dig(r.data, ['EwbDt', 'ewayBillDate']) ?? ''), validUpto: String(dig(r.data, ['EwbValidTill', 'validUpto']) ?? '') };
    logCall(ctx, 'ewaybill.generate', inv.number, true, body, res); return res;
  }
  const body = ewayPayload(S, inv, lines, cust);
  if (!S.gsp_ewb_url) throw new HttpError(409, isCT(S) ? 'This invoice has no IRN (customer without GSTIN). For these, enter the "E-way bill address" under Other GSP, or create the e-way bill on the e-way bill portal.' : 'The GSP e-way bill address is not set (Setup, Billing setup, E-invoice and e-way bill connection)');
  const r = await post(S, S.gsp_ewb_url, body), no = dig(r.data, ['ewayBillNo', 'ewbNo', 'EwbNo']);
  if (r.status >= 300 || !no) { logCall(ctx, 'ewaybill.generate', inv.number, false, body, r.data); throw new HttpError(422, apiError(r.data)); }
  const res = { ewayBillNo: String(no), ewayBillDate: String(dig(r.data, ['ewayBillDate', 'ewbDt', 'EwbDt']) ?? ''), validUpto: String(dig(r.data, ['validUpto', 'EwbValidTill', 'ewbValidTill']) ?? '') };
  logCall(ctx, 'ewaybill.generate', inv.number, true, body, res); return res;
}
async function cancelEwb(ctx, inv, reason) {
  const S = settings(ctx.db), rem = String(reason || 'Data entry mistake').slice(0, 100);
  if (S.gsp_mode === 'test') { logCall(ctx, 'ewaybill.cancel', inv.number, true, { ewbNo: inv.ewb_no }, { test: true }); return { ok: true }; }
  if (isCT(S)) {
    const body = { ewbNo: Number(inv.ewb_no), cancelRsnCode: 'DATA_ENTRY_MISTAKE', cancelRmrk: rem }, r = await ct(S, 'POST', '/einv/v2/eInvoice/ewaybill/cancel', body); ctAuth(r);
    if (r.status >= 300 || r.data.ewbStatus !== 'Cancelled') { logCall(ctx, 'ewaybill.cancel', inv.number, false, body, r.data); throw new HttpError(422, apiError(r.data)); }
    logCall(ctx, 'ewaybill.cancel', inv.number, true, body, r.data); return { ok: true };
  }
  const body = { ewbNo: inv.ewb_no, cancelRsnCode: 2, cancelRmrk: rem, action: 'CANCEL' }, r = await post(S, S.gsp_ewb_url, body);
  if (r.status >= 300) { logCall(ctx, 'ewaybill.cancel', inv.number, false, body, r.data); throw new HttpError(422, apiError(r.data)); }
  logCall(ctx, 'ewaybill.cancel', inv.number, true, body, r.data); return { ok: true };
}

/* "Check connection" button: asks ClearTax to validate a sample document without creating anything (dryRun). */
async function check(ctx) {
  const S = settings(ctx.db);
  if (S.gsp_mode === 'test') return { ok: true, message: 'Test mode needs no connection. Sample numbers are used.' };
  if (!isCT(S)) return { ok: !!(S.gsp_einv_url || S.gsp_ewb_url), message: 'Saved. This provider is checked when the first invoice is issued.' };
  const sample = { Version: '1.1', TranDtls: { TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N', IgstOnIntra: 'N' }, DocDtls: { Typ: 'INV', No: 'CHECK/0001', Dt: dmy(new Date(ctx.now).toISOString()) }, SellerDtls: { Gstin: S.company_gstin, LglNm: S.company_name, Addr1: S.company_address || 'Address', Loc: 'Hyderabad', Pin: Number(S.company_pincode) || 500001, Stcd: S.company_state_code }, BuyerDtls: { Gstin: S.company_gstin, LglNm: S.company_name, Pos: S.company_state_code, Addr1: S.company_address || 'Address', Loc: 'Hyderabad', Pin: Number(S.company_pincode) || 500001, Stcd: S.company_state_code }, ItemList: [{ SlNo: '1', PrdDesc: 'Check', IsServc: 'N', HsnCd: '1006', Qty: 1, Unit: 'KGS', UnitPrice: 100, TotAmt: 100, AssAmt: 100, GstRt: 5, CgstAmt: 2.5, SgstAmt: 2.5, TotItemVal: 105 }], ValDtls: { AssVal: 100, CgstVal: 2.5, SgstVal: 2.5, TotInvVal: 105 } };
  const r = await ct(S, 'PUT', '/einv/v2/eInvoice/generate?dryRun=true', [{ transaction: sample }]);
  if (r.status === 401 || r.status === 403) return { ok: false, message: `ClearTax did not accept the auth token (${r.status}). Paste a fresh token.` };
  if (r.status >= 500 || r.status === 404) return { ok: false, message: `ClearTax answered with ${r.status}. Check the address.` };
  return { ok: true, message: 'Connected: ClearTax accepted the token and the address.' };
}

module.exports = { missing, einvoicePayload, ewayPayload, generateIrn, cancelIrn, generateEwb, cancelEwb, check, uqc, fyOf, r2 };
