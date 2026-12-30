# Go-live roadmap
<!-- Source of truth for the launch plan (D-012). Status lives in TASKS.md; this file holds the plan.
     The tracker page is built from this file + TASKS.md + DECISIONS.md: `python .project/bin/roadmap.py`.
     Edit tables in place; keep their columns. Dates are targets (Inferred). -->

## Goal
- Go live with the full product, no pilot (D-012): every nightly indent in the launch cities is placed, awarded and re-sourced through the app from Wed 6 Jan 2027.
- Every requirement is proven by an automated test before it ships; CI blocks any deploy that fails a test.
- Cut-off award fires within 2 minutes of its time on every night (NFR Time); no state lost on restart (NFR Persistence).
- No supplier can see another supplier's quote, name or rate (NFR Security, FR-41).
- Fill rate at cut-off and final fill rate read from the app every day; no comparison with WhatsApp ordering (D-022), no target set.

## Status
- Last test run: 2026-12-29, T-039 (f1e3a9f, GitHub Actions green; live 11:03 on the second try, the first Render deploy timed out): npm test 105/105 incl. MongoDB and trace gate; browser tests 13/13. Every push runs the same tests on GitHub Actions.
- Trace gaps: none. `npm test` fails when a PRD requirement or AC has no test naming it (T-023, 2026-12-21).
- Live: https://pluckk-procurement.onrender.com (Render free plan, MongoDB Atlas). Google sign-in works for staff and suppliers (owner checked 2026-12-23); only an Admin gives Sourcing access (D-020). Demo logins are off since 2026-12-28 (T-026).
- Tracker page: https://claude.ai/artifact/NCVLk1RD1XWU1iVqA5ku7r (artifact slug abaa8f07-365a-499d-a1d4-453f4aba9775; after `roadmap.py`, republish `.project/roadmap/index.html` to it)

## Milestones
| ID | Milestone | Exit gate | Target |
|---|---|---|---|
| M0 | Safety net | Every push runs all tests in CI; Render deploys only green commits; open review tasks pass QA | Wed 23 Dec 2026 |
| M1 | Production setup | Google sign-in live, secrets changed, demo logins off (always-on host moved to M3: EC2, D-016) | Thu 24 Dec 2026 |
| M2 | Final features | Zoho, supplier-email and GRN intake built with tests; SKU bulk update; CI green | Thu 31 Dec 2026 |
| M3 | Launch readiness | App moved to EC2 with HTTPS, monitored, backups restorable (D-016); load/timing/security tests pass; real phones get alerts; practice night done with the test supplier, at least one real supplier signed in (T-034); runbook ready | Tue 5 Jan 2027 |
| M4 | Go-live | First live indent awarded and PO exported; week-1 daily review | Wed 6 Jan 2027 |

## Work items
| Task | M | Item | Proven by | Waiting on |
|---|---|---|---|---|
| T-021 | M0 | CI: GitHub Actions runs `npm test` (with the MongoDB variant) on every push and PR; Render auto-deploys only after checks pass | A deliberately failing test pushed to main shows red and Render does not deploy it (then reverted) | - |
| T-022 | M0 | Browser test of a full night (Playwright, phone and desktop): upload indent, supplier quotes, cut-off award, release, Round 2 accept, PO CSV | Runs in CI, green | T-021 |
| T-023 | M0 | Trace gate: CI fails if a Built FR has no test named after it; add tests for FR-35 and FR-39 | Trace report shows zero gaps | T-021 |
| T-024 | M0 | QA sign-off of T-004, T-013, T-019, T-020 (spec-qa-auditor) | Auditor report: no FAIL, no blocking drift | - |
| T-025 | M1 | Google sign-in on: OAuth client in Google Cloud, GOOGLE_CLIENT_ID typed in the Render dashboard (keys added to render.yaml after the Blueprint was created are not synced) | Staff and a test supplier sign in on the live URL | - |
| T-026 | M1 | Demo logins off and new JWT_SECRET (both done 2026-12-28); new Atlas password, done with the EC2 move (owner 2026-12-28) | Live login page shows no demo buttons; the old database login is refused | T-027 |
| T-027 | M3 | Move to EC2 (D-016): HTTPS on a Pluckk domain, one process restarted on reboot, TRUST_PROXY measured, repeatable deploy of a CI-green commit, a new Atlas database user for the app and the old one deleted (T-026), uptime alert on /api/health, backup restorable | Live URL on EC2 passes the night test; one backup restored into a scratch database; locked-phone alert repeated on the new address, also on a phone that signed out (no alert) and in again (alert) | EC2 access, domain |
| T-028 | M1 | City settings: each city's Sourcing personnel set their own delivery hub, cut-off, arrival time and product rules (built and tested, FR-45; city names stay with Admin) | FR-45 tests green, audited in QA-T-018; live site shows Mumbai, Pune, Bangalore. Closed by owner 2026-12-26; filling in the live values moved to T-036 | - |
| T-029 | M2 | Z1: Zoho onboarding form webhook creates the pending application (no bank/KYC fields) | FR-34 tests with a recorded Zoho payload; wrong secret refused | Q-6 |
| T-015 | M2 | W1: new suppliers from the WMS vendor-creation emails via vendorportal@ + Apps Script | Tests replay the sample emails; unreadable email lands in "needs a look" | Q-5 |
| T-017 | M2 | W2: receiving results from the WMS (D-023): per supplier order, quantity received vs promised, on time or late, quality, shown to Sourcing by day. From the WMS GRN emails; time and quality only if the GRN carries them | Tests replay the sample GRN emails | Q-5 |
| T-030 | M2 | B4: bulk SKU master update by CSV (category, benchmark rate) | FR tests for import, validation and audit | - |
| T-039 | M2 | Daily prices: each city's Sourcing person uploads that city's price list; it sets each SKU's target price for that night's indent in that city | FR-52 tests for upload, matching by SKU code, one city's prices never used in another, and a warning when prices are not from today | Sample file (Q-8), to match its columns |
| T-040 | M2 | Sign out ends the login on that device only | FR-46 tests: the other device stays signed in and keeps its alerts | - |
| T-041 | M2 | Only people an Admin added can sign in as Sourcing | FR-43 AC4 test: a Pluckk account that was not added is refused; today's Sourcing people keep access | - |
| T-042 | M2 | An indent is refused until its city's name, times and delivery hub are filled in | FR-45 AC3 test: no hub, no indent; the active indent stays; other cities go ahead | - |
| T-043 | M2 | Supplier catalogue in two sections: My catalogue and Add products | FR-26 AC4/AC5 browser test on a phone | - |
| T-044 | M2 | PO file in the format Pluckk already uses, with each supplier's vendor code | FR-53 tests; the owner's PO process accepts one real file | Vendor codes for the real suppliers |
| T-031 | M3 | Load and timing test: 2x the expected suppliers quoting at once; cut-off on time; restart mid-night | Script in repo; quote reaches screens under 2 s; award within 2 min; nothing lost | T-027 |
| T-032 | M3 | Security pass: npm audit, supplier isolation over REST and socket, rate limits, headers | No high findings; isolation tests green | - (demo Admin login, the one remaining high, is off since 2026-12-28) |
| T-033 | M3 | Real-phone check: one Android, one iPhone, installed app: locked-phone test alert; Back between screens and on the first screen; still signed in after closing the app (FR-46) | Both phones pass (15 min, staff only) | Om (Google sign-in is ready) |
| T-034 | M3 | All testing on Om Test Supplier only; real suppliers are never used for tests (owner 2026-12-28). Practice night on the live site with it: done up to the accepted Round 2 offer (owner 2026-12-29), PO file still to check. Each real supplier signs in once and gets the test alert when they join | Practice night done on the live site: indent, quote, award, shortfall, Round 2, PO; at least one real supplier signed in before the go-live night | T-027 (a new web address needs a new install and alert registration); Om: practice night, first real suppliers |
| T-035 | M3 | Runbook: nightly routine, owners and backups, server-down-at-cut-off steps, rollback, supplier support | Runbook in repo, walked through with each city's Sourcing personnel | T-027 (EC2 steps) |
| T-038 | M3 | Close the test gaps the QA audits found (city refusals for Round 2 close/review, apply, upload, indent detail; cut-off, Round 2 and push alerts by city; FR-38 AC1/AC3; FR-46 sign-in as someone else); fix: a Sourcing user whose city was removed is asked to pick again | Each gap has a named test; trace gate green | - |
| T-036 | M4 | Go-live night: before it, each city's Sourcing person fills in the hub (no indent without it, T-042) and removes any old test product rules in Settings; Admin removes Om Test Supplier and any practice indent; first indent through the app; WhatsApp only as fallback in week 1; daily KPI and audit review | Night-1 indent awarded and PO exported | M3 gate |
| T-010 | - | Dropped: WMS API onboarding, replaced by the email intake (T-015) | - | - |

## Owner decisions
| Q | Decision needed | Today | Blocks | Status |
|---|---|---|---|---|
| Q-1 | Move Render to an always-on paid plan (D-003 keeps free until you say) | Owner 2026-12-22: no; production goes on Pluckk's EC2 once everything is ready (D-016, T-027) | - | answered |
| Q-2 | Launch cities: all three on 6 Jan, or Mumbai first | Owner 2026-12-23: all three cities on 6 Jan (D-018). Seniors' confirmation not recorded; each city's Sourcing personnel enter their own hub (T-028) | - | answered |
| Q-3 | Real cut-off and arrival times per city and product group | Owner 2026-12-23: start with 05:00 for every city and product group; each city's Sourcing person changes their own city later in Settings (already built, FR-45). Arrival stays at the app's default 08:30 until they change it | - | answered |
| Q-4 | Who uploads the indent (~00:30) and reviews Round 2 (~06:00), and their backups | Owner 2026-12-23: each city's own Sourcing personnel do all of it: upload, Round 2 review and backup | - | answered |
| Q-5 | vendorportal@ mailbox CC'd on vendor-creation and GRN emails; 2-3 samples of each; sender address; does the GRN show arrival time and quality/rejections (D-023) | Not set up; owner 2026-12-22: mailbox not created yet, will tell | M2 | open |
| Q-6 | Zoho form field list or one test submission | Vendor ticks "I have submitted" | M2 | open |
| Q-7 | Rate ceiling, release penalty, Round 2 auto-accept, max share per supplier | Flag only; record only; manual accept; none (launch with these unless decided) | - | open |
| Q-8 | Target rates: where each night's target price comes from | Owner 2026-12-23: from the price list made every day; it sets the target per SKU code and name, and the night indent picks it up by SKU. Works today only as an Admin upload with one price for all cities (FR-51). Owner 2026-12-28: each city has its own price list, uploaded by that city's Sourcing person. Upload page live 2026-12-29 (FR-52). Still needed: a sample price file, to match its columns | T-039 | open |
| Q-9 | Signing out ends that login on every device (also on a shared shop phone + desktop); keep that? | Owner 2026-12-23: no. Sign out ends only this device, with a separate "Sign out on all devices" for a lost phone (D-019) | - | answered |
| Q-10 | After Round 2 is "closed for good", should Admin re-opening bidding undo it? | Owner 2026-12-23: no, it stays closed for good until the next indent (already works this way, FR-50) | - | answered |
| Q-11 | PRD FR-12 says Admin/Sourcing re-open bidding; app allows Admin only. Correct the PRD to Admin only? | Owner 2026-12-23: no, both: Sourcing re-opens bidding for their own city, Admin (supervisor) for any city. In the app since 2026-12-23 | - | answered |
| Q-12 | D-013: when Admin removes or renames a city, its Sourcing users and suppliers pick their city again once (exception to "set once", D-010). Keep? | Owner 2026-12-23: yes, keep it. They pick again once | - | answered |

## Test gates
1. The requirement exists first: an FR-## with numbered ACs in `.project/specs/PRD.md`.
2. Tests named `FR-## AC#` are written with the code; `npm test` passes locally, MongoDB variant included.
3. CI is green on the push; Render deploys only green commits (from T-021).
4. The browser night test still passes (from T-022) and the trace gate shows no gaps (from T-023).
5. spec-qa-auditor reports no FAIL and no blocking drift; only then status = done.
6. Handoff and TASKS.md updated; `python .project/bin/pm.py check .` clean; tracker page rebuilt.

## Risks
| Risk | Mitigation |
|---|---|
| No pilot: the first real night is launch night | Automated night test (T-022), load test (T-031), every supplier signed in before launch (T-034), WhatsApp fallback in week 1 (T-036) |
| Suppliers don't open the app at 4-5 AM | Each supplier gets the test alert with the app closed before launch (T-034); SOS and WhatsApp buttons |
| Lock-screen alerts fail on real phones | Real-phone check (T-033): the one thing tests cannot prove |
| Server asleep or down at a cut-off | Production on EC2, always on (D-016), uptime alert (T-027); late lines are awarded on wake |
| Moving hosts late (EC2) breaks something only seen there | Move by end of M3, not on launch eve; run the browser night test against the EC2 URL; keep Render as fallback until week 1 ends |
| Supplier's Google email differs from the one on file | Sign-in once before launch (T-034) |
| Email format changes break W1/W2 | Unreadable emails go to "needs a look"; IT warns before changes |
| A second server instance double-awards | Run exactly one instance (README) |

## After launch
- Payments; WhatsApp Business API; indent pulled from the source system; ratings from GRN data; more than one server instance.
