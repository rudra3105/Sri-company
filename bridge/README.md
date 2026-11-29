# Reader bridge

Most RFID readers cannot call Sri WMS directly. The bridge sits between them: it receives tag reads and sends them on, batching them and holding on to them if the server cannot be reached.

## Set up
1. In Sri WMS, create one reader per physical antenna or gate (Setup > Readers) and copy its key.
2. Copy `config.example.json` to `config.json`, and for each reader fill in its `name`, `key` and ONE way of receiving reads:
   - `http_path`: the reader or its software sends an HTTP POST to `http://<bridge computer>:4000/<path>`.
   - `tcp_listen`: the reader connects to the bridge on this port and sends one tag per line.
   - `tcp_connect`: the bridge connects to the reader's address and port and reads one tag per line.
3. Run `npm run bridge` on a computer that can reach the readers (and Sri WMS). Use `deploy/sri-wms-bridge.service` to keep it running.

## What it understands
Plain lines of hex tag IDs, lines like `EPC:E2801160...,RSSI:-52`, and JSON in many shapes (fields named `epc`, `idHex`, `tagId` and similar, single or in lists), such as the push formats of Impinj and Zebra middleware.

## What it does not do
It does not speak LLRP, the binary protocol of many fixed readers. If your reader only offers LLRP, enable its HTTP push or TCP text mode, or use the vendor's middleware to forward reads. When you know the reader model, tell the developer and a direct adapter can be added and tested with it.
It has been tested here only with simulated readers. Test with the real device before relying on it.

## Test without a reader
```
curl -X POST http://localhost:4000/g1-in -d 'E2801160600002054A3B1C2D'
```
Then look at the Scan simulator or Control > Exceptions: an unknown tag shows up as an exception, which proves the whole path works.
