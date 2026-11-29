# Sri Company WMS + RFID

Warehouse management for 4 godowns, built around RFID. Fixed readers, gates, handhelds and encoders all send scans to the same server, which does the checking and moves stock on its own. People deal only with exceptions.

Works on Node.js 20.11 or newer (tested on 20.20 and 22). On Node 22.13+ it uses the database built into Node. On Node 20 it uses the `better-sqlite3` package, which `npm install` fetches once.

## Branding

Logo is `public/logo.png` (replace the file to change it). Colours and fonts are at the top of `public/style.css`. The footer line is in `public/app.js` and `public/scan.html`.

## Better-margin brand suggestions (no AI service)

At order punch, if the customer is open to other brands, the software suggests another brand of the same product that earns more. If the customer always takes one brand, nothing is shown.

- Set cost price, brand and product group in Setup, Prices and tax (or import them with the "Prices, HSN and GST" import: columns `cost_price`, `brand`, `grp`). Brand and group are also read from the item name using the brand list on that page.
- Whether a customer is open: you can mark it on the customer (Setup, Customer details), or leave it on "Learn from orders". Learning uses plain rules: two or more brands bought before means open; one brand bought 4 or more times means fixed; your answers at the counter ("Offer", "said no", "takes only X") are remembered, and two "no" answers make the customer fixed for that product.
- Operators see only the suggestion. Cost and margin numbers are shown to managers and admins.

## Invoice print format

The printed invoice follows Sri Company's existing format: TAX INVOICE title, Bill from and Bill to, invoice details, items with black headers, tax summary, bank details, charges box, payment mode, e-invoice box with QR, IRN, e-way bill and acknowledgement, the certification line, terms (1 and 2 on page 1, the rest on page 2) and the signature boxes. Print from Chrome and choose "Save as PDF" or a printer; page numbers print in Chrome.

Fill these in Setup, Billing setup: company city, bank details, POS number, terms, and the invoice number prefix (BB gives BB-26-27-162) with the next number. Customer city is in Setup, Customer details.

## Customer website (cash on delivery)

Open `http://localhost:3000/shop` (on your own domain, point it at `/shop`). Customers browse a premium storefront: a brand hero, category tiles, and product tiles styled like printed packs (deep indigo, gold, and a colour per category), then review a bill-slip style order and track orders on their phone. Items without a photo show the pack-style tile; when you add a photo in Setup, Prices and tax, the photo replaces it. Payment is cash on delivery only.

- A new sign-up waits for approval in Setup, Website (or turn on automatic approval). Approval links the person to an existing customer or creates one, so their usual prices apply. Until then they can browse but cannot see prices or order.
- A website order appears in Outbound, Customer orders, marked Website and COD, and then follows the normal flow: allocation, picking, dispatch, invoice, e-invoice and e-way bill. The invoice is due on the delivery day and shows COD. Record the cash as a payment when it is collected.
- Customers order in kilograms or pieces. The software converts to containers for the godown and keeps the exact quantity for the invoice.
- Add item photos in Setup, Prices and tax (column Photo). Items without a photo show a coloured tile.
- Settings in Setup, Website: pause orders, minimum order, delivery window, prices before sign-in, messages. Forgotten passwords are reset by staff in Setup, Website.

## Start it

```
npm install             # once. Needed on Node 20; harmless on newer Node
ADMIN_PASSWORD='choose-a-long-password' npm run seed -- --demo   # first admin + sample 4-godown layout
npm start                                                        # http://localhost:3000  (handheld: /scan)
npm test                                                         # 65 automated tests
npm run bridge                                                   # reader bridge (see bridge/README.md)
```

Without `ADMIN_PASSWORD` a random one is printed once. Reader keys for the demo readers are printed once too. Data is one file, `data/wms.db`: back it up daily.
If `npm install` fails on better-sqlite3, install Node 22 LTS from nodejs.org and skip this step.

## What runs by itself (Control > Automation)

| Job | What it does |
|---|---|
| Tags | Tags are issued the moment a purchase order is created. Returned empty containers are reused first. |
| Deliveries | A delivery closes itself when every ordered container has been read at the gate. If it never completes, it closes as short after a wait (default 120 minutes) and raises an exception. |
| Missed reads | Containers not scanned in time, late transfers and overdue returns raise exceptions, and clear themselves when the scan arrives. |
| Expiry | Stock close to or past its date raises an alert per batch, and clears when the stock leaves. |
| Reorder | Items below their level are ordered by themselves from the item's default supplier, counting what is already on order. Without a supplier it raises a suggestion. |
| Cycle counts | Optional: starts a count of the least recently counted rack every N days. |
| Backups | A copy of the database every day in `data/backups`; the last 14 are kept. |
| Alerts | High-priority exceptions and a daily summary are posted to a webhook (Slack, Teams or similar) if you set one. |

Each job can be switched on or off in Setup > Rules, and the page shows what each one last did.

## Putting it into real use
See `DEPLOY.md` (hosting, HTTPS, backups, restore), `bridge/README.md` (connecting RFID readers) and Setup > Import data (loading your suppliers, customers, items, racks, readers and opening stock from CSV files).

## Billing, e-invoice, e-way bill and Autopilot

**First-time setup, in this order**
1. Setup > Import data: upload the client's Excel files as they are (customers, then items). Columns `NAME, UOM, CATEGORY` and `Name, Number, Contact Person, GOOGLE LOCATION, DEL TIME` are recognised. Repeated items are skipped.
2. Setup > Billing setup: company name, GSTIN, address, pincode, bank details. Turn "E-invoicing applies to us" on only if turnover is above the e-invoice limit.
3. Setup > Prices and tax: price, HSN and GST rate per item (or import them: Import data > "Prices, HSN and GST"). Setup > Customer details: GSTIN, address, pincode, credit limit. Or import: "GSTIN, address and credit".
4. Billing > Invoices > New invoice. Prices fill in from the last price to that customer.

**Invoices**: numbered by financial year (`INV/2627/00001`, credit notes `CN/...`), CGST+SGST inside Telangana and IGST outside, rounded to the rupee. An issued invoice is never edited; mistakes are fixed with a credit note. Payments clear the oldest invoices first. Billing > GST reports gives totals by rate and HSN and a sales register CSV.

**E-invoice and e-way bill**: Setup > Billing setup > connection. *Test mode* (default) returns clearly marked sample numbers so everything can be tried. *Live mode* posts the government JSON (e-invoice schema 1.1 and the e-way bill fields) to the addresses the GSP gives, with the client ID, secret and API user in the request headers. Every call is logged. The live connection has been tested only against a simulated GSP: when the client picks a GSP, check its API document for header names and reply fields and adjust `lib/gsp.js` (about 30 lines).

**Autopilot** (Control > Autopilot, level Automatic / Suggest only / Off). Plain rules and sales statistics, every decision logged with its reason:
- invoices a dispatched order, issues it when every check passes, creates the e-invoice and e-way bill, retries failures
- asks you instead when: a price is missing, the total is above your limit, a price jumped, or customer data is missing
- holds an order that takes a customer over their credit limit, until you approve
- delivery plan from each customer's delivery time, warns when an order will be late
- sets reorder levels from the last 30 days of sales
- writes payment reminders (WhatsApp link) and suggests who to offer near-expiry stock to

## Two ways to work: Manual and Automatic (Setup > Rules > Working mode)

| | Manual (default on a new install) | Automatic (RFID) |
|---|---|---|
| Identifying a container | Printed QR or barcode label | RFID tag |
| Scanning | Barcode scanner, phone camera or keyboard, on the **Work** screens | Fixed readers and handhelds send scans by themselves |
| Closing a delivery | A person presses "Finish checking this delivery" | Closed automatically |
| Dispatch | A person presses "Complete dispatch" after every container is loaded | Dispatched automatically |
| Packing scan | Required | Not required |

Both modes share the same stock, orders, exceptions and reports. Switch at any time with the two buttons in Setup > Rules.

**Manual mode, day to day**
1. Print labels: Inbound > Purchase orders > open an order > Print labels (or Inbound > Print labels, rack labels in Setup > Warehouses, opening stock after Import data). Choose size, QR or barcode, A4 sheet or label roll.
2. Work > Receive, Put away, Pick and pack, Dispatch, Returns. Scan with a USB or Bluetooth scanner (it types the code and presses Enter), the phone camera, or type the code. Each result shows green or red with a short beep or vibration.
3. Camera scanning needs HTTPS or localhost. iPhones and Safari need QR labels (Safari has no barcode detector).

## Your 15-step workflow: where each step lives

| # | Step | In the software |
|---|---|---|
| 1 | Supplier arrival and goods receiving | Inbound > Arrivals (vehicle, driver, invoice, PO) |
| 2 | Purchase order verification | Arrival page: ordered vs tagged vs received, live. Verify raises PO_SHORT and PO_EXTRA exceptions |
| 3 | RFID tagging and identification | Issue tags from the PO (reuses returned empty containers first), encoder station checks each tag, tag replacement with history |
| 4 | Goods receipt note | Created automatically at the first inbound read; printable |
| 5 | Product, batch, quantity, expiry mapping | Every container carries item, batch, expiry and kg |
| 6 | Putaway and location tracking | Suggested location on receipt; confirmed by rack reader or handheld |
| 7 | Real-time inventory visibility | Dashboard, Stock, Containers; refresh every 15 seconds |
| 8 | Stock transfers | Scan out at source gate, scan in at destination gate; missing ones flagged |
| 9 | Customer order management | Orders with delivery date; automatic allocation, oldest expiry first |
| 10 | Picking and packing verification | Packing reader checks each container against the order |
| 11 | Dispatch verification through RFID | Gate checks the load; wrong or expired containers rejected with an alarm flag; order dispatches itself when all match |
| 12 | Stock audits and reconciliation | Whole-godown audits and single-rack cycle counts; adjustments posted with history |
| 13 | Returnable container tracking | Out with customers, days out, overdue alerts, lost, recovery rate, outstanding by customer |
| 14 | Centralised management dashboard | Dashboard |
| 15 | Reporting and analytics | Reports (CSV) and Analytics |

## RFID requirements

- **Tag and strap, steel and glass:** the RFID pilot test page records real read tests per container type, fill state, tag model and position, and gives a pass or fail against your target read rate (default 99.5%, needs 100+ reads). Do this before buying readers for all godowns.
- **Reuse and loss:** the Profit model page calculates tag cost per trip for 10, 50, 100, 200, 500 and 1,000 trips per tag against 0 to 10% loss. It does not treat 100,000 scans as 100,000 reuses.
- **Tag loss, damage, replacement, recovery:** lost containers, replaced tags, recovery rate and tag cost per trip are tracked from live data. A replaced tag's old code raises an alert if it is scanned.
- **Readers:** gate, fixed, handheld and encoder devices. RFID handhelds that type the tag into a field work with the `/scan` page.

## The 10-paise profit model (Profit model page)

Staff and labour savings are excluded. The page separates profit per scan, per unique package sold, and per reusable container trip. It shows the margin needed before RFID, and profit per month, year and five years for 10,000 to 1,000,000 package trips. RFID earns nothing by itself, so there are boxes for the real sources of value: containers no longer lost, fewer wrong dispatches, fewer expiry write-offs, less shrinkage, and a traceability fee. These are empty until Sri Company supplies figures. The handling cost per replacement (default ₹3) is included in the loss figures, so they are a little higher than a pure ₹10 ÷ trips calculation.

## Connecting readers

Create a reader under Setup, choose its zone, and copy its key. Hardware sends:

```
curl -X POST https://your-server/api/scan -H "X-Reader-Key: <key>" -H "Content-Type: application/json" \
  -d '{"codes":["SRI-0010AB","SRI-0010AC"]}'
```

Zones: DOCK_IN, DOCK_OUT, PACK, RETURN, RACK, ENCODE, and MOBILE for handhelds (which also send `mode`: receive, putaway, pack, dispatch or return). The reply includes `alarm: true` when anything was rejected, so a gate can sound a siren or light.
Most RFID readers speak LLRP or a vendor SDK rather than HTTP. Each model needs a small bridge program that forwards its tag reads to this call. That bridge is not included, because it depends on the reader you buy.

## Roles

viewer: look only. operator: scan, record arrivals, pilot tests, replace tags, create orders, audit scans. manager: purchase orders, transfers, resolve exceptions, cancel orders, close audits. admin: setup, users, readers, rules.

## Putting it on a server

Run it as a service behind HTTPS (Caddy or nginx), open only port 443, and back up `data/wms.db` daily (test a restore once). `PORT`, `HOST` and `WMS_DB` are environment variables.

## What is not in here

- It has been tested with simulated scans only, not with real RFID hardware or filled steel and glass. The pilot test page exists for exactly this.
- No reader bridge (see above) and no accounting or Tally link. Reports export to CSV.
- One server and one SQLite file suit 4 godowns; it is not built for many sites.
- Putaway is confirmed by reading a rack location, not by continuous shelf reading.
- It cuts manual work to exceptions. How many exceptions you get depends on the real read rate, which only the pilot can tell you.
- Pricing, contracts, installation and training are in the proposal document, not in this software.

## Going live with e-invoice and e-way bill (paste the keys, no code change)

1. Setup, Billing setup, "E-invoice and e-way bill connection".
2. Provider **ClearTax**: paste the ClearTax address and the Auth token. Provider **Other GSP**: paste the addresses and keys the GSP gave you.
3. Press "Save, then check connection". For ClearTax this sends a dry run that creates nothing.
4. Set Mode to **Live** and save. Issue invoices as usual. The e-way bill is made together with the IRN when a vehicle number is given.

Your GST portal password is never entered here. Secrets are masked and never logged.

Honest status: the ClearTax calls follow ClearTax's published e-invoicing API and are tested against a simulator. They have not yet been run against a real account. If ClearTax rejects a call, the reason shows on the invoice and in the GSP log, and the fix is in `lib/gsp.js`.
