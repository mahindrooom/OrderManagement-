# Project Context
<!-- Read first by every agent. Cap: 120 lines. Facts only; verify before writing. -->

## What & why
- Product: Pluckk nightly mandi procurement - suppliers quote on the night indent, lowest rate awarded at each line's cut-off, shortfalls re-sourced via Round 2.
- Users: Pluckk Admin + Sourcing (staff console), mandi suppliers (mobile web app).
- Current milestone: full launch, no pilot (D-012), target 6 Jan 2027. Plan + milestones: `.project/ROADMAP.md`; tracker page built by `python .project/bin/roadmap.py`. Older pilot plan doc (superseded): https://claude.ai/artifact/SqyvQYKAExyRT2LQDEGUGp

## Stack
- Node 24, Express 5, Socket.io 4, web-push; React 19 + Vite 8 + Tailwind 4 (client/).
- Storage: MongoDB Atlas when MONGODB_URI set (.env, git-ignored), else data/db.json.
- Hosting: not deployed yet (runs on localhost:4000).

## Repo map
- `server/services/engine.js` - every state change (queue-serialised, audited)
- `server/services/views.js` - role-shaped read models (supplier isolation) + KPIs
- `server/domain/` - allocation (L1), indentParse (CSV), timing (city/product cut-offs), time (IST)
- `server/http/routes.js` - REST routes with role checks, CSV exports
- `client/src/vendor/`, `client/src/staff/` - supplier app, staff console
- `test/` - node:test unit + end-to-end (JSON + in-memory MongoDB)

## Commands (verified 2026-12-04)
- Install + build client: `npm run build` (works with NODE_ENV=production)
- Deploy: Render Blueprint `render.yaml` (main branch); TRUST_PROXY must match proxy hops (check /api/health client_ip)
- Run: `npm start` (reads .env)
- Test: `npm test` (set SKIP_MONGO_TEST=1 to skip the MongoDB variant)
- Browser test (T-022): `npm --prefix client run build` then `npm run test:browser` (Playwright; Edge on Windows)
- Load test (T-031): `npm run test:load` (~6 min, not in CI): 300 suppliers, 3 cities, kill -9 mid-night, 05:00 cut-off; prints PASS/FAIL per NFR
- CI: `.github/workflows/test.yml` runs npm test + client build on every push/PR; Render set to deploy main only when it passes (dashboard confirmed 2026-12-18; red-commit proof waived, check on first real red commit, T-021)

## Constraints & conventions
- Run exactly one server instance (in-memory queue and login rate limit; see README).
- Supplier identity only from the JWT, never the request body.
- Tests name the requirement they prove: `FR-## AC#`; `test/trace.test.js` fails `npm test` when a PRD requirement or AC has no test naming it (T-023).

## Specs
- Night runbook (draft, T-035): `.project/RUNBOOK.md`
- BRD: `.project/specs/BRD.md`  PRD: `.project/specs/PRD.md` (FR-25..FR-30 added 2026-12-07)  Gap analysis: `GAP_ANALYSIS.md`
