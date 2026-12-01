'use strict';
// Demo data helpers, shared by seed.js and the Vercel test deployment (api/index.js).
const crypto = require('node:crypto');
const { tx, run, one, sha256, ensureManualReaders } = require('./db');
const auth = require('./auth');

function seedAdmin(db, { username = 'admin', password } = {}) {
  if (one(db, 'SELECT 1 x FROM users LIMIT 1')) return null;
  const pw = password || crypto.randomBytes(9).toString('base64url');
  auth.createUser(db, { username, password: pw, role: 'admin' });
  return { username, password: pw, generated: !password };
}

// 4 godowns with locations and readers. Returns the reader keys (shown once).
function seedLayout(db, { items = true } = {}) {
  if (one(db, 'SELECT 1 x FROM godowns LIMIT 1')) return null;
  const keys = [];
  for (let g = 1; g <= 4; g++) {
    const gid = run(db, 'INSERT INTO godowns(name) VALUES(?)', 'Godown ' + g).lastInsertRowid;
    for (const row of ['A', 'B', 'C', 'D']) for (let n = 1; n <= 8; n++) run(db, 'INSERT INTO locations(godown_id,code,capacity) VALUES(?,?,?)', gid, `G${g}-${row}${n}`, 60);
    for (const [code, zone, kind] of [['IN', 'DOCK_IN', 'rfid_gate'], ['OUT', 'DOCK_OUT', 'rfid_gate'], ['PACK', 'PACK', 'rfid_fixed'], ['RET', 'RETURN', 'rfid_fixed'], ['ENC', 'ENCODE', 'rfid_encoder'], ['HH1', 'MOBILE', 'rfid_handheld'], ['HH2', 'MOBILE', 'rfid_handheld']]) {
      const key = crypto.randomBytes(24).toString('hex');
      run(db, 'INSERT INTO readers(code,godown_id,zone,kind,key_hash) VALUES(?,?,?,?,?)', `G${g}-${code}`, gid, zone, kind, sha256(key));
      keys.push(`G${g}-${code}  ${key}`);
    }
  }
  ensureManualReaders(db);
  if (items) {
    // unit_qty is kg per container: sample values, set the real pack sizes under Setup
    const rows = [['ALM', 'Almonds', 365, 'steel', 30, 25], ['CAS', 'Cashew', 300, 'steel', 30, 25], ['TUR', 'Turmeric powder', 540, 'steel', 20, 25], ['CUM', 'Cumin seeds', 450, 'glass', 20, 10], ['CAR', 'Cardamom', 400, 'glass', 15, 5], ['PEP', 'Black pepper', 720, 'glass', 20, 10]];
    for (const [sku, name, sl, ty, ro, uq] of rows) run(db, 'INSERT INTO items(sku,name,shelf_days,container_type,reorder_level,unit,unit_qty) VALUES(?,?,?,?,?,?,?)', sku, name, sl, ty, ro, 'kg', uq);
  }
  for (const s of ['Kerala Spice Traders', 'Nizamabad Turmeric Co.', 'Kurnool Dry Fruits']) run(db, 'INSERT INTO suppliers(name) VALUES(?)', s);
  for (const c of ['Hotel Sai Residency', 'Annapurna Sweets', 'Ravi Kirana Stores']) run(db, 'INSERT INTO customers(name) VALUES(?)', c);
  return keys;
}

// A sample catalogue with rates, GST, brands, categories and stock, so the website and billing can be tried straight away.
const CATALOG = [
  // name, category, brand, unit, rate, gst %, containers in stock
  ['Turmeric powder', 'Spices and masalas', 'Everest', 'kg', 210, 5, 9], ['Red chilli powder, Guntur', 'Spices and masalas', 'Catch', 'kg', 340, 5, 12],
  ['Coriander powder', 'Spices and masalas', 'MDH', 'kg', 190, 5, 7], ['Garam masala', 'Spices and masalas', 'MDH', 'kg', 620, 5, 5],
  ['Cumin seeds', 'Spices and masalas', null, 'kg', 380, 5, 2], ['Black pepper', 'Spices and masalas', null, 'kg', 720, 5, 0],
  ['Cardamom, green', 'Spices and masalas', null, 'kg', 3100, 5, 3], ['Chaat masala', 'Spices and masalas', 'Badshah', 'kg', 480, 5, 6],
  ['Maida', 'Flours and grains', 'Pillsbury', 'kg', 44, 0, 20], ['Wheat flour, atta', 'Flours and grains', 'Aashirvaad', 'kg', 48, 0, 20],
  ['Semolina, rava', 'Flours and grains', null, 'kg', 52, 0, 8], ['Corn flour', 'Flours and grains', null, 'kg', 62, 5, 6],
  ['Besan', 'Flours and grains', null, 'kg', 96, 0, 9], ['Basmati rice', 'Flours and grains', 'Daawat', 'kg', 118, 5, 14],
  ['Sugar, M30', 'Sugar and sweeteners', null, 'kg', 46, 5, 25], ['Icing sugar', 'Sugar and sweeteners', null, 'kg', 68, 5, 10],
  ['Jaggery powder', 'Sugar and sweeteners', null, 'kg', 74, 0, 4], ['Honey', 'Sugar and sweeteners', null, 'kg', 310, 5, 2],
  ['Sunflower oil', 'Oils and fats', 'Fortune', 'ltr', 132, 5, 18], ['Refined palm oil', 'Oils and fats', null, 'ltr', 112, 5, 11],
  ['Ghee', 'Oils and fats', 'Amul', 'kg', 620, 12, 6], ['Butter, unsalted', 'Oils and fats', 'Amul', 'kg', 540, 12, 4], ['Vanaspati', 'Oils and fats', null, 'kg', 108, 12, 3],
  ['Almonds', 'Dry fruits and nuts', null, 'kg', 780, 5, 5], ['Cashew, W320', 'Dry fruits and nuts', null, 'kg', 820, 5, 5], ['Raisins', 'Dry fruits and nuts', null, 'kg', 280, 5, 8],
  ['Pistachio', 'Dry fruits and nuts', null, 'kg', 1380, 12, 0], ['Walnut kernels', 'Dry fruits and nuts', null, 'kg', 920, 5, 3], ['Dates, Arabian', 'Dry fruits and nuts', null, 'kg', 240, 12, 7],
  ['Mozzarella cheese', 'Dairy and cheese', 'Amul', 'kg', 460, 12, 9], ['Fresh cream', 'Dairy and cheese', 'Amul', 'ltr', 280, 12, 3],
  ['Baking powder', 'Bakery essentials', null, 'kg', 160, 18, 7], ['Dry yeast', 'Bakery essentials', null, 'kg', 420, 18, 4], ['Cocoa powder', 'Bakery essentials', null, 'kg', 520, 18, 5], ['Vanilla essence', 'Bakery essentials', null, 'ltr', 880, 18, 2],
  ['Toor dal', 'Pulses', null, 'kg', 142, 0, 15], ['Chana dal', 'Pulses', null, 'kg', 94, 0, 12], ['Moong dal', 'Pulses', null, 'kg', 118, 0, 10], ['Urad dal', 'Pulses', null, 'kg', 128, 0, 0]
];
function seedCatalog(db) {
  if (one(db, "SELECT 1 x FROM items WHERE sku LIKE 'DM%' LIMIT 1")) return 0;
  const godown = one(db, 'SELECT id FROM godowns ORDER BY id LIMIT 1'), locs = godown ? db.prepare('SELECT id FROM locations WHERE godown_id=? ORDER BY id').all(godown.id) : [];
  const now = new Date().toISOString(), expiry = new Date(Date.now() + 300 * 864e5).toISOString().slice(0, 10);
  let i = 0;
  for (const [name, cat, brand, unit, price, gst, stock] of CATALOG) {
    i++;
    const id = run(db, 'INSERT INTO items(sku,name,unit,unit_qty,container_type,category,brand,sale_price,gst_rate,hsn,web_visible,active) VALUES(?,?,?,?,?,?,?,?,?,?,1,1)', 'DM' + String(i).padStart(3, '0'), name, unit, 25, 'steel', 'Food / ' + cat, brand, price, gst, '09109100').lastInsertRowid;
    for (let s = 0; s < stock; s++) {
      const loc = locs.length ? locs[(i + s) % locs.length].id : null;
      run(db, 'INSERT INTO containers(code,item_id,container_type,batch_no,expiry,qty,status,tag_verified,godown_id,location_id,loc_confirmed,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', `DM${i}-${s + 1}`, id, 'steel', 'DEMO-1', expiry, 25, 'in_stock', 1, godown ? godown.id : null, loc, loc ? 1 : 0, now, now);
    }
  }
  return CATALOG.length;
}
/* Test stock for the real catalogue: the most commonly priced items get containers in the first godown so orders can be allocated. Batch is TEST-1. */
function seedTestStock(db, { top = 150, perItem = 30 } = {}) {
  if (one(db, `SELECT 1 x FROM containers WHERE batch_no='TEST-1' LIMIT 1`)) return 0;
  const godown = one(db, 'SELECT id FROM godowns ORDER BY id LIMIT 1'), locs = godown ? db.prepare('SELECT id FROM locations WHERE godown_id=? ORDER BY id').all(godown.id) : [];
  const items = db.prepare(`SELECT i.id,i.unit_qty,i.container_type,COUNT(p.item_id) n FROM items i JOIN price_list p ON p.item_id=i.id GROUP BY i.id ORDER BY n DESC,i.id LIMIT ?`).all(top);
  const now = new Date().toISOString(), expiry = new Date(Date.now() + 300 * 864e5).toISOString().slice(0, 10);
  let made = 0;
  items.forEach((it, i) => {
    for (let s = 0; s < perItem; s++) {
      const loc = locs.length ? locs[(i + s) % locs.length].id : null;
      run(db, 'INSERT INTO containers(code,item_id,container_type,batch_no,expiry,qty,status,tag_verified,godown_id,location_id,loc_confirmed,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', `T${it.id}-${s + 1}`, it.id, it.container_type || 'other', 'TEST-1', expiry, it.unit_qty > 0 ? it.unit_qty : 1, 'in_stock', 1, godown ? godown.id : null, loc, loc ? 1 : 0, now, now);
      made++;
    }
  });
  return made;
}
const setSetting = (db, k, v) => run(db, 'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));
module.exports = { seedAdmin, seedLayout, seedCatalog, seedTestStock, setSetting, tx };
