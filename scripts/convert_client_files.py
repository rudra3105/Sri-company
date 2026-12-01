#!/usr/bin/env python3
"""Turns Sri Company's three Excel exports into the CSV files the importer accepts.
   usage: convert_client_files.py SkuMaster.xlsx CustomerMaster.xlsx SalesPriceCatalogue.xlsx OUTDIR
   Writes items.csv, customers.csv, price_list.csv and report.txt (what was cleaned or left out)."""
import sys, re, csv, statistics, collections
import pandas as pd
sku_f, cust_f, price_f, out = sys.argv[1:5]
GSTIN = re.compile(r'^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$')
STATE = {'TELANGANA':'36','ANDHRA PRADESH':'37','KARNATAKA':'29','ODISHA':'21','MAHARASHTRA':'27','TAMIL NADU':'33','KERALA':'32','DELHI':'07','GUJARAT':'24','RAJASTHAN':'08','UTTAR PRADESH':'09','WEST BENGAL':'19'}
rep = []
sk = pd.read_excel(sku_f, dtype=str).fillna('')
cu = pd.read_excel(cust_f, dtype=str).fillna('')
pr = pd.read_excel(price_f, header=5, dtype={'SkuCode': str, 'CustType': str})
pr = pr[pr.SkuCode.notna()]
pr['CatalogueSalePrice'] = pd.to_numeric(pr.CatalogueSalePrice, errors='coerce')
pr['CT'] = pr.CustType.str.strip().str.upper()
price_ok = pr[pr.CatalogueSalePrice > 0]
rep.append(f'Price rows read {len(pr)}, with a price above zero {len(price_ok)}, customer types {price_ok.CT.nunique()}')
# list price per item = median of the customer-type prices (a starting point, edit in Setup, Prices and tax)
med = price_ok.groupby('SkuCode').CatalogueSalePrice.median().round(2)
UN = {'KGS':'kg','PCS':'pcs','BTL':'btl','CAN':'can','PAC':'pkt','CTN':'ctn','BAGS':'bag','TIN':'tin','BOX':'box','LTR':'ltr','SET':'set'}
rows = []; nohsn = []
for r in sk.itertuples():
    g = str(r.TaxDescription).strip(); g = '' if g == '' else str(float(g)).rstrip('0').rstrip('.')
    hsn = re.sub(r'\D', '', r.HSNCode)
    if not (4 <= len(hsn) <= 8): nohsn.append(r.SkuCode); hsn = ''
    cat = r.HGDescription.strip().strip('/-').strip()
    rows.append([r.SkuCode.strip(), r.SkuLongName.strip(), UN.get(r.UnitDescription.strip().upper(), r.UnitDescription.strip().lower()), cat, hsn, g, med.get(r.SkuCode, '')])
pd.DataFrame(rows, columns=['sku','name','unit','category','hsn','gst_rate','sale_price']).to_csv(f'{out}/items.csv', index=False)
rep.append(f'Items {len(rows)}; with a list price {sum(1 for x in rows if x[6] != "")}; without any price {sum(1 for x in rows if x[6] == "")}; HSN missing or not 4 to 8 digits {len(nohsn)} {nohsn[:5]}')
seen = set(); crow = []; badg = []; dup = []
cu = cu.assign(_nz=(cu.ZipCode == '')).sort_values('_nz', kind='stable')
for r in cu.itertuples():
    name = r.FirstName.strip()
    if name.upper() in seen: dup.append(name); continue
    seen.add(name.upper())
    g = r.GSTNo.strip().upper()
    if g and not GSTIN.match(g): badg.append((name, g)); g = ''
    addr = ', '.join(x for x in [r.Address1.strip(), (r.Address2.strip() if r.Address2.strip().upper() not in ('INDIA', '') else '')] if x)
    city = r.City.strip().title() or ('Hyderabad' if r.State.strip().upper() == 'TELANGANA' else '')
    zc = re.sub(r'\D', '', r.ZipCode)[:6]
    zc = zc if len(zc) == 6 else ''
    ph = re.sub(r'\D', '', r.MobileNo)[-10:]
    sc = g[:2] if g else STATE.get(r.State.strip().upper(), '')
    ctype = r.CustomerType.split(',')[0].strip().upper()
    crow.append([name, ph, addr, '', '', '', g, zc, '', '', city, sc, ctype])
pd.DataFrame(crow, columns=['name','phone','address','contact_person','map_location','delivery_time','gstin','pincode','credit_days','credit_limit','city','state_code','cust_type']).to_csv(f'{out}/customers.csv', index=False)
rep.append(f'Customers {len(crow)}; duplicate names left out {dup}; GSTIN not valid so left blank {badg}')
ctc = collections.Counter(x[12] for x in crow if x[12])
rep.append(f'Customers with a customer type {sum(ctc.values())}, without {len(crow)-sum(ctc.values())}')
types_c = set(ctc); types_p = set(price_ok.CT.unique())
rep.append(f'Customer types in price file with no customer {sorted(types_p - types_c)}; types on customers with no prices {sorted(types_c - types_p)}')
price_ok[['CT','SkuCode','CatalogueSalePrice']].rename(columns={'CT':'cust_type','SkuCode':'sku','CatalogueSalePrice':'price'}).to_csv(f'{out}/price_list.csv', index=False)
open(f'{out}/report.txt', 'w').write('\n'.join(rep) + '\n'); print('\n'.join(rep))
