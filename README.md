# Pluckk Procurement Engine v2

Nightly mandi procurement for Pluckk: upload the 12:30 AM indent, suppliers quote rate + quantity on
the SKUs in their own catalogue, the system awards by lowest rate at the 5:00 AM IST cut-off
(rating tie-break), and any shortfall, at any hour, is alerted and re-sourced through Round 2
(Fastest Finger First). Built against the PRD and BRD dated 26 Nov 2026.

See **[GAP_ANALYSIS.md](GAP_ANALYSIS.md)** for what was wrong in the previous prototype and what changed.

## Run locally

```powershell
npm run build      # installs server + client deps and builds the client
npm start          # http://localhost:4000
npm test           # allocation rules + full night-cycle end-to-end test
```

Local mode needs no setup: data goes to `data/db.json`, and four demo suppliers are created. To sign in
locally, set `OTP_DEV_ECHO=true` (login codes shown on screen) or list emails in `DEMO_LOGINS`:

| Role | Login email |
| --- | --- |
| Admin | om.mahindroo@pluckk.co.in |
| Sourcing | an email the Admin added under Sourcing team |
| Supplier | ramesh.traders@example.com, suresh.agro@example.com, patil.apmc@example.com, kisan.fruits@example.com |

A login is remembered on the device and shared by its tabs (FR-46); to be Admin and a supplier at once, use a private window or a second browser.
A sample indent is in `samples/sample-indent.csv` (it includes one SKU that is not in the master,
to show the "Pending master approval" flow).

For UI work with hot reload: `npm run dev:server` in one terminal and `npm run dev:client` in another (http://localhost:3000).

## Deploy (Render or any Node host)

- Build command: `npm run build` · Start command: `npm start`
- Set the environment variables from `.env.example`. **`MONGODB_URI` and `SMTP_URL` are required in production**;
  set `NODE_ENV=production`, `OTP_DEV_ECHO=false`, `DEMO_MODE=false`.
- Use an always-on plan. The free tier sleeps; the scheduler still closes the window as soon as the server
  wakes (and records how late), but suppliers cannot quote while it is asleep.
- Run one instance only. All writes go through one in-process queue; more than one instance would need a
  shared Socket.io adapter and database-level locking (PRD NFR "Concurrency").

## How it works

| Step | What happens |
| --- | --- |
| Upload | Sourcing uploads the inventory export (`sku_code, sku_name, buy_uom, total_quantity_buy_uom`; `qty_inv_uom` ignored) or a `sku_code, required_qty[, target_rate]` CSV/JSON. Rows with quantity 0 are skipped. The city is picked (or detected from the file name, e.g. `…_mumbai.csv`); the preview shows each line's cut-off and how many suppliers carry it. New SKU codes are added to the SKU Master on publish. Target rate is optional. Previous indent is archived. |
| Cut-off times | Settings → Cities: each city has a default bidding cut-off, arrival time and hub, plus product rules (exact SKU, SKU-code prefix, or category) that override them. Each line is awarded at its own cut-off. Suppliers can be limited to certain cities. |
| Bidding | Suppliers quote and revise until the cut-off. They see target rate, requirement, quantity still uncovered, and their own standing (winning / partial / outbid) — never another supplier's rate, quantity or name. |
| Pre-cut-off shortfall | Withdrawing or cutting a quote that was winning raises a critical alert to Sourcing and re-offers the quantity to other catalogue suppliers. |
| 5:00 AM | Scheduler locks the window and awards: lowest rate → higher composite rating → earlier rate. Fill-rate snapshot taken. Each supplier gets their own award push. Gaps auto-open Round 2 (setting). |
| Post-cut-off release | Supplier reports full/partial shortfall with a reason → critical alert, Round 2 opens for that SKU, other catalogue suppliers alerted. |
| Round 2 | Applications timestamped by the server (ms). Sourcing must accept/reject the first in line; rejection passes to the next. Covered → remaining applications marked not needed. |
| PO | One line per supplier per SKU (qty, rate, amount, source, hub, arrival cut-off) + an SKU summary CSV. |

## Code map

```
server/
  config.js              env-driven config (no secrets in code)
  app.js / index.js      composition + boot; scheduler
  store/index.js         JSON file or MongoDB, write-through, append-only audit
  domain/allocation.js   L1 award rule (pure, unit-tested)
  domain/indentParse.js  CSV/JSON parsing and validation
  domain/time.js         IST helpers
  services/engine.js     every state change (queue-serialised, audited)
  services/views.js      role-shaped read models (supplier isolation lives here) + KPIs
  services/auth.js       email OTP + signed JWT
  services/notifier.js   targeted socket alerts + Web Push
  http/routes.js         REST API with per-route role checks, CSV exports
  realtime.js            authenticated Socket.io, per-supplier rooms
client/src/
  vendor/VendorApp.jsx   supplier portal (mobile-first)
  staff/*                Sourcing/Admin console
test/                    node:test unit + end-to-end
```
