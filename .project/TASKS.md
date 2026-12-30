# Tasks
<!-- One owner per task. Status: todo | doing | blocked | review | done. Move done rows to TASKS-archive.md when >100 rows. -->

| ID | Title | Reqs | Owner | Status |
|---|---|---|---|---|
| T-001 | B3 product list import + name/unit catalogue + merged lines + award split | FR-25, FR-26, FR-27, FR-28 | claude | done |
| T-002 | B1 bulk supplier import | FR-29 | claude | done |
| T-003 | B2 login-code rate limit per IP | FR-30 | claude | done |
| T-004 | Render deploy prep: blueprint, production build fix, proxy check | FR-30, NFR Availability | claude | done |
| T-005 | Sign in with Google (email codes only when SMTP set) | FR-03 | claude | done |
| T-006 | Demo logins (3 fixed accounts, one tap) | FR-31 | claude | done |
| T-007 | Supplier application form + staff approval | FR-32 | claude | done |
| T-008 | Round 2: WhatsApp each supplier only their gaps | FR-33 | claude | done |
| T-009 | Zoho vendor onboarding form before applying; finance approval message | FR-34 | claude | done |
| T-011 | Install-as-app banner (PWA) | FR-35 | claude | done |
| T-012 | Phone alerts: test alert, shared-phone re-link, high urgency | FR-36 | claude | done |
| T-013 | City-based access: users pick cities; one active indent per city | FR-37, D-009 | claude | done |
| T-014 | One city per supplier; case-safe city rename | FR-38 | claude | done |
| T-015 | New suppliers from the vendor-creation emails: vendorportal@ in CC, Apps Script posts parsed vendor details to the app (blocked: 2-3 sample emails, sender address, mailbox). No MySQL access (D-008 2026-12-15) | FR-34, D-008 | - | todo |
| T-017 | Receiving results from the WMS: received vs promised, on time, quality per supplier order (D-023); via GRN emails (blocked: sample GRN emails, sender address, vendorportal@ mailbox) | D-008 | - | todo |
| T-018 | Sourcing one city (Admin changes), city-scoped supplier admin; hide supplier standing before cut-off | FR-40..FR-45, FR-47..FR-49, D-010 | claude | done |
| T-016 | Login: Already a supplier / New vendor | FR-39 | claude | done |
| T-019 | Installed app: Back moves between screens; login remembered 30 days | FR-46, D-011 | claude | done |
| T-020 | Round 2 finished when filled; close for good | FR-50 | claude | done |
| T-010 | Dropped (D-012): WMS API onboarding, replaced by the email intake T-015 | FR-34, D-008 | - | done |
| T-021 | CI: tests on every push; Render deploys only green commits | D-012, all FR | claude | done |
| T-022 | Browser test of a full night (Playwright, phone + desktop) | FR-05, FR-08, FR-09, FR-11, FR-14, FR-17, FR-31, FR-40 | claude | done |
| T-023 | Trace gate in CI; tests for FR-35 and FR-39 | D-012, FR-35, FR-39 | claude | done |
| T-024 | QA sign-off of T-004, T-013, T-019, T-020 | D-012 | claude | done |
| T-025 | Google sign-in on (OAuth client, GOOGLE_CLIENT_ID in Render) | FR-03, D-004 | Om | done |
| T-026 | Change Atlas password + JWT_SECRET; empty DEMO_LOGINS | FR-31, D-006, NFR Security | Om | doing |
| T-027 | Move to EC2: HTTPS, one process, TRUST_PROXY, CI-green deploy, uptime alert, backups (D-016) | NFR Availability, NFR Persistence, D-016 | - | todo |
| T-028 | City settings: Sourcing sets its own city's hub and times (Q-2, Q-3) | FR-24, FR-37, FR-45 | - | done |
| T-029 | Z1: Zoho form webhook creates the pending application (Q-6) | FR-34, D-008 | - | todo |
| T-030 | B4: bulk SKU master update by CSV | FR-51, FR-04, FR-25 | claude | done |
| T-031 | Load and timing test (2x suppliers, cut-off on time, restart) | NFR Latency, NFR Time, NFR Persistence | claude | review |
| T-032 | Security pass: npm audit, isolation, rate limits, headers | NFR Security, FR-30, FR-41 | claude | done |
| T-033 | Real-phone check: alerts, Back, remembered login (1 Android, 1 iPhone) | FR-35, FR-36, FR-46 | Om | done |
| T-034 | Practice night with Om Test Supplier only; real suppliers sign in + test alert as they join | FR-29, FR-36, FR-37 | Om | todo |
| T-035 | Runbook: nightly routine, owners, incidents, rollback (Q-4) | D-012 | claude | review |
| T-036 | Go-live night and week-1 daily review | D-012 | Om | todo |
| T-038 | Close QA test gaps: city refusals + alert routing (T-013), Round 2 close/review, FR-46 sign-in as someone else; fix: Sourcing whose city was removed is asked to pick again | FR-37, FR-38, FR-46, FR-50, D-012 | claude | done |
| T-039 | Daily prices set the target price for that night's indent (Q-8) | FR-52, FR-51 | claude | review |
| T-040 | Sign out ends the login on that device only (Q-9) | FR-46 | claude | done |
| T-041 | Only an Admin gives Sourcing access (D-020) | FR-43, FR-01, FR-03 | claude | done |
| T-042 | No indent for a city whose details are incomplete (D-021) | FR-45, FR-05 | claude | done |
| T-043 | Supplier catalogue in two sections: My catalogue, Add products | FR-26, FR-07 | claude | done |
| T-044 | PO file in Pluckk's own format, with vendor codes (D-025) | FR-53, FR-23, FR-29 | claude | review |
