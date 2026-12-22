# Go-live roadmap
<!-- Source of truth for the launch plan (D-012). Status lives in TASKS.md; this file holds the plan.
     The tracker page is built from this file + TASKS.md + DECISIONS.md: `python .project/bin/roadmap.py`.
     Edit tables in place; keep their columns. Dates are targets (Inferred). -->

## Goal
- Go live with the full product, no pilot (D-012): every nightly indent in the launch cities is placed, awarded and re-sourced through the app from Wed 6 Jan 2027.
- Every requirement is proven by an automated test before it ships; CI blocks any deploy that fails a test.
- Cut-off award fires within 2 minutes of its time on every night (NFR Time); no state lost on restart (NFR Persistence).
- No supplier can see another supplier's quote, name or rate (NFR Security, FR-41).
- Fill rate at cut-off and final fill rate at or above the WhatsApp-era baseline (T-037) by the end of week 2.

## Status
- Last test run: 2026-12-21, GitHub Actions on 55a7329 -> green: npm test 67/67 incl. MongoDB and trace gate; browser tests 7/7.
- Trace gaps: none. `npm test` fails when a PRD requirement or AC has no test naming it (T-023, 2026-12-21).
- Live: https://pluckk-procurement.onrender.com (Render free plan, MongoDB Atlas, demo logins on).
- Tracker page: https://claude.ai/artifact/NCVLk1RD1XWU1iVqA5ku7r (artifact slug abaa8f07-365a-499d-a1d4-453f4aba9775; after `roadmap.py`, republish `.project/roadmap/index.html` to it)

## Milestones
| ID | Milestone | Exit gate | Target |
|---|---|---|---|
| M0 | Safety net | Every push runs all tests in CI; Render deploys only green commits; open review tasks pass QA | Wed 23 Dec 2026 |
| M1 | Production setup | Google sign-in live, secrets changed, demo logins off (always-on host moved to M3: EC2, D-016) | Thu 24 Dec 2026 |
| M2 | Final features | Zoho, supplier-email and GRN intake built with tests; SKU bulk update; CI green | Thu 31 Dec 2026 |
| M3 | Launch readiness | App moved to EC2 with HTTPS, monitored, backups restorable (D-016); load/timing/security tests pass; real phones get alerts; every launch supplier has signed in once; runbook and baseline ready | Tue 5 Jan 2027 |
| M4 | Go-live | First live indent awarded and PO exported; week-1 daily review | Wed 6 Jan 2027 |

## Work items
| Task | M | Item | Proven by | Waiting on |
|---|---|---|---|---|
| T-021 | M0 | CI: GitHub Actions runs `npm test` (with the MongoDB variant) on every push and PR; Render auto-deploys only after checks pass | A deliberately failing test pushed to main shows red and Render does not deploy it (then reverted) | - |
| T-022 | M0 | Browser test of a full night (Playwright, phone and desktop): upload indent, supplier quotes, cut-off award, release, Round 2 accept, PO CSV | Runs in CI, green | T-021 |
| T-023 | M0 | Trace gate: CI fails if a Built FR has no test named after it; add tests for FR-35 and FR-39 | Trace report shows zero gaps | T-021 |
| T-024 | M0 | QA sign-off of T-004, T-013, T-019, T-020 (spec-qa-auditor) | Auditor report: no FAIL, no blocking drift | - |
| T-025 | M1 | Google sign-in on: OAuth client in Google Cloud, GOOGLE_CLIENT_ID typed in the Render dashboard (keys added to render.yaml after the Blueprint was created are not synced) | Staff and a test supplier sign in on the live URL | Om |
| T-026 | M1 | Change the exposed Atlas password and JWT_SECRET; empty DEMO_LOGINS | Live login page shows no demo buttons; an old token is refused | Om |
| T-027 | M3 | Move to EC2 (D-016): HTTPS on a Pluckk domain, one process restarted on reboot, TRUST_PROXY measured, repeatable deploy of a CI-green commit, uptime alert on /api/health, backup restorable | Live URL on EC2 passes the night test; one backup restored into a scratch database | EC2 access, domain |
| T-028 | M1 | City settings: "Mumbai" name, delivery hubs, real cut-off times per product group | Live Settings match Q-3; timing tests green | Q-2, Q-3 |
| T-029 | M2 | Z1: Zoho onboarding form webhook creates the pending application (no bank/KYC fields) | FR-34 tests with a recorded Zoho payload; wrong secret refused | Q-6 |
| T-015 | M2 | W1: new suppliers from the WMS vendor-creation emails via vendorportal@ + Apps Script | Tests replay the sample emails; unreadable email lands in "needs a look" | Q-5 |
| T-017 | M2 | W2: GRNs from WMS emails; "Delivered vs awarded" KPI | Tests replay the sample GRN emails | Q-5 |
| T-030 | M2 | B4: bulk SKU master update by CSV (category, benchmark rate) | FR tests for import, validation and audit | - |
| T-031 | M3 | Load and timing test: 2x the expected suppliers quoting at once; cut-off on time; restart mid-night | Script in repo; quote reaches screens under 2 s; award within 2 min; nothing lost | T-027 |
| T-032 | M3 | Security pass: npm audit, supplier isolation over REST and socket, rate limits, headers | No high findings; isolation tests green | T-026 (demo Admin login is the one remaining high; owner 2026-12-21: keep for team testing until T-026) |
| T-033 | M3 | Real-phone check: one Android, one iPhone, installed app: locked-phone test alert; Back between screens and on the first screen; still signed in after closing the app (FR-46) | Both phones pass (15 min, staff only) | T-025 |
| T-034 | M3 | Onboard every launch supplier with the Google email they will use; each signs in once and gets the test alert | Supplier list shows a last sign-in for every one | T-025, Q-2 |
| T-035 | M3 | Runbook: nightly routine, owners and backups, server-down-at-cut-off steps, rollback, supplier support | Runbook in repo, walked through with the night owners | Q-4 |
| T-038 | M3 | Close the test gaps the QA audits found (city refusals for Round 2 close/review, apply, upload, indent detail; cut-off, Round 2 and push alerts by city; FR-38 AC1/AC3; FR-46 sign-in as someone else); fix: a Sourcing user whose city was removed is asked to pick again | Each gap has a named test; trace gate green | - |
| T-037 | M3 | Baseline: fill rate and late drop-outs from the last 2 weeks of WhatsApp ordering | Numbers recorded in this file under Goal | Om |
| T-036 | M4 | Go-live night: first indent through the app; WhatsApp only as fallback in week 1; daily KPI and audit review | Night-1 indent awarded and PO exported | M3 gate |
| T-010 | - | Dropped: WMS API onboarding, replaced by the email intake (T-015) | - | - |

## Owner decisions
| Q | Decision needed | Today | Blocks | Status |
|---|---|---|---|---|
| Q-1 | Move Render to an always-on paid plan (D-003 keeps free until you say) | Owner 2026-12-22: no; production goes on Pluckk's EC2 once everything is ready (D-016) | M3 | answered |
| Q-2 | Launch cities: all three on 6 Jan, or Mumbai first | Pune and Bangalore have no delivery hub yet. Owner 2026-12-22: leaning to all three cities; to confirm with seniors before go-live | M1, M3 | open |
| Q-3 | Real cut-off and arrival times per city and product group | Test rules (R-1110 04:00, R-1101 04:30, rest 05:00) | M1 | open |
| Q-4 | Who uploads the indent (~00:30) and reviews Round 2 (~06:00), and their backups | Owner 2026-12-22: each city's own Sourcing person uploads that city's indent. Still open: names per city, who reviews Round 2, backups | M3 | open |
| Q-5 | vendorportal@ mailbox CC'd on vendor-creation and GRN emails; 2-3 samples of each; sender address | Not set up; owner 2026-12-22: mailbox not created yet, will tell | M2 | open |
| Q-6 | Zoho form field list or one test submission | Vendor ticks "I have submitted" | M2 | open |
| Q-7 | Rate ceiling, release penalty, Round 2 auto-accept, max share per supplier | Flag only; record only; manual accept; none (launch with these unless decided) | - | open |
| Q-8 | Target rates in the nightly file | None; "Cost vs target" stays blank | - | open |
| Q-9 | Signing out ends that login on every device (also on a shared shop phone + desktop); keep that? | Every sign-out ends it everywhere (FR-46 AC3) | - | open |
| Q-10 | After Round 2 is "closed for good", should Admin re-opening bidding undo it? | Stays closed for good until the next indent | - | open |
| Q-11 | PRD FR-12 says Admin/Sourcing re-open bidding; app allows Admin only. Correct the PRD to Admin only? | Admin only (tested) | - | open |
| Q-12 | D-013: when Admin removes or renames a city, its Sourcing users and suppliers pick their city again once (exception to "set once", D-010). Keep? | Yes, they re-pick | - | open |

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
| Suppliers don't open the app at 4-5 AM | Each supplier gets the test alert before launch (T-034); SOS and WhatsApp buttons |
| Lock-screen alerts fail on real phones | Real-phone check (T-033): the one thing tests cannot prove |
| Server asleep or down at a cut-off | Production on EC2, always on (D-016), uptime alert (T-027); late lines are awarded on wake |
| Moving hosts late (EC2) breaks something only seen there | Move by end of M3, not on launch eve; run the browser night test against the EC2 URL; keep Render as fallback until week 1 ends |
| Supplier's Google email differs from the one on file | Sign-in once before launch (T-034) |
| No baseline, so KPIs can't be judged | Baseline before launch (T-037) |
| Email format changes break W1/W2 | Unreadable emails go to "needs a look"; IT warns before changes |
| A second server instance double-awards | Run exactly one instance (README) |

## After launch
- Payments; WhatsApp Business API; indent pulled from the source system; ratings from GRN data; more than one server instance.
