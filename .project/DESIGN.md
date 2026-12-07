# Design
<!-- Cap: 250 lines. Each DS-### traces to FR IDs. Change only via a D-### decision. -->

## Architecture (as built)
- One Node server (Express + Socket.io), single instance; all state changes go through `server/services/engine.js` (queue-serialised, audited); read models per role in `server/services/views.js`. Store: MongoDB or JSON file behind `server/store/index.js`.

### DS-001 Product identity = name + unit
- Implements: FR-26, FR-27
- Decisions: D-001
- `groupKey(name, unit)` (indentParse.js) = trimmed, lower-cased, single-spaced name + `|` + unit.
- Catalogue stores SKU codes; `engine.carries(vendor, item)` matches by group, so a code added later joins automatically.
- Indent rows sharing a group become one line with `components[]` (code + qty); first code in file order is the line's `sku_code`.

### DS-002 Award split back to SKU codes
- Implements: FR-28
- Decisions: D-002
- `splitAwards(components, awards)` (allocation.js): smallest required first, ties in file order, awards in award order, on net (after releases) qty. Used by the staff board and the PO CSV.

### DS-003 CSV imports (products, suppliers)
- Implements: FR-25, FR-29
- `engine.importSkus` / `engine.importVendors`, written with `store.putMany` (one bulk write). Supplier import validates every row first; any error -> nothing written.
- Routes: POST /api/admin/sku-master/import (admin), POST /api/staff/vendors/import (staff).
- Merged preview rows are rebuilt from `components` on publish: an API client cannot change a merged line's quantity.

### DS-004 Login-code limit per IP
- Implements: FR-30
- `ipLimit` in routes.js: in-memory, per route + req.ip, OTP_IP_LIMIT per 10 min. req.ip honours X-Forwarded-For only when TRUST_PROXY > 0.
