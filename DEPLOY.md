# Putting Sri WMS into real use

These steps were written but could not be run on a real server from where this was built. Follow them in order and test each stage.

## 1. Where to run it
Pick one always-on computer: a small cloud server (Ubuntu), or a PC in the office that is never switched off. Install Node.js 20 or 22 on it.

## 2. First start with your own data (no demo data)
```
npm install
ADMIN_PASSWORD='a-long-password-here' npm run seed
npm start
```
Open the app and sign in as `admin`. The Home page shows a setup checklist. Use **Setup > Import data** to load, in this order: suppliers, customers, items, locations (this also creates the godowns), readers, then opening stock.

## 3. Keep it running
Linux: copy `deploy/sri-wms.service` to `/etc/systemd/system/`, edit the paths, then `sudo systemctl enable --now sri-wms`.
Windows or Mac: run `npx pm2 start server.js --name sri-wms` and `npx pm2 save`, and set it to start at boot.

## 4. HTTPS
If people outside the office will use it, put HTTPS in front. The simplest way is Caddy (`deploy/Caddyfile`): one line, and it gets the certificate by itself. Keep `TRUST_PROXY=1` set when a proxy is in front. Inside a private network only, plain HTTP is acceptable.

## 5. Backups
Turned on by default. A copy of the database is saved every day to `data/backups` and the last 14 are kept (Setup > Rules to change). Also copy that folder to another computer or cloud storage weekly: a backup on the same disk does not survive a disk failure.
To restore: stop the server, then `npm run restore -- data/backups/wms-YYYY-MM-DD.db`.

## 6. Connecting RFID readers
See `bridge/README.md`. In short: create each reader in Setup (or import them) and copy its key, fill in `bridge/config.json`, and run `npm run bridge` on a computer that can reach the readers.

## 7. Before going live
- Run the **RFID pilot test** on real steel and glass containers, full and empty.
- Run one godown for one to two weeks. Keep the old way of working in parallel.
- Create a login for each person with the lowest role that lets them do their job.
- Set the alert webhook (Setup > Rules) so serious exceptions reach a phone.

## Putting it on Vercel

Vercel runs short-lived functions with no permanent disk, so it cannot hold this app's database or photos. Using Next.js would not change that: the problem is the database, not the framework. A permanent Vercel-only version would need the database moved to a hosted one (a rewrite). Two options work today.

### Option A: test the whole system on Vercel (this project is ready for it)

`api/index.js` and `vercel.json` run the software and the customer website as one Vercel function. It loads a sample catalogue on start, so you can try everything straight away.

What to expect: data is kept in temporary storage. Orders, invoices and photos you enter can disappear when Vercel recycles the function (after idle time or a new deploy), and separate function instances do not share data. Use this for demos and testing only. The e-invoice stays in test mode.

1. Put the project folder on GitHub (the `.vercelignore` already skips `data`, `node_modules` and `test`), or run `npx vercel` inside the folder.
2. On vercel.com choose Add New, Project, and import the repo. Leave the build settings as they are.
3. Before deploying, open Settings, Environment Variables, and add `ADMIN_PASSWORD` with 12 or more characters. This is the admin password. The site shows a message asking for it if it is missing.
4. Deploy. Open the Vercel link: the software is at `/` (user `admin`) and the customer website at `/shop`.
5. Optional: add `WEB_AUTO_APPROVE` set to `0` if you want to approve website sign-ups by hand. By default testers can sign up and order straight away.

If the first page shows an error mentioning the database, set the Node.js version to 22.x or newer in Project Settings, General. Vercel's free Hobby plan is for personal, non-commercial use.

### Option B: real use, with your VPS behind a Vercel address

Run the app on the VPS (steps above) so it works at `https://YOUR-VPS-HOSTNAME`. Then use `deploy/vercel-proxy.json`: copy it into an empty folder as `vercel.json`, put your VPS hostname in it, and run `npx vercel --prod`. Vercel forwards everything to the VPS, where your data is kept safely. Keep `TRUST_PROXY=1` set on the VPS and back up its `data/` folder. A client's live business needs a paid Vercel plan.

## Loading Sri Company's real items, customers and prices

`import-data/` holds three CSV files made from the client's Excel exports (`scripts/convert_client_files.py` makes them again if the exports change):
`items.csv` (SKU master), `customers.csv` (customer master, with `cust_type`) and `price_list.csv` (price per customer type and item). `report.txt` lists what was cleaned or left out.

- **On a server or your own computer:** `node scripts/import-real.js import-data data/wms.db` (takes about a second). Or use Setup, Import data and upload the three files in this order: Items, Customers, Price list by customer type.
- **On Vercel (test mode):** if the `import-data` folder is in the repository, the test site loads it at start-up instead of the 39 sample items, and adds test stock (batch TEST-1) for the 150 most-priced items. The files contain customer GSTINs and mobile numbers, so only put them in a **private** repository.

How prices are chosen at billing time: the price list for the customer's type, then the last price charged to that customer, then the item's list price. For this data the list price is the median of the price-list prices for that item, as a starting point. Items with no price anywhere cannot be invoiced and stay off the website until priced (Setup, Prices and tax).

## Order punch from an Excel sheet
Outbound, Customer orders, "New order from Excel sheet". Pick the customer, upload a sheet with the columns SKU (or item name) and Qty. The list is checked and priced for that customer; rows that do not match are shown and left out. Creating the order reserves stock, and the invoice is drafted from it after dispatch (or use "Create invoice now" on the order).

## Many customers in one order sheet
Outbound, Customer orders, "Upload orders from an Excel sheet". Columns: Customer name, Customer no., SKU Code, SKU Name, Qty (Delivery date optional). Every row is checked: the number must belong to the named customer and the SKU code to the named item. Any mismatch blocks the whole sheet (nothing is half created); "Create only the clean customers" is available. The same orders are never entered twice. Customer no. is the number in the customer's phone field.

## Delivery route
Outbound, Delivery route. Starts and ends at the godown set in Setup, Delivery routes (default: the Kattedan pin). Customers with a delivery time are visited in time order; the rest are fitted in with the fewest extra kilometres. Customers need a position: import Setup, Import data, "Customer locations", or paste a Google link on the route screen. Place names only: choose a map service in Setup, Delivery routes (Google key, or free OpenStreetMap) and positions are looked up automatically and marked Approximate until confirmed.

## Simple menu
The software opens on "Today's work": five steps (orders, stock set aside, pack and load, delivery, bill and money), each marked as automatic or something a person does, with the few items that need attention listed on top. The menu is short by default; "All menus" in the top bar shows every screen. Orders are punched in one place (Orders, New order): phone or WhatsApp (type customer and items, repeat last order), Excel sheet (many customers), or the website (arrives by itself). An order can be changed until packing starts.

## How an order moves (all screens are in English)
1. **Order comes in** by website, Excel sheet, or phone (New order). Stock is set aside by itself.
2. **Draft invoice** is made at once, with prices and tax. Problems (a missing price) show on the draft.
3. **Delivery route** is made from the godown by delivery time and nearest stop. Orders that leave first are picked first.
4. **Picker** is chosen by itself (least busy, highest level for urgent orders). The picker's own screen (My picking) shows the racks in walking order and a countdown. The time depends on the containers, racks, the route and the picker's level. On time earns XP and raises the level; late costs a little.
5. **Admin reviews the draft invoice** against what was packed and presses "Approve and create the e-invoice".
6. **Dispatch check**: each container is scanned and checked against the approved invoice. A wrong item or a missing container stops the order.
7. **Gate pass** is automatic when everything matches (or the gate staff press "Pass the gate"). A manager can pass an order that does not match, recorded under their name.
8. **Delivered**: mark it on the order or on the Delivery route screen. Then **record the payment**.
Setup, Automation lets the admin turn each automatic step on or off and set the picker time.

## Why Vercel loses orders, and the permanent fix
Vercel has no permanent disk, and each copy of the site keeps its own database. An order made on one copy can be missing on the next screen. Use Vercel only to look around; it shows a red TEST SITE bar.
For real work, run on a host with a permanent disk (Railway, Render with a Disk, Fly.io, or a VPS). A Dockerfile and `start.js` are included.
Steps on Railway or Render:
1. Create a new service from the GitHub repo (it finds the Dockerfile).
2. Add a Volume or Disk and mount it at `/data`.
3. Set variables: `WMS_DB=/data/wms.db`, `ADMIN_PASSWORD=<12 or more characters>`. Optional: `TEST_STOCK=0` to skip the test stock.
4. Deploy. On the first start it creates the admin and loads the client data. Later restarts keep everything.
On a VPS: `ADMIN_PASSWORD=... WMS_DB=/var/lib/sri-wms/wms.db npm start`.

## Pickers and pick tasks
1. Setup, Users: press "Make picker" next to each person who collects and packs (or tick "Works as a picker" when adding a user).
2. Every order with stock set aside gets a pick task by itself. With automatic assigning on (the default), it goes to the picker with the fewest open tasks, due 60 minutes later.
3. Warehouse, Pick tasks: managers see all tasks, can assign or change the picker, mark a task urgent, or assign all waiting tasks at once. Pickers open "My tasks", press "Start picking", and the pick list opens.
4. The task finishes by itself when the order is packed. Today, Order history and the order page all show who the picker is.
