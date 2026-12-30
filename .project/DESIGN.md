# Design
<!-- Cap: 250 lines. Each DS-### traces to FR IDs. Change only via a D-### decision. -->

## Architecture (as built)
- One Node server (Express + Socket.io), single instance; all state changes go through `server/services/engine.js` (queue-serialised, audited; writes group-committed, the reply waits for its write, D-017); read models per role in `server/services/views.js`. Store: MongoDB or JSON file behind `server/store/index.js`.

### DS-001 Product identity = name + unit
- Implements: FR-26, FR-27
- Decisions: D-001
- `groupKey(name, unit)` (indentParse.js) = trimmed, lower-cased, single-spaced name + `|` + unit.
- Catalogue stores SKU codes; `engine.carries(vendor, item)` matches by group, so a code added later joins automatically.
- Indent rows sharing a group become one line with `components[]` (code + qty); first code in file order is the line's `sku_code`.

### DS-002 Award split back to SKU codes
- Implements: FR-28
- Decisions: D-002
- `splitAwards(components, awards)` (allocation.js): smallest required first, ties in file order, awards in award order, on net (after releases) qty. Used by the staff board, the PO file (FR-53, D-025: GET /api/staff/indents/:id/wms-po.csv) and Order details (`po.csv`).

### DS-003 CSV imports (products, suppliers)
- Implements: FR-25, FR-29, FR-51, FR-52
- Decisions: D-024
- `engine.importSkus` / `engine.importVendors` / `engine.bulkUpdateSkus`, written with `store.putMany` (one bulk write). Supplier import validates every row first; any error -> nothing written.
- Routes: POST /api/admin/sku-master/import (admin), POST /api/admin/sku-master/bulk-update (admin), POST /api/staff/vendors/import (staff).
- FR-51: category / benchmark rate only, all-or-nothing like the supplier import; a merged live line takes its first SKU code's category, as at upload.
- FR-52 (D-024): `validatePriceRows` / `priceLookup` / `priceWarnings` in `server/domain/indentParse.js`; list in `meta/prices:<city>` (`engine.setPrices`, `cityPrices`). Routes: GET /api/staff/prices?city=, POST /api/staff/prices/preview (file, city), POST /api/staff/prices {city, rows}. The indent preview and publish pass the city's lookup to `validateIndentRows`.
- Merged preview rows are rebuilt from `components` on publish: an API client cannot change a merged line's quantity.
- FR-49: a new supplier row with no city gets the Sourcing user's city (`engine._ownCity`); a Sourcing user with no city cannot add rows.

### DS-004 Login-code limit per IP
- Implements: FR-30
- `ipLimit` in routes.js: in-memory, per route (lower-case, no trailing slash) + req.ip, OTP_IP_LIMIT per 10 min; applies to request-otp, verify-otp, google, apply; map pruned past 10k keys (T-032). req.ip honours X-Forwarded-For only when TRUST_PROXY > 0.

### DS-005 Sign in with Google
- Implements: FR-03 (revised)
- Decisions: D-004
- Client: Google Identity Services button (`client/src/Login.jsx:GoogleButton`, FedCM) -> POST /api/auth/google {credential}.
- Server: `auth.js:loginWithGoogle` verifies RS256 against Google JWKS (cached by Cache-Control, one refetch on unknown kid, 8 s timeout), aud/iss/exp, email_verified; @pluckk emails also need `hd` = email domain; pins `google_sub` per user; then `_startSession` (shared with email codes).
- GET /api/auth/config -> { google_client_id, email_login } (email_login = SMTP started || dev mode). /auth/google and /auth/apply share the per-IP cap (DS-004).

### DS-006 Supplier applications
- Implements: FR-32
- Decisions: D-007
- Unknown non-staff Google account -> `auth._applicationState`: 403 body `{ error, application: { status: NONE|PENDING, apply_token?, previous? } }`; apply_token = JWT {purpose:'apply', email, sub}, 30 min, session secret (sessions refuse any token with `purpose`).
- POST /api/auth/apply {apply_token, form} -> `engine.submitApplication` (collection `applications`, one PENDING per email). GET /api/staff/applications, POST /api/staff/applications/:id/review {action APPROVE|REJECT, note} -> `engine.reviewApplication` (approve creates or links the supplier and stores `application_profile`).

### DS-007 City scope for staff (one city per Sourcing user)
- Implements: FR-37, FR-40, FR-42, FR-45, FR-49
- Decisions: D-009, D-010, D-013
- `engine.userCities(user)`: ADMIN = every city; SOURCING = only the first city in `users.cities` (older multi-city picks included), none if empty; VENDOR = their one city, all if none. A picked city no longer in Settings yields no city: `needs_cities` true and `setMyCities` allows one re-pick (D-013, FR-40 AC5). `canManageCity`, `canManageVendorCity` (supplier with no city: Admin and any staff; only Admin may clear a city), `_checkVendorCity`.
- Audit entries carry `city_key` (lower-case; `'*'` = every city, e.g. settings; null = Admin only). GET /api/staff/audit filters by the reader's cities plus `'*'` (JSON and Mongo `$in`). LOGIN entries carry the user's city.
- `publicSettings(s, cities)` sends non-Admin staff only their own cities' settings (board and GET /api/admin/settings). PUT /api/staff/cities/:name (`engine.updateCity`) edits times, hub and product rules of one own city; name, list and global settings stay PUT /api/admin/settings (Admin). `cityGap` (D-021): no hub, no indent; a set hub cannot be emptied.
- Staff alerts take a city (`notifier.staff(msg, city)`); new supplier applications go to the applicant's city.

### DS-008 Sourcing team and logins
- Implements: FR-43, FR-46
- Decisions: D-010, D-011, D-019, D-020
- `users` fields: `added_by_admin` (role SOURCING, whatever the domain; the only way besides `SOURCING_EMAILS`, `auth.roleOf`, D-020; set once for @pluckk Sourcing users from before, marker `meta/sourcing_by_admin`), `active` (false = refused at login, by `userFromToken` and on sockets), `session_v` (in the JWT as `v`; a token with an older `v` is refused).
- Routes (Admin): GET/POST /api/admin/staff, PATCH /api/admin/staff/:id {active: boolean, required}, PUT /api/admin/staff/:id/city.
- Sessions: JWT HS256, `SESSION_HOURS` (30 days); GET /api/auth/me returns a renewed token on each app open; Each login has an id (`sid` in the JWT, kept on renewal; tokens from before D-019 use their `iat`). POST /api/auth/logout ends that id (`users.ended_logins`, kept until its tokens expire) and removes the push subscriptions saved with it; `{all: true}` and a switch-off bump `session_v`, ending the user's tokens on every device (D-019). A sign-out also disconnects every socket whose token no longer works (`auth.onSignOut` in realtime.js); the client then reconnects, is refused and shows the login page. Client keeps the session in localStorage (`pluckk_session_v2`).

### DS-009 Supplier removal and supplier-facing figures
- Implements: FR-41, FR-44
- Decisions: D-010
- DELETE /api/staff/vendors/:id (`engine.removeVendor`): 409 while the supplier has a quote on a line still in bidding, a net award, or a pending Round 2 offer in an active indent; else deletes the vendor, their logins and push subscriptions. History keeps names (`vendor_name` on quotes, awards, early drops).
- Before a line's cut-off, nothing sent to suppliers carries cover or remaining figures: `vendorBoard` nulls `remaining_qty`/`covered`; the SOS alert names the item without a quantity.

### DS-010 Round 2 stop and indent cancel
- Implements: FR-47, FR-48, FR-50
- POST /api/staff/round2/stop {indent_id, final?}: closes every ACTIVE item (`_closeR2`, waiting applications NOT_NEEDED, those suppliers alerted) and sets `round2.stopped`; a stopped or per-item closed item is not reopened automatically by a later release (only by staff). `final: true` sets `indent.round2_final` (FR-50).
- POST /api/staff/indents/:id/cancel {reason}: only while no line has `locked_at`; sets indent `status: 'CANCELLED'`, `cancel_reason`, `closed_at`, `closed_by`; quoters alerted. `activeIndents()` and the scheduler skip CLOSED and CANCELLED. Replace = upload with `replace: true` (old indent CLOSED).
