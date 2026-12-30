// Role-shaped read models. This is the security boundary for BR-02: a supplier view is built
// field-by-field from scratch, so no competitor rate, quantity or name can leak through the
// API or the socket (the old build broadcast the full indent with every bid to everyone).
import { compositeRating, round2, round3, splitAwards } from '../domain/allocation.js';
import { aboveTarget } from './engine.js';

const pct = (a, b) => (b > 0 ? round2((a / b) * 100) : 0);

/** FR-37: the city a board shows (asked-for city if the user works in it, else their first) + the city switcher. */
function cityScope(engine, user, city) {
  const mine = engine.userCities(user);
  const shown = mine.find((c) => c.toLowerCase() === String(city || '').toLowerCase()) || mine.find((c) => engine.activeIndent(c)) || mine[0];
  const picked = user.role === 'VENDOR' ? engine.vendor(user.vendor_id)?.cities : user.cities;
  return {
    city: shown,
    my_cities: mine.map((c) => ({ name: c, indent: engine.activeIndent(c)?.number || null })),
    all_cities: engine.settings().cities.map((c) => c.name),
    needs_cities: user.role !== 'ADMIN' && (!picked?.length || !mine.length), // FR-40 AC5 (D-013): picked city removed from Settings
  };
}

// ------------------------------------------------------------------ staff
export function staffBoard(engine, user, city) {
  const scope = cityScope(engine, user, city);
  const indent = scope.city ? engine.activeIndent(scope.city) : null; // FR-40 AC3
  const s = engine.settings();
  const mine = engine.userCities(user);
  if (!indent) return { ...scope, indent: null, settings: publicSettings(s, mine), server_time: engine.iso() };
  const vendorsById = new Map(engine.vendors().map((v) => [v.id, v]));
  const contacts = new Map(); // FR-33: suppliers who carry at least one line, for direct WhatsApp
  const carriersOf = engine.catalogLookup(indent.city); // T-031
  const items = indent.items.map((item) => {
    const d = engine.deriveItem(indent, item);
    const carriers = carriersOf(item);
    for (const v of carriers) contacts.set(v.id, { id: v.id, name: v.name, phone: v.phone || '' });
    const provisional = new Map(d.lines.map((l) => [l.quote.id, l]));
    const quotes = item.quotes
      .map((q) => ({
        id: q.id,
        vendor_id: q.vendor_id,
        vendor_name: vendorsById.get(q.vendor_id)?.name || q.vendor_name,
        rating: engine.ratingOf(q.vendor_id),
        rate: q.rate,
        qty: q.qty,
        status: q.status,
        withdrawn_reason: q.withdrawn_reason,
        revisions: q.revisions,
        updated_at: q.updated_at,
        above_target: aboveTarget(item, q.rate),
        rank: provisional.get(q.id)?.rank ?? null,
        provisional_qty: provisional.get(q.id)?.award_qty ?? null,
        result: q.result ?? null,
        awarded_qty: q.awarded_qty ?? null,
      }))
      .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || a.rate - b.rate);
    const active = item.quotes.filter((q) => q.status === 'ACTIVE');
    return {
      sku_code: item.sku_code,
      item_name: item.item_name,
      category: item.category,
      unit: item.unit,
      mandi_spec: item.mandi_spec,
      required_qty: item.required_qty,
      target_rate: item.target_rate,
      matched: item.matched,
      close_time_ist: item.close_time_ist,
      closes_at: item.closes_at,
      locked_at: item.locked_at,
      lock_delay_seconds: item.lock_delay_seconds ?? null,
      arrival_cutoff_ist: item.arrival_cutoff_ist,
      arrival_cutoff_at: item.arrival_cutoff_at,
      timing_source: item.timing_source,
      phase: d.phase,
      status: d.status,
      allocated_qty: d.allocated,
      remaining_qty: d.remaining,
      avg_rate: d.avg_rate,
      cost: d.cost,
      best_rate: active.length ? Math.min(...active.map((q) => q.rate)) : null,
      quote_count: active.length,
      catalogue_vendor_count: carriers.length,
      catalogue_vendor_ids: carriers.map((v) => v.id),
      components: item.components,
      quotes,
      awards: (() => {
        const split = splitAwards(item.components, item.awards);
        return item.awards.map((a) => ({ ...a, net_qty: round3(a.qty - a.released_qty), above_target: aboveTarget(item, a.rate), split: split.get(a.id) }));
      })(),
      prelock_releases: item.prelock_releases.map((r) => ({ ...r, vendor_name: vendorsById.get(r.vendor_id)?.name || r.vendor_name })),
      round2: {
        status: item.round2.status,
        opened_at: item.round2.opened_at,
        applications: [...item.round2.applications].sort((a, b) => a.received_at.localeCompare(b.received_at) || a.seq - b.seq),
        queue_head: engine.pendingQueue(item)[0]?.id ?? null,
      },
    };
  });
  return {
    ...scope,
    indent: indentMeta(indent),
    items,
    vendor_contacts: [...contacts.values()],
    no_vendor_code: [...new Set(indent.items.flatMap((i) => i.awards.filter((a) => a.qty - a.released_qty > 0 && !vendorsById.get(a.vendor_id)?.vendor_code).map((a) => vendorsById.get(a.vendor_id)?.name || a.vendor_name)))], // FR-53 AC2
    summary: summarise(engine, indent),
    kpis: indentKpis(engine, indent),
    settings: publicSettings(s, mine),
    server_time: engine.iso(),
  };
}

function indentMeta(indent) {
  return {
    id: indent.id,
    number: indent.number,
    title: indent.title,
    city: indent.city,
    business_date: indent.business_date,
    status: indent.status,
    cancel_reason: indent.cancel_reason,
    closed_by: indent.closed_by,
    round2_final: indent.round2_final || null, // FR-50 AC3
    created_at: indent.created_at,
    created_by: indent.created_by,
    delivery: indent.delivery,
    window: indent.window,
    lock_snapshot: indent.lock_snapshot,
  };
}

/** FR-45 AC2: `cities` limits the city settings to the ones the user works in. */
export function publicSettings(s, cities) {
  const keep = cities && new Set(cities.map((c) => c.toLowerCase()));
  return {
    close_time_ist: s.close_time_ist,
    cities: keep ? s.cities.filter((c) => keep.has(c.name.toLowerCase())) : s.cities,
    arrival_cutoff_ist: s.arrival_cutoff_ist,
    max_over_target_pct: s.max_over_target_pct,
    rating_weights: s.rating_weights,
    auto_round2_on_gap: s.auto_round2_on_gap,
    release_reasons: s.release_reasons,
  };
}

export function summarise(engine, indent) {
  let required = 0;
  let allocated = 0;
  let cost = 0;
  let targetCost = 0;
  let costWithTarget = 0;
  const counts = {};
  for (const item of indent.items) {
    const d = engine.deriveItem(indent, item);
    required += item.required_qty;
    allocated += d.allocated;
    cost += d.cost;
    if (item.target_rate !== null && item.target_rate !== undefined) {
      targetCost += d.allocated * item.target_rate;
      costWithTarget += d.cost;
    }
    counts[d.status] = (counts[d.status] || 0) + 1;
  }
  return {
    skus: indent.items.length,
    required_qty: round3(required),
    allocated_qty: round3(allocated),
    remaining_qty: round3(required - allocated),
    fill_rate_pct: pct(allocated, required),
    cost: round2(cost),
    cost_vs_target_pct: targetCost ? pct(costWithTarget, targetCost) : null,
    status_counts: counts,
  };
}

/** KPIs from BRD/PRD (computed per indent). */
export function indentKpis(engine, indent) {
  const lockedAt = indent.items.some((i) => i.locked_at);
  let released = 0;
  let recovered = 0;
  const reSourceMinutes = [];
  let prelockReleased = 0;
  for (const item of indent.items) {
    prelockReleased += item.prelock_releases.reduce((n, r) => n + r.qty, 0);
    const rel = item.awards.flatMap((a) => a.releases.map((r) => ({ ...r })));
    const relQty = rel.reduce((n, r) => n + r.qty, 0);
    const r2 = item.awards.filter((a) => a.source === 'ROUND2');
    const r2Qty = r2.reduce((n, a) => n + (a.qty - a.released_qty), 0);
    released += relQty;
    recovered += Math.min(relQty, r2Qty);
    for (const r of rel) {
      const next = r2.filter((a) => a.awarded_at >= r.at).sort((a, b) => a.awarded_at.localeCompare(b.awarded_at))[0];
      if (next) reSourceMinutes.push((Date.parse(next.awarded_at) - Date.parse(r.at)) / 60000);
    }
  }
  const catalogueVendors = new Set();
  const quotingVendors = new Set();
  const carriersOf = engine.catalogLookup(indent.city); // T-031
  for (const item of indent.items) {
    if (!item.matched) continue;
    for (const v of carriersOf(item)) catalogueVendors.add(v.id);
    for (const q of item.quotes) quotingVendors.add(q.vendor_id);
  }
  const sum = summarise(engine, indent);
  return {
    fill_rate_at_lock_pct: indent.lock_snapshot?.fill_rate_pct ?? null,
    final_fill_rate_pct: lockedAt ? sum.fill_rate_pct : null,
    released_qty_after_lock: round3(released),
    released_qty_before_lock: round3(prelockReleased),
    shortfall_recovery_pct: released ? pct(recovered, released) : null,
    avg_minutes_to_resource: reSourceMinutes.length ? round2(reSourceMinutes.reduce((a, b) => a + b, 0) / reSourceMinutes.length) : null,
    procured_vs_target_pct: sum.cost_vs_target_pct,
    vendor_participation_pct: catalogueVendors.size ? pct([...quotingVendors].filter((v) => catalogueVendors.has(v)).length, catalogueVendors.size) : null,
    vendors_quoting: quotingVendors.size,
    vendors_with_catalogue_match: catalogueVendors.size,
  };
}

// ------------------------------------------------------------------ supplier
export function vendorBoard(engine, user, city) {
  const vendor = engine.vendor(user.vendor_id);
  const scope = cityScope(engine, user, city);
  const indent = scope.city ? engine.activeIndent(scope.city) : null; // T-032: no city -> no other city's indent
  const s = engine.settings();
  const base = {
    ...scope,
    vendor: vendorProfile(engine, vendor),
    release_reasons: s.release_reasons,
    rate_cap_pct: s.max_over_target_pct,
    server_time: engine.iso(),
  };
  if (!indent || !vendor) return { ...base, indent: null, items: [] };
  const items = indent.items
    .filter((item) => engine.vendorSeesItem(vendor, item, indent))
    .map((item) => {
      const d = engine.deriveItem(indent, item);
      const mine = item.quotes.find((q) => q.vendor_id === vendor.id);
      const myAwards = item.awards.filter((a) => a.vendor_id === vendor.id);
      const myApps = item.round2.applications.filter((a) => a.vendor_id === vendor.id);
      const queue = engine.pendingQueue(item);
      const open = d.phase !== 'AWARDED'; // FR-41 AC1: before cut-off nothing derived from rivals' quotes
      return {
        sku_code: item.sku_code,
        item_name: item.item_name,
        category: item.category,
        unit: item.unit,
        mandi_spec: item.mandi_spec,
        required_qty: item.required_qty,
        target_rate: item.target_rate,
        closes_at: item.closes_at,
        locked_at: item.locked_at,
        arrival_cutoff_ist: item.arrival_cutoff_ist,
        arrival_cutoff_at: item.arrival_cutoff_at,
        in_catalogue: engine.carries(vendor, item),
        // After cut-off only: the gap Sourcing re-offers in Round 2. Never another supplier's rate, quantity or name.
        remaining_qty: open ? null : d.remaining,
        covered: open ? null : d.remaining <= 0,
        phase: d.phase,
        my_quote: mine
          ? { rate: mine.rate, qty: mine.qty, status: mine.status, updated_at: mine.updated_at, result: mine.result ?? null, withdrawn_reason: mine.withdrawn_reason }
          : null,
        my_awards: myAwards.map((a) => ({ id: a.id, qty: a.qty, rate: a.rate, source: a.source, released_qty: a.released_qty, net_qty: round3(a.qty - a.released_qty), releases: a.releases, awarded_at: a.awarded_at })),
        round2: {
          status: item.round2.status,
          my_applications: myApps.map((a) => ({
            id: a.id,
            qty: a.qty,
            rate: a.rate,
            status: a.status,
            received_at: a.received_at,
            accepted_qty: a.accepted_qty,
            note: a.note,
            position: a.status === 'PENDING' ? queue.findIndex((x) => x.id === a.id) + 1 : null,
          })),
        },
      };
    });
  return {
    ...base,
    indent: { id: indent.id, number: indent.number, city: indent.city, business_date: indent.business_date, window: { status: indent.window.status, opens_at: indent.window.opens_at, next_close_at: indent.window.next_close_at, closes_at: indent.window.closes_at, locked_at: indent.window.locked_at }, delivery: indent.delivery },
    items,
  };
}

export function vendorProfile(engine, vendor) {
  if (!vendor) return null;
  return {
    id: vendor.id,
    name: vendor.name,
    email: vendor.email,
    phone: vendor.phone,
    supplied_skus: vendor.supplied_skus,
    cities: vendor.cities || [],
    active: vendor.active !== false,
  };
}

/** Orders for one supplier across every indent (FR-19: real history, not sample data). */
export function vendorHistory(engine, vendorId) {
  const out = [];
  for (const indent of engine.indentsNewestFirst()) {
    for (const item of indent.items) {
      for (const a of item.awards.filter((x) => x.vendor_id === vendorId)) {
        const net = round3(a.qty - a.released_qty);
        out.push({
          indent_id: indent.id,
          indent_number: indent.number,
          business_date: indent.business_date,
          indent_status: indent.status,
          sku_code: item.sku_code,
          item_name: item.item_name,
          unit: item.unit,
          awarded_qty: a.qty,
          released_qty: a.released_qty,
          committed_qty: net,
          rate: a.rate,
          amount: round2(net * a.rate),
          source: a.source,
          awarded_at: a.awarded_at,
          delivery_hub: indent.delivery?.hub,
          arrival_cutoff_ist: item.arrival_cutoff_ist || indent.delivery?.arrival_cutoff_ist,
          city: indent.city,
        });
      }
    }
  }
  return out;
}

/** Directory row: manual 4-pillar rating + an objective "commitment kept" record from awards/releases. */
export function vendorDirectory(engine) {
  const w = engine.settings().rating_weights;
  const stats = new Map();
  for (const indent of engine.store.all('indents')) {
    for (const item of indent.items) {
      for (const a of item.awards) {
        const s = stats.get(a.vendor_id) || { awarded: 0, released: 0, orders: 0, releases: 0 };
        s.awarded += a.qty;
        s.released += a.released_qty;
        s.orders += 1;
        s.releases += a.releases.length;
        stats.set(a.vendor_id, s);
      }
      for (const r of item.prelock_releases) {
        const s = stats.get(r.vendor_id) || { awarded: 0, released: 0, orders: 0, releases: 0 };
        s.releases += 1;
        stats.set(r.vendor_id, s);
      }
    }
  }
  return engine.vendors().map((v) => {
    const s = stats.get(v.id) || { awarded: 0, released: 0, orders: 0, releases: 0 };
    return {
      ...v,
      composite_rating: compositeRating(v.ratings, w),
      stats: {
        orders: s.orders,
        awarded_qty: round3(s.awarded),
        released_qty: round3(s.released),
        release_events: s.releases,
        commitment_kept_pct: s.awarded ? pct(s.awarded - s.released, s.awarded) : null,
      },
    };
  });
}

export function indentHistory(engine, user) {
  return engine.indentsNewestFirst().filter((indent) => engine.canManageCity(user, indent.city)).map((indent) => ({
    ...indentMeta(indent),
    summary: summarise(engine, indent),
    kpis: indentKpis(engine, indent),
  }));
}
