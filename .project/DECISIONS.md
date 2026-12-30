# Decisions
<!-- Append-only. ≤6 lines each. Never edit old entries except to add "Superseded by D-###". -->

## D-001 Product identity for suppliers = name + unit - 2026-12-05 - Accepted
- Context: 120 product names map to 2+ SKU codes in the Mumbai export; suppliers see names, not codes.
- Decision: group SKUs by normalised name + unit; one catalogue option and one indent line per group (owner: Om).
- Rejected: showing raw SKU codes (suppliers can't tell AA/AB apart).
- Affects: FR-26, FR-27

## D-002 Split merged awards smallest requirement first - 2026-12-07 - Accepted
- Context: one merged line covers several SKU codes; PO/DC need per-code quantities.
- Decision: fill codes smallest required qty first, ties in file order, across awards in award order (owner: Om).
- Rejected: proportional (fractional `ea`), largest first.
- Affects: FR-28

## D-003 Render free plan until the owner says otherwise - 2026-12-07 - Accepted
- Context: the paid always-on instance costs money; pilot needs always-on for 05:00 cut-offs and alerts.
- Decision: render.yaml uses `plan: free` for team testing (owner: Om); switch to `0.5c-512mb` only on his say.
- Rejected: paid now (owner's call); free for the supplier pilot (sleeping server misses the cut-off).
- Affects: T-004, NFR Availability

## D-004 Sign in with Google replaces email codes - 2026-12-07 - Accepted
- Context: email codes need an SMTP mailbox that only the Workspace admin can set up; owner wants no OTP setup.
- Decision: Google sign-in is the login (owner: Om). Email-code login stays in code but is shown only when SMTP_URL is set (or in dev).
- Accepted costs: every supplier needs a Google account (onboard with that email); in-app webviews (WhatsApp) are blocked by Google, so links must open in Chrome/Safari.
- Affects: FR-03, FR-30, T-005

## D-005 Named Sourcing emails outside Pluckk domains - 2026-12-07 - Accepted
- Context: owner wants Sourcing access for om.mahindroo16@gmail.com (testing) while staff Google sign-in is set up.
- Decision: SOURCING_EMAILS allow-list (env); checked after the admin list, before staff domains. Workspace `hd` check applies only to domain-derived staff.
- Rejected: onboarding the Gmail as staff via the domain list (would grant Sourcing to every gmail.com address).
- Affects: FR-01, FR-03 AC6


## D-006 Demo logins with a shared passcode until Google sign-in is set up - 2026-12-07 - Accepted
- Context: owner needs to test and demo the live portal before the Google OAuth client exists.
- Decision: DEMO_LOGINS (fixed emails) + DEMO_PASSWORD (shared passcode, set in Render); login page shows one button per account. Off when DEMO_PASSWORD is empty.
- Rejected: passwordless buttons (public URL + real Atlas data = anyone could act as admin).
- Affects: FR-31, T-006
- Amended 2026-12-07 by owner: passcode removed ("don't keep any passcode"). One tap per DEMO_LOGINS email; off when DEMO_LOGINS is empty. Accepted risk: anyone with the URL can act as admin until DEMO_LOGINS is emptied.

## D-007 Unknown suppliers apply; staff approve - 2026-12-07 - Accepted
- Context: with Google sign-in, unknown supplier emails were simply refused; owner wants a self-service application.
- Decision: an unknown non-staff Google account gets a 30-min signed apply pass; it submits an application (name, contact, phone, cities, what they supply, notes); Sourcing/Admin approve (creates an active supplier) or reject with a reason. Catalogue is set after approval (My catalogue).
- Rejected: free signup without review (BR-01/BR-02: suppliers are onboarded by Pluckk).
- Affects: FR-32, FR-03 AC3, FR-29

## D-008 Vendor onboarding uses the company Zoho form; finance approves; WMS API later - 2026-12-08 - Accepted
- Context: Pluckk onboards vendors with a Zoho form (KYC, GST/PAN, bank, files) that finance approves. Owner wants it used once Google sign-in is live, and approved vendors to come from the company WMS by API.
- Decision: Google sign-in by a known email (in our vendors) -> sign in. Unknown -> application screen: Step 1 opens the Zoho form (VENDOR_FORM_URL, vendor email pre-filled via ?Email=); Step 2 our short form + required tick "I have submitted the vendor onboarding form" -> PENDING, vendor sees "under approval by Pluckk finance". Until the WMS API exists, Sourcing/Admin press Approve after finance approves (confirm prompt).
- Not built (no spec yet): WMS API that onboards approved vendors. Needed from the WMS team: base URL, auth, endpoint listing approved vendors (or a webhook on approval), fields (vendor id, name, email, phone, GST, location, status). Then: sync approved vendors -> create/link supplier by email and close the PENDING application.
- Not built: Zoho webhook on form submit (would replace the tick box). 2026-12-17: Zoho pricing lists webhooks on every plan incl. Free; planned as Z1 (store name, contact, email, phone, city, GSTIN only; no bank/KYC), waiting on the form field list.
- Rejected: copying the Zoho form into our app (bank/KYC data would then live in two places).
- Affects: FR-32, FR-34
- Amended 2026-12-14: owner confirmed the WMS stores its data in the company MySQL (managed with phpMyAdmin). Plan: read approved vendors and GRNs straight from it with a read-only login (T-015), instead of a WMS API or parsing emails.
- Amended 2026-12-14 (later): suppliers come from MySQL (T-015); GRNs are not available there, so GRNs come from the WMS GRN emails via the vendorportal@ mailbox (T-017).
- Amended 2026-12-15 by owner: NO access to the company MySQL (risk to the WMS database). Both new suppliers and GRNs come from the emails the WMS/finance already send to vendors, with vendorportal@pluckk.co.in in CC. A Google Apps Script on that mailbox reads each email and posts the parsed details to the app (secret-protected endpoint); the app creates/links the supplier by email (and closes the PENDING application) or records the GRN against the award. Unreadable emails go to a "needs a look" list for staff. Rejected: read-only MySQL login (owner: too risky).

## D-009 City-based access; one active indent per city - 2026-12-08 - Accepted
- Context: owner: Sourcing and suppliers each work only in their own cities; several cities run their nightly indent at once.
- Decision: users pick their own cities (Sourcing: user record; supplier: vendor record), several allowed. One active indent per city. Indent actions carry indent_id; the server checks the indent's city against the caller's cities. Admin = all cities. Empty list still = all cities (existing suppliers keep working); the app asks the user to pick.
- Rejected: Admin assigning cities to Sourcing (owner: Sourcing picks their own). One combined board across cities (each city has its own cut-offs; one city at a time keeps screens unchanged).
- Affects: FR-37, PRD non-goal "multi-city indents in parallel" (now only multi-DC within a city)
- Amended 2026-12-08 by owner: a supplier belongs to ONE city (staff may keep several). City names are matched case-insensitively and re-spelled to Settings on rename (FR-38).

## D-010 Sourcing works in one city, changed by Admin only; suppliers see only their own quote - 2026-12-14 - Accepted
- Context: owner 2026-12-14: Sourcing looks after a single city, picked while building their profile, changeable by Admin only. Suppliers must not learn anything about other bids: supplier <-> Pluckk is 1-to-1; Sourcing talks 1-to-many.
- Decision: a Sourcing user picks one city once (first use); later changes only via Admin (Settings -> Sourcing team). Sourcing with no city sees no indent and no supplier until they pick. Staff supplier actions (list, onboard, edit, catalogue, import, applications) are limited to the staff member's city; suppliers with no city stay visible to all staff so one can be assigned. Before cut-off a supplier sees only their own quote: no winning/outbid status, no likely award, no live "still needed" figure (all derived from rivals' quotes).
- Rejected: capping re-quotes (still leaks a signal per quote).
- Supersedes: D-009 "Sourcing picks their own cities, several allowed" and its rejected option "Admin assigning cities to Sourcing".
- Affects: FR-37 AC2/AC3/AC5, FR-38 AC2, FR-40, FR-41, FR-42, BR-02
- Amended 2026-12-14 by owner: the audit log is limited to the staff member's city, and suppliers also set their city once (FR-42).

## D-011 Login remembered on the device; 30-day renewing session - 2026-12-17 - Accepted
- Context: owner: the installed app logs out every time it is closed (session was per tab, FR-02) and Back closes the app.
- Decision: keep the session in localStorage (shared by the device's tabs); session lifetime 30 days (SESSION_HOURS default 720), renewed on each app open via /auth/me. Screens (tabs) are browser history entries so Back moves between them.
- A login lasts 30 days from the last app open, so a phone in regular use stays signed in. Lost phone: Admin/Sourcing switch the user off, which ends every remembered login for good (re-enabling needs a fresh sign-in).
- Rejected: tokens that never expire even when unused.
- Open (owner): a server-side "sign out all my devices"; Admin logins cannot be switched off (they come from ADMIN_EMAILS).
- Trade-off: an Admin can no longer stay signed in as staff in one tab and as a supplier in another on the same browser; use a private window or a second browser.
- Supersedes: FR-02. Affects: FR-46

## D-012 No pilot: launch the full product, gated by automated tests - 2026-12-18 - Accepted
- Context: owner 2026-12-18: no in-person QA or pilot; go live with the full and final version; test everything while building; one source of truth in the repo.
- Decision: launch plan, milestones M0-M4, owner decisions Q-1..Q-8 and risks live in `.project/ROADMAP.md`; task status stays in TASKS.md. Every task passes the ROADMAP test gates (FR tests, CI green, browser night test, trace gate, spec-qa) before done. The tracker page is built from these files by `.project/bin/roadmap.py`, never edited by hand.
- Kept despite no pilot: a 15-min real-phone alert check by staff (T-033) and every supplier signing in once before launch (T-034); automated tests cannot prove either.
- T-010 (WMS API) dropped: D-008 2026-12-15 moved supplier intake to the WMS emails (T-015).
- Supersedes: PRD "Rollout" pilot steps. Affects: CONTEXT milestone, T-010, T-021..T-037

## D-013 A city removed from Settings counts as no city - 2026-12-21 - Accepted
- Context: T-013 re-audit: when Admin removed a city, its Sourcing users saw an empty console and could not re-pick (403); only Admin could recover them.
- Decision: a user whose city no longer exists in Settings (for Sourcing: their first city) counts as having no city: the app asks them to pick one, once (FR-40 AC5). Same for a supplier; until they pick they serve no city. Renaming a city (not just its case) is a removal: its users pick again; a case rename re-spells them (FR-38 AC3).
- Relaxes D-010 "set once" only for this case; only Admin can edit Settings, so nobody can trigger it on themselves.
- Affects: FR-40 AC5, DS-007, T-038

## D-014 Security pass rules (T-032) - 2026-12-21 - Accepted
- Shortfall alerts: one per supplier per line per minute (phone and console), counted from the last alert sent; a drop that leaves more uncovered than that alert said alerts at once (QA T-032), up to 3 alerts per supplier per line per minute. Every drop is still recorded and the board updates live; another supplier's drop alerts at once. Stops one supplier flooding staff and rivals by flipping quantities.
- Login codes on screen only when OTP_DEV_ECHO=true is set (no longer on by default outside production). Signing out also removes that user's phone-alert registrations on every device (FR-46 AC3, Q-9).
- Production packages must have no high/critical npm advisory: CI runs `npm audit --omit=dev --audit-level=high`, so a new advisory blocks deploys until fixed.
- Affects: FR-15, FR-30, FR-36, FR-41, FR-46, NFR Security, .github/workflows/test.yml

## D-015 SKU master = raw, active WMS products in their buying unit - 2026-12-21 - Accepted
- Context: owner supplied the full WMS `product` table (pluckk_wms dump, PDF, 4,398 products) to update the SKU master (FR-25), naming columns name, sku_code, uom.
- Decision (owner): import only `product_type = raw` and `active = 1` (1,691 products); unit = `buy_uom` (what the nightly indent and supplier quotes use), not `uom` (stock unit; would have switched ~65 SKUs, e.g. fruit kg -> ea). Names from the PDF; where its letters match the 1 Dec Mumbai export, that file's exact spacing (the PDF drops spaces at cell wraps).
- Done 2026-12-21 on live via Admin import: 7 added, 8 updated (7 names, 1 unit), 1,676 unchanged; nothing removed. File kept locally at data/sku_master_raw_active.csv (git-ignored).
- Owner 2026-12-21: switched off (active = false, kept for history) the 34 test/sample codes (raw+active in WMS) and the 12 PLK-* seed SKUs; no open indent used them; two demo suppliers' catalogues listed PLK codes. Live master: 1,706 SKUs, 1,660 active. 3 RM-* packaging SKUs left as they are.
- Owner 2026-12-21: SKU master = fruits and vegetables only (no FMCG). Active = WMS merchandising_category 1-5 (fruit, vegetables, exotic fruit, exotic veg/herbs/mushrooms/hydroponic, organic), minus 6 non-fresh (2 frozen berry packs, 2 jaggery, mango puree, tropical fruit salad), plus 6 fresh items filed under category 12 (fennel, jalapeno, 4 hydroponic). The WMS fnv_fmcg_name column was not used: it mislabels many items. Live: 536 active, 1,124 switched off (kept). Cut/prepped produce (category 9, 15) switched off. Snapshot: data/sku_master_live_2026-12-21.csv (git-ignored).
- Owner 2026-12-21: indent uploads leave out rows whose SKU is switched off (FR-06): the preview counts them and names them in a warning. Codes not in the master at all are still added as new SKUs (active); owner 2026-12-21: keep it that way (switch off any non-F&V newcomer in Admin).
- Affects: FR-06, FR-25, T-030

## D-016 Production runs on Pluckk's AWS EC2; Render stays the test site - 2026-12-22 - Accepted
- Context: owner 2026-12-22 (Q-1): no paid Render plan; the company EC2 instance hosts production, moved there only once everything is ready, because changes are harder to ship there.
- Decision: keep building and testing on Render (free plan, CI-gated auto-deploy). Before go-live, move to EC2 once (T-027): HTTPS on a Pluckk domain, one app process kept running and restarted on reboot, TRUST_PROXY measured for EC2's proxy setup, uptime alert, backups restorable, and a repeatable deploy of a CI-green commit so later fixes are still easy to ship.
- Google sign-in (T-025) must then also list the EC2 site address as an allowed origin; Web Push and the installed app follow the new address (suppliers re-open the app once).
- Supersedes: D-003's "switch Render to a paid plan" path. Affects: T-025, T-027, T-031, NFR Availability, NFR Persistence

## D-017 Group commit and scoped screen updates (T-031 load test) - 2026-12-22 - Accepted
- Context: T-031 at 2x suppliers (300, ~150 quotes/s) missed the 2 s latency: each quote rewrote the whole indent in MongoDB before the next could start, and every change rebuilt all 303 screens.
- Decision: changes still run one at a time in memory, but their writes are awaited after the queue moves on (group commit); MongoDB keeps one write in flight per record, and the next write sends the latest copy. The caller (the HTTP reply) still waits until its write is saved; alerts, pushes, screen updates and audit entries go out only after the change is saved (none if the save fails). Single, bulk and remove writes of one record run in order (QA T-031 P1-P3). A quote before cut-off redraws only its city's staff screens and the quoting supplier's (FR-41: no rival data on supplier screens before cut-off); every other change redraws all screens as before.
- Affects: NFR Latency, NFR Persistence, DS (engine queue, store), server/store/index.js, server/services/engine.js, server/realtime.js

## D-018 Sourcing runs the night in its own city; Admin supervises - 2026-12-23 - Accepted
- Context: owner's answers to Q-2, Q-3, Q-4 and Q-11 on the tracker page.
- Decision: launch in Mumbai, Pune and Bangalore on 6 Jan. Each city's Sourcing personnel upload the indent, review Round 2, cover for each other, and can re-open bidding for their own city; Admin can do it for any city.
- Cut-offs start at 05:00 for every product group; Sourcing changes its own city's times in Settings (FR-45).
- Affects: FR-12 (re-open was Admin-only in the app), T-028, T-035

## D-019 Sign out ends one device's login; "all devices" is a separate choice - 2026-12-23 - Accepted
- Context: owner (Q-9): a sign-out on a desktop should not sign out the phone, which also lost its alerts.
- Decision: every login has its own id in the token (kept on renewal); sign-out refuses that id until its tokens would have expired. "All devices" bumps `session_v` as before. Push subscriptions carry the login id, so only that device's alerts stop.
- Affects: FR-46 AC3/AC5, DS-008. Supersedes: the open point in D-011 and the every-device sign-out from QA T-018

## D-020 Only an Admin gives Sourcing access - 2026-12-23 - Accepted
- Context: any @pluckk.in / @pluckk.co.in Google account became Sourcing by itself, so anyone at Pluckk could see supplier rates and place orders. Owner: "Yes, Admin adds only".
- Decision: Sourcing = added by an Admin on the Sourcing team tab (any email). SOURCING_EMAILS (D-005) stays for the test Gmail until the demo logins go (T-026). STAFF_DOMAINS now only means "must be that domain's Google Workspace account".
- Existing @pluckk Sourcing users are marked as added once, at the first start with this rule, so nobody working today is locked out; Admin switches off anyone who should not have access.
- Affects: FR-01, FR-03 AC1/AC6, FR-43 AC4, DS-008. Supersedes: the email-domain rule for Sourcing (FR-01)

## D-021 No indent for a city whose details are incomplete - 2026-12-26 - Accepted
- Context: a city without a delivery hub silently used the Navi Mumbai address. Owner: every detail of every city must be filled in before indents go live, nothing can be empty.
- Decision: city details cannot be emptied, and an indent for a city without a hub is refused. Checked per city, so an unfinished city stops neither the others nor the Admin's other settings (our reading; the owner was told 2026-12-26 and can ask for all cities at once). The all-cities default hub is removed.
- Affects: FR-45 AC3, FR-05, FR-24, T-036

## D-022 No WhatsApp baseline - 2026-12-28 - Accepted
- Context: T-037 would have measured fill rate and late drop-outs over the last 2 weeks of WhatsApp ordering, to compare with the app after launch.
- Decision: owner dropped it (2026-12-28). The app's own daily KPIs stay; before and after cannot be compared, and no fill-rate target is set.
- Affects: T-037 (removed), ROADMAP goal, BRD and PRD success metrics

## D-023 Receiving stays in the WMS - 2026-12-28 - Accepted
- Context: owner asked for a tab where Sourcing records what each supplier brought against what they promised, on time or not, and quality. Then learned the WMS already records it.
- Decision: no data entry in the app; it takes these results from the WMS and shows them (T-017). Route: the GRN emails already planned (D-008), as WMS database access is ruled out. If the emails lack arrival time or quality, ask the owner before building an entry screen.
- Affects: T-017, Q-5, FR-19 (delivered qty in Order history)

## D-024 Daily prices per city set the target rate - 2026-12-28 - Accepted
- Context: Q-8. A price list is made every day for each city; owner wants a place to upload it, like the indent.
- Decision: one current list per city (`meta/prices:<city>`), replaced whole by each upload; that city's Sourcing person or an Admin uploads it. Target rate of an indent line, first that exists: the indent file, the city's list, the SKU master's benchmark rate. A price is used only for a line with the same unit.
- A list uploaded more than 24 hours ago is still used, with a warning in the indent preview (our reading; the owner can ask to ignore old lists). A live indent keeps the targets it was published with.
- Affects: FR-52, FR-51 AC3, T-039, DS-003

## D-025 PO file in the format Pluckk already uses - 2026-12-30 - Accepted
- Context: owner sent the file their POs go out in today (`po_master_dump`, 10 columns) and asked for the same columns.
- Decision (owner): Expected_Price = the rate the supplier was awarded; Expected_Quantity = awarded, less what they gave back; Buy_UOM = the product's own unit; Reason and Delivery_Fee empty.
- Our reading, told to the owner and not objected to: Expected_Date = delivery day at the line's arrive-by time (IST); Vendor_Code is typed on the supplier or imported by CSV; one file per city; the previous PO file stays as "Order details" (phone, hub, amounts).
- Affects: FR-53, FR-23, FR-29, BR-11
