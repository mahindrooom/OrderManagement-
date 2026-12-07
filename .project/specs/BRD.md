# Order Management — Business Requirements Document (BRD)
Nov 26, 2026 · @Jatin Rana
## Executive summary
Pluckk needs a supplier bidding and allocation system for its nightly mandi procurement, so that late vendor drop-outs no longer cut the morning fill rate. The proposed system collects competing quotes overnight, awards at the lowest cost at 5:00 AM, and re-sources any gap before the PO is issued.
Business context. Every night around 12:30 AM Pluckk generates an indent of fruit and vegetable SKUs and quantities. Sourcing splits it across mandi suppliers, who buy at the market early morning and deliver to the DC. Suppliers often agree at night (e.g. 100 kg potato), then message at about 5:00 AM that they can supply only 70 kg or nothing. The message is missed while the team sleeps, the gap is not re-sourced, and fill rate suffers — across many SKUs, every day.
A working prototype already exists (Node.js/React, hosted on Render, repo mahindrooom/Order_Management-). This BRD states the business need and rules it must meet before a production pilot; the PRD covers product detail.
## Objectives, scope and stakeholders
Business objectives
- Raise daily indent fill rate by catching and re-sourcing every supplier shortfall before the morning PO.
- Lower procurement cost per kg by making suppliers compete on price for each SKU.
- Remove dependence on someone watching WhatsApp between midnight and 6:00 AM.
- Build a supplier performance record (quality, price, fill rate, delivery time) that informs future awards.
- Give Sourcing one auditable record of who quoted what, who was awarded, and who backed out.
In scope
- Nightly indent intake and matching to the SKU Master.
- Supplier catalogues and catalogue-based distribution of demand.
- Overnight bidding window to 5:00 AM IST, lowest-price award with rating tie-break.
- Shortfall reporting at any hour, alerts and re-sourcing (Round 2, Fastest Finger First).
- Supplier directory, ratings, and morning PO export.
- Supplier access on mobile (installable web app, push and WhatsApp alerts).
Out of scope (this phase)
- Supplier payments and invoices, GRN at the DC, quality rejection handling.
- Automatic indent generation (the indent is still produced by the existing system and uploaded).
Stakeholders
| Stakeholder | Interest | Role in project |
| Sourcing / Procurement team | Fill rate, cost, fewer night calls | Primary user; uploads indent, closes gaps |
| Admin (Om Mahindroo) | Control of master data, ratings and rules | Product owner; approves rules |
| Mandi suppliers / vendors | Fair, clear demand; quick confirmation of award | External user |
| DC / Warehouse operations | Accurate morning PO and arrival times | Consumer of PO |
| Category / Supply chain leadership | Fill rate and procurement cost KPIs | Sponsor; signs off |
| Tech / Data (Jatin) | Hosting, data, integrations, reporting | Builds and maintains |
| Finance | Rates paid vs target, vendor settlement | Consulted |
## Current state vs future state
| Step | Today (WhatsApp / manual) | Future (procurement engine) |
| Indent distribution | Sourcing splits the 12:30 AM indent by hand and messages each supplier | Upload once; each supplier sees only the SKUs in their catalogue |
| Supplier commitment | Verbal/text "yes" with a quantity; no price competition | Each supplier quotes rate and quantity; can revise until 5:00 AM |
| Award | Fixed by whoever said yes first | Automatic at 5:00 AM: lowest rate first, rating breaks ties |
| Over-buying | Suppliers do not know when an SKU is covered | Covered SKUs close on every screen; remaining qty shown live |
| 5:00 AM drop-out | Message unseen; gap never re-sourced | Instant alert to Sourcing; quantity re-opened to other suppliers |
| Gap closing | Phone calls after the team wakes up | Round 2 queue ordered by arrival; Sourcing accepts or rejects |
| PO | Built manually from chats | One-click CSV with awarded suppliers and rates |
| Supplier performance | Anecdotal | 4-pillar rating per supplier on record |
## Business requirements
| ID | Requirement | Priority | PRD ref |
| BR-01 | Only Pluckk staff can upload indents, award stock and export POs; suppliers get a restricted view | Must | FR-01, FR-03 |
| BR-02 | A supplier sees only demand for what they supply, never another supplier's price or quantity | Must | FR-07, FR-08 |
| BR-03 | Suppliers can submit and change quotes until a fixed cut-off (5:00 AM IST), then quotes are locked | Must | FR-09, FR-10 |
| BR-04 | Stock is awarded at the lowest total cost to Pluckk for each SKU | Must | FR-11 |
| BR-05 | When prices tie, the better-rated supplier wins (quality, price, fill rate, delivery time) | Must | FR-11, FR-13 |
| BR-06 | Any supplier release or shortfall, at any hour, is alerted to Sourcing immediately and re-offered to other suppliers | Must | FR-14, FR-15 |
| BR-07 | After the cut-off, Sourcing can re-offer unfilled quantity and pick from applicants in order of arrival | Must | FR-16, FR-17 |
| BR-08 | Suppliers get alerts on their phone even when the app is closed | Must | FR-20, FR-21 |
| BR-09 | All data (catalogues, quotes, awards, logs) survives refresh, restarts and redeploys | Must | Data / NFR |
| BR-10 | Sourcing has a full supplier list with contacts, catalogue and ratings, and can onboard suppliers | Should | FR-22 |
| BR-11 | Morning PO is exportable for DC receiving | Must | FR-23 |
| BR-12 | Suppliers see their awarded orders and past order history | Should | FR-18, FR-19 |
| BR-13 | Every quote, award, release and decision is auditable | Must | NFR Audit |
## Business rules, KPIs and benefits
Business rules
- Admin access is a fixed list of named emails; any other @pluckk.in or @pluckk.co.in email is Sourcing; every other email is a Supplier.
- The bidding window runs from indent upload to 5:00 AM IST. After 5:00 AM no quote can be added or changed.
- Award order per SKU: lowest quoted rate first; equal rates → higher composite rating; still equal → earlier quote. Award each supplier up to their quoted quantity until the requirement is met.
- Worked example (from the brief): need 100 kg potato, target ₹25/kg. V1 quotes ₹27 × 50 kg, V3 ₹28 × 100 kg, V2 ₹29 × 100 kg. Result: V1 gets 50 kg, V3 gets 50 kg, V2 gets 0.
- Composite rating = average of Quality, Price, Fill rate and Delivery time, each on a 5-point scale, set by Admin.
- A supplier may release all or part of an award at any time, with a reason. Released quantity returns to the pool and triggers an alert.
- Round 2 applications are ranked strictly by arrival time; Sourcing must accept or reject each. Rejection passes the slot to the next applicant.
- Suppliers see Pluckk's target rate but never competitors' quotes.
KPIs (baselines to be measured from the current WhatsApp process before pilot)
| KPI | Measure |
| Indent fill rate | Fulfilled qty ÷ indent qty, daily, by SKU and DC |
| Late drop-out recovery | Share of released qty re-awarded before PO cut-off |
| Procurement cost vs target | Qty-weighted procured rate ÷ target rate |
| Supplier reliability | Delivered qty ÷ awarded qty, per supplier |
| Sourcing effort | Manual calls/messages per night (survey or log) |
Expected benefits
- Fewer unfilled SKUs each morning, because gaps are visible and re-offered the moment they appear.
- Lower average buy price through open price competition per SKU.
- Less over-buying: suppliers stop purchasing once an SKU is covered.
- Sourcing no longer needs to monitor messages through the night.
- A data trail to rate suppliers and negotiate on facts.
## Assumptions, constraints, risks and sign-off
Assumptions
- Suppliers have a smartphone with data and will keep the app or link open overnight.
- The indent can be exported nightly as CSV/JSON with SKU code and quantity.
- SKU codes in the indent match the SKU Master.
- One DC and one indent per night in the pilot.
Constraints
- Low running cost was a stated goal (free stack); production still needs a paid always-on host and MongoDB Atlas, because the free host sleeps and its disk resets.
- The 5:00 AM cut-off is fixed by mandi timing; anything after it must be closed manually by Sourcing.
Risks
| Risk | Impact | Mitigation |
| Login is email-only with no verification | Anyone typing a @pluckk.in address gets Sourcing rights; anyone can pose as a supplier | Add OTP before pilot (Must) |
| Free hosting sleeps / cold-starts 30–50 s, local data resets | Missed quotes, lost awards at 5:00 AM | Always-on plan + MongoDB Atlas |
| Lowest price wins even far above target | Cost overruns on scarce days | Rate ceiling or Sourcing approval above target (open decision) |
| Supplier adoption is low | Too few quotes, little price competition | Onboard top suppliers first; keep WhatsApp alert link |
| Push alerts blocked by phone settings or in-app browsers | Suppliers miss Round 2 | WhatsApp broadcast as backup; install-as-app guidance |
| Ratings entered by hand | Biased or stale tie-breaks | Derive from GRN, delivered qty and arrival time (later phase) |
| Suppliers release awards freely | Fill rate still drops late | Track releases in fill-rate rating; agree a penalty policy |
Dependencies
- Nightly indent export from the existing system.
- SKU Master kept current by Admin.
- Hosting and database budget approval.
Sign-off
| Role | Name | Decision | Date |
| Product owner | Om Mahindroo |  |  |
| Sourcing lead |  |  |  |
| Supply chain sponsor |  |  |  |
| Tech | Jatin |  |  |