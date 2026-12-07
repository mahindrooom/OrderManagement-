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
