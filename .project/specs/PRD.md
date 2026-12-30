# Order Management — Product Requirements Document (PRD)
Nov 26, 2026 · @Jatin Rana
## Overview
The Pluckk Mandi Procurement Engine turns the nightly 12:30 AM indent into a live, catalogue-filtered bidding pool that awards stock at 5:00 AM by lowest price, then re-opens any shortfall to a Fastest-Finger-First round. It replaces WhatsApp back-and-forth with suppliers and protects the morning fill rate when a vendor backs out while the sourcing team is asleep.
Problem. Suppliers confirm quantities at night (e.g. 100 kg potato) but message at 5:00 AM that they will supply less or nothing. Nobody sees the message in time, the gap is never re-sourced, and fill rate drops across many SKUs at once.
Goals
- Collect quotes (rate + quantity) from every relevant supplier for every indent SKU between 12:30 AM and 5:00 AM.
- Award quantity automatically at 5:00 AM IST at the lowest total cost, with a rating-based tie-breaker.
- Surface every release or shortfall instantly, at any hour, and re-open that quantity to other suppliers.
- Give sourcing a single place to close remaining gaps after 5:00 AM and export the morning PO.
- Keep each vendor's view 1-to-1: they never see competitor rates or quantities.
Non-goals (this version)
- Payments, invoicing and settlement (the Order History screen currently shows sample data only).
- GRN / receiving at the DC and quality rejection at the gate.
- Automatic computation of vendor ratings from actual delivery data (ratings are entered manually).
- Multi-DC indents in parallel within one city (one active indent per city since FR-37).
## Users and roles
Role is assigned from the login email; there are three tiers.
| Role | Who | Assigned by | Can do |
| Admin | Fixed allow-list (today: om.mahindroo@pluckk.co.in, admin@pluckk.co.in) | Hard-coded list | Everything Sourcing can, plus edit the SKU Master, edit vendor 4-pillar ratings, run the simulator and reset state |
| Sourcing | Only people an Admin added (FR-43; D-020) | Sourcing team tab | Upload indent, watch live quotes, trigger/close the bidding window, run Round 2 (FFF), accept/reject applications, onboard vendors, edit vendor catalogues, broadcast SOS, export PO |
| Vendor | Any other onboarded email | Linked to a vendor record by email | See only SKUs in own catalogue, submit/adjust quotes before 5:00 AM, apply in Round 2, see awarded orders, report shortfall/release, edit own catalogue |
Key user flow (nightly cycle) — drawn below.
nightly procurement cycle · 12:30 AM to morning PO
A shortfall (amber) can be reported at any hour: before 5:00 AM it re-opens to the live pool; after 5:00 AM it shows up as a gap for Round 2.
## Functional requirements
IDs are for traceability to the BRD. Status reflects the current build in the repo.
| ID | Module | Requirement | Status |
| FR-01 | Auth | Email login; role derived from email (Admin allow-list, Sourcing when an Admin added them (D-020), else Vendor) | Built |
| FR-02 | Auth | Session is per browser tab (sessionStorage); a new tab opens the login page | Replaced by FR-46 (login remembered on the device) |
| FR-03 | Auth | Verify identity with OTP or password before granting a role | Gap |
| FR-04 | SKU Master | Admin maintains SKU code, name, category, unit, benchmark rate, mandi spec, active flag | Built |
| FR-05 | Indent upload | Sourcing uploads CSV/JSON with sku_code, item_name, category, unit, required_qty, target_rate | Built |
| FR-06 | Indent upload | Each line is matched to SKU Master; unmatched SKUs are flagged "Pending Master Catalogue Approval"; rows whose SKU is switched off in the master (e.g. non-F&V, D-015) are left out and counted in the preview | Built |
| FR-07 | Vendor catalogue | Vendor, Sourcing and Admin can set which SKUs a vendor supplies (top-right "My Supply Catalogue") | Built |
| FR-08 | Distribution | A vendor sees only indent lines whose SKU is in their catalogue | Built |
| FR-09 | Bidding window | Window opens on upload and closes at 5:00 AM IST; vendors submit and adjust rate + quantity any number of times before close | Built |
| FR-10 | Bidding window | After close, any quote submit or edit is rejected with a "window closed" message | Built |
| FR-11 | L1 allocation | At close, per SKU: sort active quotes by rate ascending; tie → higher composite rating; tie → earlier timestamp; award greedily until required qty is met | Built |
| FR-12 | L1 allocation | Admin and own-city Sourcing can run the 5:00 AM allocation manually and re-open the window (owner 2026-12-23) | Built |
| FR-13 | Ratings | Admin edits four pillars (Quality, Price, Fill rate, Delivery time); composite = simple average | Built |
| FR-14 | Shortfall | A vendor can report a full or partial shortfall at any time with a reason; the quantity returns to the open pool and L1 re-runs | Built |
| FR-15 | Shortfall | Every release is recorded and raises a critical alert on the Sourcing console and an SOS to other catalogue-matched vendors; repeat drops by the same supplier on the same line alert at most once a minute unless more is uncovered than the last alert said, and never more than 3 a minute (D-014) | Built |
| FR-16 | Round 2 (FFF) | After 5:00 AM, Sourcing sees each SKU's target, allocated and shortfall qty, and can re-initiate one or all shortfalls | Built |
| FR-17 | Round 2 (FFF) | Vendor applications are queued by arrival time (ms precision); Sourcing accepts or rejects each; accepted qty is deducted from the shortfall | Built |
| FR-18 | Vendor portal | Left menu: Live Bidding, My Orders (allocated), Order History, My Catalogue, Sign out; row-wise menu on mobile | Built |
| FR-19 | Vendor portal | Order History shows real past indents, delivered qty and payment status | Gap (sample data) |
| FR-20 | Notifications | Live in-app updates via WebSockets; top banner, chime and vibration on requirement change | Built |
| FR-21 | Notifications | Web Push (VAPID) to the lock screen when the app is closed; WhatsApp broadcast link from console | Built; owner-tested on one Android and one iPhone 2026-12-28 (T-033) |
| FR-22 | Vendor directory | Admin/Sourcing list of all vendors with contact, catalogue, ratings; search; onboard new vendor | Built |
| FR-23 | PO export | Download CSV per SKU: target rate, avg procured rate, required, fulfilled, awarded suppliers, status | Built |
| FR-24 | Delivery details | Delivery hub and arrival cut-off per vendor/order (today hard-coded to Turbhe APMC Gate 2, 08:30 AM) | Gap |
## Data, integrations and non-functional requirements
Data model (MongoDB Atlas when MONGODB_URI is set; local db.json fallback otherwise)
| Entity | Key fields |
| SkuMaster | sku_code (unique), item_name, category, unit, benchmark_rate, mandi_spec, active |
| Vendor | id, name, email, phone, supplied_skus[], ratings {quality, price, fill_rate, delivery_time} |
| User | id, email (unique), name, role, isAdmin, isSourcing, vendorId, created_at |
| Indent | id, title, generated_at, status, unmatched_count, items[] (each with required_qty, target_rate, bids[], allocations[], allocated_qty, remaining_qty, status), bidding_window, fff round |
| Subscription | endpoint, keys {p256dh, auth}, vendor_id, user_email |
| Audit log | type, title, message, severity, sku_code, timestamp |
Interfaces
- REST: /api/auth/login, /api/vendors (+ /:id/catalog, /:id/ratings), /api/sku-master, /api/upload-indent, /api/state, /api/bidding-window/lock and /reopen, /api/fff/reinitiate, /apply, /review, /api/export-po, /api/notifications/subscribe.
- Socket.io events: vendor:submit_bid, vendor:backout, admin:broadcast_sos, fff:apply, fff:review; server pushes state:updated, sku:updated, window:status_changed, fff:application_received, notification:sos.
- Stack: Node.js + Express 5 + Socket.io; React 19 + Vite + Tailwind v4; PWA (manifest + service worker); hosted on Render.
Non-functional requirements
| Area | Requirement |
| Scale | 50 suppliers per city expected (owner, 2026-12-22); load-tested at 2x, 100 per city (T-031) |
| Latency | In under 2 s: a quote reaches its city's staff screens and the quoting supplier's own screen (other suppliers see no rival quote before cut-off, FR-41); an award or release reaches every open screen that shows that line (D-017) |
| Time | All windows and timestamps run on IST; 5:00 AM close fires within 2 minutes of 05:00 IST |
| Persistence | No state is lost on refresh, redeploy or instance sleep — MongoDB Atlas is mandatory in production (Render's disk is ephemeral) |
| Availability | Service must be awake 12:00–06:00 AM IST; Render free tier sleeps after 15 min and cold-starts in 30–50 s, so a paid or always-on plan is needed |
| Concurrency | One server instance today; scaling to more than one needs a shared Socket.io adapter and DB-level locking on allocations |
| Security | Vendors cannot read other vendors' quotes via UI or API; role checks enforced server-side, not just in the UI |
| Mobile | Inputs readable in OS dark mode; works in WhatsApp in-app browser and as an installed PWA on Android and iOS |
| Audit | Every quote, edit, award, release and FFF decision is logged with user and timestamp |
## Success metrics, rollout and open questions
Success metrics (no WhatsApp baseline: D-022)
| Metric | Definition | Target |
| Indent fill rate at 5:00 AM | Allocated qty ÷ required qty, all SKUs | Open question: no target set (D-022) |
| Final fill rate | Fulfilled qty after Round 2 ÷ required qty | Open question: no target set (D-022) |
| Shortfall recovery rate | Released qty re-awarded ÷ released qty | Open question |
| Time to re-source | Release timestamp → replacement accepted | Open question |
| Procured rate vs target | Avg procured rate ÷ target rate, weighted by qty | Open question |
| Vendor participation | Vendors quoting ÷ vendors with a matching catalogue | Open question |
Rollout
- Superseded 2026-12-18 by D-012: no pilot; full launch per `.project/ROADMAP.md`. Steps below kept for history.
- Pre-pilot hardening: OTP login, MongoDB Atlas, always-on hosting, server-side role checks.
- Pilot: one city/DC, a small set of high-volume SKUs and the vendors who already supply them; run in parallel with WhatsApp.
- Review after two weeks of pilot against the metrics above.
- Expand SKUs and vendors; retire the WhatsApp indent flow for the pilot DC.
- Multi-DC support and automated ratings.
Open questions
- ☐ Should a quote above target rate be capped, flagged, or need Sourcing approval? Today any rate can win if it is L1.
- ☐ Should composite rating weights differ (e.g. quality weighted higher) instead of a simple average?
- ☐ How are ratings computed from real data (GRN quality, delivered vs awarded, gate arrival time)?
- ☐ Is there a minimum order quantity per vendor, or a cap on share per SKU to avoid single-vendor dependence?
- ☐ Can a vendor release an award after 5:00 AM without penalty, and does it hit their fill-rate rating?
- ☐ Should Round 2 auto-accept the fastest valid application under a rate ceiling, or always need manual accept?
- ☐ Is the 12:30 AM – 5:00 AM window fixed, or configurable per city/DC?
- ☐ Source of the indent: manual upload only, or pulled directly from the system that generates it?
- ☐ Which delivery hub and arrival cut-off applies per DC?
## Additions decided 2026-12-05 / 2026-12-07 (plan items B1-B3)
IDs continue the PRD's FR-01..FR-24 numbering.

### FR-25 Product list import (Traces: BR-02, FR-04)
- Admin uploads the full inventory export; every row (quantity 0 included) is added to / refreshed in the SKU Master.
- AC1: Given the Mumbai export (1,687 rows), when imported, then all 1,687 SKU codes exist in the SKU Master.
- AC2: Re-importing updates name/unit of existing codes and creates no duplicates.

### FR-26 Catalogue by name + unit (Traces: BR-02, FR-07)
- A supplier sees one option per product name + unit; ticking it links every SKU code with that same name and unit.
- AC1: Two codes "American Sweet Corn" / ea appear as one option; ticking it gives the supplier both codes.
- AC2: Same name in different units ("Papaya Raw" ea and gm) appear as two separate options.
- AC3: A code added later with an existing name + unit is visible to suppliers who carry that name + unit.
- AC4 (T-043, owner request 2026-12-28): The catalogue screen has two sections: "My catalogue" lists only the saved products (untick to remove), "Add products" lists only the products not in it (tick to add). It opens on "Add products" when the catalogue is empty. Staff see the same two sections under Suppliers > Catalogue (the first is called "In catalogue").
- AC5 (T-043): Ticks not saved yet stay when switching section and when a live update arrives; the screen says how many products will be added and removed, and one Save applies both. (If the saved catalogue itself changes meanwhile, the screen starts again from the new one.)
- AC6 (T-043): A save changes only what was ticked or unticked on that screen: products someone else (supplier or staff) added or removed since the screen loaded stay as they are.
- Note: "Add products" is search-first: 60 products are listed until the supplier searches (plan B3).

### FR-27 Merged indent lines (Traces: BR-02, FR-08)
- Indent lines with the same name + unit are shown to suppliers as one line whose quantity is the sum.
- AC1: AM 6 ea + HZ 8 ea "American Sweet Corn" -> one line, 14 ea.
- AC2: Same name, different unit -> separate lines. Zero-quantity rows are skipped before merging.

### FR-28 Award split smallest-first (Traces: BR-04, FR-23)
- Quantity awarded on a merged line is split back to SKU codes, filling the smallest requirement first (ties: file order), across awards in award order. Releases recompute the split on the remaining quantity.
- AC1: AM 6 + HZ 8, award 10 -> PO lines AM 6, HZ 4.
- AC2: Award 4 -> AM 4, HZ 0 (no PO line for HZ).

### FR-29 Bulk supplier import (Traces: BR-10, FR-22)
- Sourcing uploads a CSV (name, email, phone, cities, sku_codes) to onboard or update suppliers and their catalogues in one go.
- AC1: New emails create suppliers; existing emails update phone, cities and catalogue.
- AC2: A file with any invalid row (bad email, unknown SKU code, unknown city, staff email, duplicate email) changes nothing and lists every bad row.
- Note: an empty cities, sku_codes or vendor_code cell leaves the supplier's existing value unchanged (the CSV cannot clear them).

### FR-30 Login-code rate limit (Traces: BR-01, FR-03)
- Login-code requests and verifications are limited per client IP address, in addition to the per-email throttle.
- AC1: The 11th request from one IP within 10 minutes is refused with HTTP 429.
- Deploy: TRUST_PROXY must equal the number of proxies in front of the app (Render = 3, measured 2026-12-07 and re-checked 2026-12-21 in T-004 QA; direct = 0), else the IP is wrong or spoofable.

### FR-03 (revised 2026-12-07, D-004) Sign in with Google
- The user signs in with Google; the app trusts only a Google ID token it has verified itself, then derives the role from the verified email exactly as before (FR-01).
- AC1: A valid Google ID token for an onboarded supplier's email creates a session with role VENDOR; for an email an Admin added as Sourcing (FR-43), SOURCING; for an admin-list email, ADMIN.
- AC2: A token with a bad signature, wrong `aud`, wrong `iss`, past `exp`, or `email_verified` not true is refused (401) and no session is created.
- AC3: A verified Google account whose email is neither staff nor an onboarded active supplier is refused (403); since D-007 the refusal offers the supplier application (FR-32 AC1), except for @pluckk emails (FR-43 AC4).
- AC4: The login screen shows the email-code form only when the server can send codes (SMTP_URL set, or dev mode).
- AC5: Once an account has signed in with Google, a later token for the same email but a different Google `sub` is refused (403).
- AC6: An @pluckk.in / @pluckk.co.in email is accepted only from that domain's Google Workspace (`hd` claim equals the email's domain); otherwise 403.
- AC7 (owner 2026-12-26): The button keeps Chrome's account list. That list leaves out accounts that are signed out in the browser, so a note under the button says how to sign in to one that is missing.

### FR-31 Demo logins (Traces: BR-01; D-006)
- While DEMO_LOGINS is set, the login page offers one button per email; one tap signs in, no passcode (D-006 amended). The role comes from the email as usual (FR-01).
- AC1: A listed email -> session with that email's role (admin / sourcing / supplier).
- AC2: An email not in DEMO_LOGINS -> refused, no session.
- AC3: With DEMO_LOGINS empty, /auth/config lists no demo accounts and /auth/demo is refused.

### FR-32 Supplier application and approval (Traces: BR-10, FR-22; D-007)
- A Google-verified email that is not staff and not an approved supplier can apply to become a supplier; Sourcing/Admin approve or reject.
- AC1: Google sign-in by such an email creates no session; the response carries a short-lived apply pass and the login screen opens the application form.
- AC2: Submitting the form with a valid pass creates one PENDING application for that verified email and alerts staff; a second application while one is pending is refused; a forged or expired pass is refused.
- AC3: While PENDING, sign-in shows "being reviewed" and creates no session; after REJECTED it shows the reason and allows a new application.
- AC4: Sourcing/Admin list pending applications and approve (creates an active supplier with the form data) or reject (reason required); suppliers cannot; every decision is audited.
- AC5: After approval, the same Google sign-in creates a VENDOR session.

### FR-33 Direct WhatsApp to the suppliers of each gap (Traces: BR-05; owner request 2026-12-08)
- Gaps & Round 2 lists every supplier whose catalogue carries at least one gap; each has a WhatsApp button that opens their chat with only their gap products (qty, target) and the app link. Replaces the single "share all gaps" message.
- AC1: Each line on the staff board names the suppliers (city + catalogue) who carry it.
- AC2: The supplier list carries each supplier's phone; a 10-digit number is sent with +91. Suppliers without a phone show "No phone saved".
- AC3: Gaps that no supplier carries are listed separately.

### FR-34 Company vendor onboarding form (Traces: BR-01, BR-10; D-008)
- An unknown supplier's application screen first sends them to the company's Zoho vendor onboarding form (their Google email pre-filled), then asks them to confirm it was submitted.
- AC1: /auth/config gives the form link (VENDOR_FORM_URL); the application screen opens it with ?Email=<verified email>.
- AC2: With a form link set, an application without "I have submitted the vendor onboarding form" is refused.
- AC3: After submitting, sign-in shows "Your application is under approval" (Pluckk finance), with the form link again.
- Later (D-008): approved vendors arrive from the company WMS by API.

### FR-35 Install as a phone app (Traces: BR-04 mobile-first; owner request 2026-12-08)
- Login page, supplier app and staff app show "Install the Pluckk app" until it runs as the installed app.
- AC1: On Android Chrome the button opens the browser's install prompt; accepting hides the banner.
- AC2: Where no prompt is available (iPhone Safari, in-app browsers) the button shows the Add to Home Screen steps.
- AC3: The manifest has 192 and 512 px PNG icons; "Not now" hides the banner for the session.

### FR-36 Phone alerts reliable (Traces: BR-04, FR-35; owner request 2026-12-08)
- AC1: "Turn on alerts" sends a test alert to that phone; once on, "Send a test alert to this phone" is available; POST /push/test sends only to the caller's registered phones (409 if none).
- AC2: A phone's alert registration follows whoever is signed in on it (re-linked on each app load).
- AC3: Every push is sent with urgency high (night alerts must not wait for Android Doze).
- AC4 (T-033, 2026-12-26): The test alert says how many devices the push service accepted it for and how many it refused, and that the message in the app is not the alert itself.
- AC5 (T-033): A registration made with a different server key is replaced when alerts are turned on and on each app load.
- AC6 (T-033, 2026-12-27): On Android, steps to stop the phone pausing the app are shown under the test alert.


### FR-37 City-based access: each user works in the cities they pick (Traces: BR-01, BR-02; owner request 2026-12-08; D-009)
- AC1: One active indent per city; indents of different cities run at the same time. A new upload replaces only the active indent of its own city.
- AC2: A Sourcing user works in one city (FR-40; D-010). The console shows their city; asking for another city's board shows one of their own instead. Indent history lists only their cities; PO/summary exports, Round 2 and every indent action naming an indent outside their cities are refused (403). Admin sees and acts on every city.
- AC3: A supplier picks the city they supply once; later changes only by Pluckk staff (FR-42). They see, quote and apply only on indents of their city.
- AC4: Staff alerts about an indent (shortfall, cut-off, Round 2 applicant) reach only staff who manage that indent's city (Admin always).
- AC5: A user with no cities picked is asked to pick before using the app (Sourcing and supplier). Until then a supplier with no city is treated as serving all cities; Sourcing with no city sees no city (FR-40 AC3).

### FR-38 One city per supplier; safe city renames (Traces: FR-37; D-009 amended)
- AC1: Onboarding, editing, CSV import and supplier applications refuse more than one city for a supplier.
- AC2: A supplier picks one city (radio); Sourcing also has one city (FR-40).
- AC3: Renaming a city by case in Settings (mumbai -> Mumbai) re-spells it on suppliers, staff, applications and indents, so nobody loses access.

### FR-39 Login: "Already a supplier" or "New vendor" (Traces: FR-34; owner request 2026-12-14)
- AC1: The login page offers two options; "Already a supplier" shows the sign-in methods (Google, demo, email code).
- AC2: "New vendor" shows the steps (onboarding form -> finance approval email -> sign in with Google, same email) and opens the Zoho onboarding form.
- AC3: An unknown Google sign-in still gets the application flow (FR-32/FR-34) until the WMS email intake (T-015) replaces it.

### FR-40 Sourcing: one city, set once, changed by Admin (Traces: FR-37, BR-01; owner request 2026-12-14; D-010)
- AC1: A Sourcing user with no city picks exactly one on first use; after that /me/cities is refused (403, "ask an Admin").
- AC2: Admin lists Sourcing users and sets each one's city (one).
- AC3: Sourcing with no city gets no indent board and cannot add suppliers; of the supplier list and applications they see only entries with no city (AC4).
- AC4: Sourcing sees and changes only suppliers and applications of their own city (list, onboard, edit, catalogue, CSV import, approve/reject); others are hidden or refused (403). Suppliers with no city are visible to all staff; only Admin can clear a supplier's city.
- AC5 (added 2026-12-21, T-038): If Admin removes a user's city from Settings, that user counts as having no city: the app asks them to pick one again (once, as in AC1). Same for a supplier, who serves no city until they pick (unlike a supplier who never had a city, FR-37 AC5) (D-013).

### FR-41 Suppliers see only their own quote before cut-off (Traces: BR-02; owner request 2026-12-14; D-010)
- AC1: While bidding is open the supplier board carries no standing (winning/outbid), no likely award and no live remaining/covered figure; it shows the requirement and the supplier's own quote only.
- AC2: After cut-off the supplier sees only their own award; Round 2 shows the gap Sourcing re-offers.

### FR-42 Audit log by city; supplier city set once (Traces: FR-40, BR-02; owner request 2026-12-14; D-010)
- AC1: Each audit entry records its city (indent city, supplier/application city, or "every city" for settings and the product list). Sourcing sees only their city's entries and every-city ones; Admin sees all. Entries written before this change have no city and show to Admin only.
- AC2: A supplier picks their city once; after that /me/cities is refused (403) and only staff change it (Sourcing within their own city, Admin any).

### FR-43 Admin "Sourcing team" tab (Traces: FR-40; owner request 2026-12-15; D-010)
- AC1: Admin adds a Sourcing person by email (any domain) with a name and one city; that email then signs in as Sourcing. Refused for an Admin or supplier email, or someone an Admin already added. An old login without access (a former Admin, a Gmail from SOURCING_EMAILS) is given access by adding it.
- AC2: Admin switches a Sourcing login off (sign-in refused, current session and live updates stop, no staff alerts) or back on.
- AC3: The tab lists every Sourcing person with email, city, last sign-in and status; Admin changes the city there (FR-40 AC2). Sourcing users do not see the tab.
- AC4 (owner 2026-12-23, D-020): Only people an Admin added get Sourcing; an @pluckk email alone does not. Someone at Pluckk who was not added is refused (403) and told to ask an Admin, without the supplier application form. People who already used the app as Sourcing with an @pluckk email before this rule keep their login and city.

### FR-44 Remove a supplier (Traces: FR-29, FR-40; owner request 2026-12-15)
- AC1: Admin, or Sourcing of the supplier's city, removes a supplier after a confirmation: the supplier record, their login and alert subscriptions are deleted; they can no longer sign in and leave the Suppliers list. Sourcing of another city is refused (403).
- AC2: Refused (409) while the supplier has an active quote, an open order or a pending Round 2 offer in a live indent; staff switch them off instead and remove them after the indent closes.
- AC3: Closed indents, PO/summary exports and the audit log keep the supplier's name; the removal is logged.

### FR-45 Sourcing edits their own city's settings (Traces: FR-37, FR-40; owner request 2026-12-17)
- AC1: Sourcing changes the bidding cut-off, arrival time, delivery hub and product rules of their own city (Settings -> their city card); the change is logged for that city.
- AC2: Another city's settings are refused (403) and not shown to them; renaming, adding or removing cities and the global settings (rate ceiling, rating weights, Round 2 auto-open) stay Admin-only.
- AC3 (owner 2026-12-26, D-021): A city's name, bidding cut-off, arrival time and delivery hub cannot be emptied, and Sourcing cannot save its city without them. An Admin can add a city, or save other settings, while a hub is still missing. While a city has no delivery hub, its indent cannot be published: the upload screen says what to fill in and where, and nothing changes (an active indent stays). Another city that is complete is not held up.

### FR-46 Installed app: back button and remembered login (Traces: FR-02, FR-35; owner request 2026-12-17; D-011)
- AC1: In the app, Back returns to the previous screen (tab) instead of closing the app; Back on the first screen behaves as the phone normally does.
- AC2: A login is remembered on the device: closing and reopening the app (or the browser) keeps the user signed in until they sign out.
- AC3: A remembered login stays valid while the app is used at least once every 30 days (each app open renews it); switching off a Sourcing login or a supplier, or removing a supplier, ends it at once on every device (signing out: AC5). Admin logins come from ADMIN_EMAILS and have no switch-off (D-011).
- AC4: Signing out, or signing in as someone else, in one tab applies to every open tab of the app on that device.
- AC5 (owner request 2026-12-23, D-019): Sign out asks "this device" or "all devices". "This device" ends only that login and its phone alerts; the user's other devices stay signed in and keep their alerts. "All devices" (for a lost phone) ends every login of that user and all their phone alerts; if it cannot reach the server it says so and the user stays signed in.

### FR-47 Stop Round 2 for the whole indent (Traces: FR-20; owner request 2026-12-17)
- AC1: Admin or own-city Sourcing ends Round 2 for every open item at once (Gaps & Round 2 -> Stop Round 2); waiting applications are dropped and no new ones are taken; offers already accepted stay as orders. A stopped item is not reopened automatically by a later supplier release; staff can open it again by hand (FR-50 "close for good" also blocks that).
- AC2: Suppliers whose application was waiting get an alert that it is no longer needed; the stop is in the audit log.

### FR-48 Cancel an indent (Traces: FR-37; owner request 2026-12-17)
- AC1: Before the first line's cut-off (no line awarded or locked), Admin or own-city Sourcing cancels the indent with a reason; it leaves the live board, is never awarded, and every supplier who quoted is alerted. After the first cut-off, cancel is refused (409).
- AC2: The cancelled indent stays in Indent history marked Cancelled with the reason, and in the audit log. Replacing a wrong indent with a new file stays available (Live indent -> Replace with new indent, archives the old one).
- AC3: Another city's indent cannot be cancelled by Sourcing (403).

### FR-49 City rollout: Admin adds each city's Sourcing, Sourcing adds that city's suppliers (Traces: FR-40, FR-43; owner request 2026-12-17)
- AC1: A supplier that Sourcing adds (Onboard form or CSV import) without a city belongs to that Sourcing user's city; the Onboard form shows that city fixed. Admin still picks any city.
- AC2: Sourcing cannot add a supplier to another city (403), and suppliers added in one city are not listed for another city's Sourcing.

### FR-50 Round 2: finished when filled; close for good (Traces: FR-20, FR-47; owner request 2026-12-17)
- AC1: When every gap past its cut-off is filled, the Gaps & Round 2 screen shows Round 2 as complete (each filled item already closes itself).
- AC2: After the last line's cut-off, Admin or own-city Sourcing can "Close Round 2 for good" (with a confirm): open items stop as in FR-47, and Round 2 cannot open again for that indent, neither by hand (409) nor automatically on a gap or a supplier release. Stop / re-open (FR-47) stays available until then.
- AC3: The screen shows Round 2 closed for good with the time and who closed it; Open buttons are hidden. The next indent starts with Round 2 available again. Refused while lines are still in bidding (409) and for another city (403).

### FR-51 Bulk SKU master update by CSV (Traces: FR-04, FR-25, FR-24; plan item B4, T-030)
- Admin uploads a CSV with `sku_code` and one or both of `category`, `benchmark_rate`. Each row changes only the columns it has; a blank cell leaves that value as it is. Names, units and switched-on/off are not touched (FR-25 import and the SKU edit form do those).
- AC1: Given SKUs A and B, a file "A, Leafy, 40" and "B, (blank), 25" sets A's category to Leafy and rate to 40, and B's rate to 25 with its category unchanged. The result says how many were updated and unchanged; one audit entry records it.
- AC2: If any row is bad (unknown code, a code twice, rate not a number of 0 or more, category over 60 characters) or the file has neither column, nothing changes and the message names each bad line.
- AC3: A line of tonight's indent whose SKU changes category shows the new category; its cut-off does not move (set at upload, FR-24). The next upload uses the new category for category cut-off rules and the new benchmark rate as the default target rate.

### FR-52 Daily prices per city (Traces: FR-05, FR-51; owner requests 2026-12-23 and 2026-12-28; D-024)
- Daily prices page: choose the day's price list (CSV with `sku_code` and `price`; name and unit optional), check the preview, save. The page shows the city's current list, when it was uploaded and by whom.
- AC1: A saved list sets the target rate of that city's next indent for lines with no target in the file, by SKU code, else by the same name + unit. Order: indent file, city list, benchmark rate. Publishing sends exactly the targets the preview showed. A live indent does not change.
- AC2: Sourcing uploads and sees only their own city's list (403 for another city); Admin any city. One city's prices are never used in another.
- AC3: The indent preview warns when the city has no list, when the list was uploaded more than 24 hours ago (with its date), and names the products the list does not cover.
- AC4: A price that is not a clearly written number (`40,50`, `40 45`, `40/kg`), a negative price, or one code with two different prices is named by line and nothing is saved. Rows with no price, unknown codes and switched-off SKUs are left out and counted. A price whose unit differs from the indent line's is not used.

### FR-53 PO file in Pluckk's format (Traces: FR-23, BR-11; owner request 2026-12-30; D-025)
- "PO file" on Live indent and in Indent history downloads the city's orders as CSV with the columns Vendor_Name, Vendor_Code, Expected_Date, Sku, Item, Expected_Price, Expected_Quantity, Buy_UOM, Reason, Delivery_Fee.
- AC1: One row per supplier, SKU code and rate (the same rate at cut-off and in Round 2 is one row), grouped by supplier: awarded rate, awarded quantity less what was given back (nothing left: no row; merged lines split as in FR-28), the line's unit, Expected_Date as `YYYY-MM-DD HH:MM:SS` IST (delivery day, arrive-by time), Reason and Delivery_Fee empty. Same layout as Pluckk's file: no byte-order mark, text in quotes.
- AC2: A supplier has a vendor code: set when onboarding or editing, or by the supplier CSV (`vendor_code`). Live indent names the suppliers with an order but no code; their Vendor_Code cell is empty.
- AC3: The previous file (phone, hub, amounts, award source) stays available as "Order details" on Live indent and "Details" in Indent history. Both files are refused for another city (403).
