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

### DS-005 Sign in with Google
- Implements: FR-03 (revised)
- Decisions: D-004
- Client: Google Identity Services button (`client/src/Login.jsx:GoogleButton`, FedCM) -> POST /api/auth/google {credential}.
- Server: `auth.js:loginWithGoogle` verifies RS256 against Google JWKS (cached by Cache-Control, one refetch on unknown kid, 8 s timeout), aud/iss/exp, email_verified; staff emails also need `hd` = email domain; pins `google_sub` per user; then `_startSession` (shared with email codes).
- GET /api/auth/config -> { google_client_id, email_login } (email_login = SMTP started || dev mode). /auth/google has no per-IP cap (no email sent; shared mobile IPs).

### DS-006 Supplier applications
- Implements: FR-32
- Decisions: D-007
- Unknown non-staff Google account -> `auth._applicationState`: 403 body `{ error, application: { status: NONE|PENDING, apply_token?, previous? } }`; apply_token = JWT {purpose:'apply', email, sub}, 30 min, session secret (sessions refuse any token with `purpose`).
- POST /api/auth/apply {apply_token, form} -> `engine.submitApplication` (collection `applications`, one PENDING per email). GET /api/staff/applications, POST /api/staff/applications/:id/review {action APPROVE|REJECT, note} -> `engine.reviewApplication` (approve creates or links the supplier and stores `application_profile`).
