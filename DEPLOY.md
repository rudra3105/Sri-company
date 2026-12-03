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

## Vercel

Vercel cannot hold this app's database (no permanent disk; every copy of the site keeps its own data, which is what made orders and invoices "disappear"). Do not run the software on Vercel. If you want to keep your Vercel address, run the software on a real server (below) and use Vercel only to forward to it:

### Keep the Vercel address, run the software on a real server

Run the app on the VPS (steps above) so it works at `https://YOUR-VPS-HOSTNAME`. Then use `deploy/vercel-proxy.json`: copy it into an empty folder as `vercel.json`, put your VPS hostname in it, and run `npx vercel --prod`. Vercel forwards everything to the VPS, where your data is kept safely. Keep `TRUST_PROXY=1` set on the VPS and back up its `data/` folder. A client's live business needs a paid Vercel plan.

## Loading Sri Company's real items, customers and prices

`import-data/` holds three CSV files made from the client's Excel exports (`scripts/convert_client_files.py` makes them again if the exports change):
`items.csv` (SKU master), `customers.csv` (customer master, with `cust_type`) and `price_list.csv` (price per customer type and item). `report.txt` lists what was cleaned or left out.

- **On a server or your own computer:** `node scripts/import-real.js import-data data/wms.db` (takes about a second). Or use Setup, Import data and upload the three files in this order: Items, Customers, Price list by customer type.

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

## Go live (about 15 minutes)
The software needs a server with a permanent disk. Three ready ways:
1. **Render**: New, Blueprint, pick the GitHub repo. `render.yaml` creates the service and a 1 GB disk. Enter `ADMIN_PASSWORD` (12+ characters) when asked. Needs a paid instance (a disk is not offered on the free one).
2. **Railway or Fly.io**: create a service from the repo (it uses the Dockerfile), add a Volume mounted at `/data`, set `WMS_DB=/data/wms.db` and `ADMIN_PASSWORD`.
3. **Your own VPS**: `ADMIN_PASSWORD=... WMS_DB=/var/lib/sri-wms/wms.db npm start` (see steps above for keeping it running and HTTPS).
On the first start it creates the admin and loads the customers, items and prices. It does NOT add test stock: put real stock in with Inbound, Receiving (or Setup, Import data, opening stock). Set `TEST_STOCK=1` on the first start only on a practice copy.
Later restarts keep everything. Back up the disk (Setup, Rules has daily backups).

## Pickers and pick tasks
1. Setup, Users: press "Make picker" next to each person who collects and packs (or tick "Works as a picker" when adding a user).
2. Every order with stock set aside gets a pick task by itself. With automatic assigning on (the default), it goes to the picker with the fewest open tasks, due 60 minutes later.
3. Warehouse, Pick tasks: managers see all tasks, can assign or change the picker, mark a task urgent, or assign all waiting tasks at once. Pickers open "My tasks", press "Start picking", and the pick list opens.
4. The task finishes by itself when the order is packed. Today, Order history and the order page all show who the picker is.
