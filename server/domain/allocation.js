// L1 allocation engine (pure functions, unit-tested in test/allocation.test.js).
//
// BRD award rule per SKU:
//   1. lowest quoted rate first
//   2. equal rate  -> higher composite rating
//   3. still equal -> earlier quote (time the *rate* was last set, so editing only the
//      quantity does not lose your place, but changing price does)
//   Award each supplier up to their quoted quantity until the requirement is met.

export const round3 = (n) => Math.round(n * 1000) / 1000;
export const round2 = (n) => Math.round(n * 100) / 100;

export const DEFAULT_WEIGHTS = { quality: 1, price: 1, fill_rate: 1, delivery_time: 1 };
const PILLARS = ['quality', 'price', 'fill_rate', 'delivery_time'];

/** Weighted average of the four 1-5 pillars. Equal weights = the BRD's simple average. */
export function compositeRating(ratings, weights = DEFAULT_WEIGHTS) {
  if (!ratings) return 0;
  let num = 0;
  let den = 0;
  for (const p of PILLARS) {
    const w = Number(weights?.[p] ?? 1);
    const v = Number(ratings[p]);
    if (!Number.isFinite(v) || w <= 0) continue;
    num += v * w;
    den += w;
  }
  return den ? round2(num / den) : 0;
}

/** Order quotes by the award rule. Returns a new array. */
export function rankQuotes(quotes, ratingOf) {
  return [...quotes].sort((a, b) => {
    if (a.rate !== b.rate) return a.rate - b.rate;
    const ra = ratingOf(a.vendor_id);
    const rb = ratingOf(b.vendor_id);
    if (ra !== rb) return rb - ra;
    return String(a.rank_time).localeCompare(String(b.rank_time));
  });
}

/**
 * Greedy least-cost allocation.
 * @returns {{ lines: Array<{quote, rank, award_qty}>, allocated: number, remaining: number, cost: number }}
 */
export function allocate(requiredQty, quotes, ratingOf) {
  const ranked = rankQuotes(
    quotes.filter((q) => q.status === 'ACTIVE' && q.qty > 0),
    ratingOf,
  );
  let remaining = requiredQty;
  let cost = 0;
  const lines = ranked.map((quote, i) => {
    const award_qty = round3(Math.max(0, Math.min(quote.qty, remaining)));
    remaining = round3(remaining - award_qty);
    cost += award_qty * quote.rate;
    return { quote, rank: i + 1, award_qty };
  });
  return { lines, allocated: round3(requiredQty - remaining), remaining, cost: round2(cost) };
}

/**
 * FR-28 / D-002: split each award's net quantity back to a merged line's SKU codes,
 * smallest requirement first (ties: file order), awards taken in award order.
 * @returns Map awardId -> [{ sku_code, qty }] (only qty > 0)
 */
export function splitAwards(components, awards) {
  const order = components.map((c, i) => ({ ...c, i, left: c.required_qty })).sort((a, b) => a.required_qty - b.required_qty || a.i - b.i);
  const out = new Map();
  for (const a of awards) {
    let q = round3(a.qty - a.released_qty);
    const parts = [];
    for (const c of order) {
      const take = round3(Math.min(q, c.left));
      if (take <= 0) continue;
      parts.push({ sku_code: c.sku_code, qty: take });
      c.left = round3(c.left - take);
      q = round3(q - take);
    }
    out.set(a.id, parts);
  }
  return out;
}
