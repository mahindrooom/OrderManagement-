# Gap analysis: previous prototype vs PRD/BRD, and what v2 changes

Reviewed: `Order_Management_With_Chat.zip` (server.js, db.js, React client, chat history), PRD and BRD of 26 Nov 2026.

## 1. Critical defects in the previous build

| # | Problem in the old code | Requirement broken | Fix in v2 |
| --- | --- | --- | --- |
| 1 | `/api/state` and every socket broadcast (`state:init`, `sku:updated`, `state:updated`) sent the **full indent with every supplier's bids** to every connected client. Any supplier could open dev tools and see competitors' rates, quantities and names. | BR-02, NFR Security | Supplier views are built field-by-field in `services/views.js`. Sockets use one room per supplier. Tests check that no competitor name, id or rate leaks over REST or socket. |
| 2 | **No server-side authorisation.** Upload, lock, reopen, reset, ratings, SKU master, PO export and Round 2 review were all open endpoints. Quote, backout and apply took `vendor_id` from the request body, so anyone could act as any supplier. | BR-01, NFR Security | Every route declares its roles. Identity comes only from a signed token. `vendor_id` in a body is ignored (tested). |
| 3 | The "token" was **unsigned base64 JSON** (`plk_token_…`), and login was email-only with no check. Anyone typing an `@pluckk.in` address got Sourcing rights. | FR-03, BRD risk #1 | Email OTP (6 digits, hashed, 10-minute expiry, 5 attempts, resend throttle) and an HS256 JWT. The role is re-derived from the email on every request. |
| 4 | Any unknown email was **auto-created as a supplier**, with 3 default SKUs. | BR-10 (Sourcing onboards) | Only suppliers onboarded by Sourcing can request a code. Inactive suppliers are blocked. |
| 5 | **Hard-coded VAPID private key** committed in `server.js`. | Security | Keys come from env, or are generated once and stored in the DB. Same for the JWT secret. |
| 6 | **Partial shortfall did nothing.** `bid.quantity -= drop` reduced the *quoted* quantity, not the *awarded* one. For example, quote 100 kg, awarded 50, drop 30 → still awarded 50. | BR-06, FR-14 | Post-cut-off releases are made against the award (`released_qty`), with per-release history. |
| 7 | **A release after 5 AM wiped Round 2 awards.** `vendor:backout` re-ran `recalculateL1Allocations`, which rebuilt `item.allocations` from bids only. It also silently re-awarded the gap to outbid suppliers who had never agreed. | BR-06/07 | Awards are stored, not recomputed after the lock. A release creates a gap → Round 2 (auto-opens, configurable) → Sourcing accepts. |
| 8 | **Missed cut-off.** The timer fired only between 05:00 and 05:02 IST, using an in-memory "done today" flag. If the free host slept through those 2 minutes, the window never closed. | NFR Time | The window stores an absolute `closes_at`. The scheduler closes it whenever `now ≥ closes_at`, including on boot, and records how late it was. Quote submission also checks the clock directly. |
| 9 | **Audit trail cut to 50 entries** (`logs.slice(-50)`). Logs had no actor. | BR-13 | Append-only audit (never trimmed), with actor email/role, indent, SKU and data. Filterable and paginated in the UI. |
| 10 | **Mongo "support" did not persist the indent or logs on restart.** Boot reloaded only SKUs, vendors and users. The JSON file was the real source and is wiped on Render. Writes to Mongo were fire-and-forget loops over every document. | BR-09 | One store interface: per-document upsert to MongoDB (or atomic JSON file), awaited before the API replies. Indents, audit, subscriptions and settings all persist. The restart is covered by the e2e test. |
| 11 | **Push sent to every subscriber**, e.g. "✅ Your quote was approved" went to all suppliers and staff. SOS was not filtered by catalogue. | BR-08 | Pushes are targeted: staff only, or specific supplier ids (catalogue-matched). Dead subscriptions are pruned. |
| 12 | **Sample CSV was broken.** Rows 6–9 had no `category`, so columns shifted and `required_qty` got the rate value. Upload had no validation, so NaN quantities were accepted. | FR-05/06 | Header aliases and per-row validation with line numbers. Duplicate SKUs are merged. Bad rows block the publish. Preview comes before publish. Fixed sample. |
| 13 | **A new upload overwrote the indent.** No history, so Order History used sample data. | FR-19, BR-12 | Indents are archived, never overwritten. Supplier order history and staff indent history come from real data, and POs can be re-exported for any past indent. |
| 14 | ID collisions: `'v-' + last 4 digits of Date.now()`, `'log-' + Date.now()`. The seed data had duplicate user ids. | Data integrity | Random ids. Users are keyed by email. |
| 15 | Rating update used `x || old`, so a 0 was ignored, and there was no 1–5 range check. | FR-13 | Validated 1–5. Admin only. Before/after values are audited. |
| 16 | Round 2 accepted any applicant in any order. Suppliers could apply for SKUs outside their catalogue. | BR-07 | Only the head of the queue can be reviewed (server-enforced). Catalogue check. One pending application per supplier. Server ms timestamp plus a sequence number to break ties. |
| 17 | The "Split view simulator" let a logged-in user switch to any supplier id. | BR-02 | Removed. Test the supplier side by logging in as a supplier in a private window (since FR-46 a login is shared by all tabs). |
| 18 | PO CSV broke on commas and quotes in names. The "avg procured rate" fell back to the target when nothing was bought. | FR-23 | Proper CSV escaping, UTF-8 BOM for Excel, formula-injection guard. Separate per-supplier PO and SKU summary. Blank instead of a fake rate. |
| 19 | The delivery hub and cut-off were hard-coded text in the UI. | FR-24 | Per indent (defaults in Settings). Shown on supplier orders and in the PO. |

## 2. PRD functional requirements: status in v2

| ID | Status | Notes |
| --- | --- | --- |
| FR-01 Role from email | Done | `ADMIN_EMAILS` env allow-list; `STAFF_DOMAINS` → Sourcing; onboarded suppliers → Vendor |
| FR-02 Per-tab session | Replaced by FR-46 | Login remembered on the device (localStorage) |
| FR-03 OTP | **Done (was Gap)** | Needs `SMTP_URL` in production |
| FR-04 SKU Master | Done | Admin add/edit/activate. Adding an unmatched SKU makes tonight's line live |
| FR-05/06 Upload + matching | Done | Preview and validation added |
| FR-07/08 Catalogue + distribution | Done | Enforced on the server, not just hidden in the UI |
| FR-09/10 Window + lock | Done | Absolute close time, catch-up after sleep |
| FR-11 L1 allocation | Done | BRD worked example is a unit test |
| FR-12 Manual lock / reopen | Done | Lock: Sourcing. Reopen: Admin only, with confirmation; clears awards; audited |
| FR-13 Ratings | Done | Weights configurable (open question) — equal by default = BRD rule |
| FR-14/15 Shortfall + alert + SOS | Done | Before and after cut-off; targeted |
| FR-16/17 Round 2 | Done | Strict arrival order |
| FR-18 Vendor menu | Done | Sidebar on desktop, row-wise grid on mobile (no horizontal scroll) |
| FR-19 Real order history | **Done (was Gap)** | Payment / GRN still out of scope (shown honestly) |
| FR-20/21 Live + push + WhatsApp | Done | WhatsApp share link for gaps and per-supplier chat links. Still needs field testing on real phones |
| FR-22 Vendor directory | Done | Plus an objective "commitment kept %" from awards and releases |
| FR-23 PO export | Done | Per-supplier PO + SKU summary |
| FR-24 Delivery details | **Done (was Gap)** | Per indent |

## 3. Decisions taken on the PRD open questions (all changeable in Settings)

- **Quote above target:** always flagged (amber) for staff and in the PO. Optional hard ceiling `% above target` (default off).
- **Rating weights:** configurable; default equal (simple average, as in the BRD).
- **Round 2 auto-open:** on by default for gaps at the cut-off and for post-cut-off releases. **Acceptance stays manual** (no auto-accept).
- **Cut-off time:** configurable (default 05:00 IST). It applies per indent at upload.
- **Release after 5 AM:** allowed with a reason. Recorded on the supplier's record (commitment kept %, release count) but not auto-applied to ratings. Penalty policy is still a business decision.
- **Pre-cut-off visibility:** suppliers see the quantity still uncovered and their own standing (winning / partial / outbid), but never others' prices. This keeps price competition while stopping over-buying.

## 4. Still open / not built (by design or needing a decision)

- GRN / delivered quantity, quality rejection, payments (BRD out of scope). Fill-rate KPIs therefore use *awarded* quantity.
- Ratings derived automatically from GRN and arrival time (later phase).
- Minimum order quantity or max share per supplier per SKU (open question; not implemented).
- Multi-DC / parallel indents (one active indent at a time).
- WhatsApp Business API sending (the build uses share links; no paid API).
- Horizontal scaling (single instance; see README).
