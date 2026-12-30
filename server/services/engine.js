// Procurement engine: the only place that changes indents, quotes, awards and Round 2.
// Every mutation runs through one queue (no interleaving between two requests), persists
// before returning, writes an audit entry, and then publishes fresh role-filtered views.
// D-017: writes are awaited after the queue moves on (group commit); alerts and screen updates wait for the save.
//
// Each indent belongs to a city. Each line (SKU) has its own bidding cut-off and arrival time,
// resolved from Settings → Cities (city default, or a rule for that SKU / SKU prefix / category).
// A line is awarded (locked) at its own cut-off; the indent is fully locked when every line is.
import crypto from 'node:crypto';
import { allocate, compositeRating, DEFAULT_WEIGHTS, round2, round3 } from '../domain/allocation.js';
import { istDate, nextIstTime, parseHHMM, fmtIst } from '../domain/time.js';
import { resolveTiming, cityGap, cleanCities, findCity } from '../domain/timing.js';
import { groupKey, validatePriceRows } from '../domain/indentParse.js';

export class AppError extends Error {
  constructor(status, message, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}
const bad = (msg) => new AppError(400, msg);
const forbidden = (msg = 'Not allowed') => new AppError(403, msg);
const notFound = (msg = 'Not found') => new AppError(404, msg);
const conflict = (msg) => new AppError(409, msg);

export const newId = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

export const DEFAULT_SETTINGS = {
  id: 'settings',
  // Global fallbacks (used when a city has no value)
  close_time_ist: '05:00',
  arrival_cutoff_ist: '08:30',
  // Pune and Bangalore added 2026-12-08 (owner); their delivery hubs are set in Settings (no indent before that, D-021).
  cities: [
    { name: 'Mumbai', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: 'Turbhe APMC Gate 2, Navi Mumbai', rules: [] },
    { name: 'Pune', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: '', rules: [] },
    { name: 'Bangalore', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: '', rules: [] },
  ],
  max_over_target_pct: null, // null = no cap; quotes above target are flagged only
  rating_weights: { ...DEFAULT_WEIGHTS },
  auto_round2_on_gap: true, // open Round 2 automatically at cut-off / on post-cut-off release
  release_reasons: ['Mandi arrival short', 'Quality not as per spec', 'Rate moved up at mandi', 'Vehicle / transport issue', 'Other'],
};

const SYSTEM = { id: 'system', email: 'system', role: 'SYSTEM', name: 'System clock' };
export const hasTarget = (item) => item.target_rate !== null && item.target_rate !== undefined;
export const aboveTarget = (item, rate) => hasTarget(item) && rate > item.target_rate;
const tgt = (item) => (hasTarget(item) ? ` Target ₹${item.target_rate}/${item.unit}.` : '');

class Queue {
  constructor() {
    this.tail = Promise.resolve();
  }
  run(fn) {
    const p = this.tail.then(fn, fn);
    this.tail = p.catch(() => {});
    return p;
  }
}

export class Engine {
  constructor({ store, notifier, clock = () => Date.now(), log = console }) {
    this.store = store;
    this.notifier = notifier;
    this.clock = clock;
    this.log = log;
    this.queue = new Queue();
    this.listeners = new Set();
    this.r2seq = 0;
  }

  /** Bring indents saved by an earlier version (one window per indent) up to per-line timing. */
  async migrate() {
    for (const indent of this.store.all('indents')) {
      for (const i of indent.items) i.components ||= [{ sku_code: i.sku_code, required_qty: i.required_qty, target_rate: i.target_rate ?? null }];
      if (indent.items.every((i) => i.closes_at)) continue;
      const w = indent.window || {};
      for (const i of indent.items) {
        i.closes_at ||= w.closes_at;
        i.close_time_ist ||= null;
        i.locked_at ??= w.status === 'LOCKED' ? w.locked_at : null;
        i.lock_source ??= w.status === 'LOCKED' ? w.lock_source : null;
        i.arrival_cutoff_ist ||= indent.delivery?.arrival_cutoff_ist;
        i.arrival_cutoff_at ||= indent.delivery?.arrival_cutoff_at;
        i.timing_source ||= 'Migrated';
      }
      indent.city ||= this.settings().cities?.[0]?.name || 'Mumbai';
      this._syncWindow(indent);
      await this.store.put('indents', indent);
    }
    await this._canonCities();
  }

  /** Stored city names follow Settings' spelling, so renaming "mumbai" to "Mumbai" keeps every link. */
  async _canonCities() {
    const names = this.settings().cities.map((c) => c.name);
    const canon = (c) => names.find((n) => n.toLowerCase() === String(c).toLowerCase()) || c;
    const fixList = (l) => (Array.isArray(l) && l.some((c) => canon(c) !== c) ? l.map(canon) : null);
    for (const kind of ['vendors', 'users', 'applications'])
      for (const d of this.store.all(kind)) {
        const fixed = fixList(d.cities);
        if (fixed) await this.store.put(kind, { ...d, cities: fixed });
      }
    for (const i of this.store.all('indents')) if (i.city && canon(i.city) !== i.city) await this.store.put('indents', { ...i, city: canon(i.city) });
  }

  // ------------------------------------------------------------------ basics
  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  _changed(scope) {
    for (const fn of this.listeners) {
      try {
        fn(scope);
      } catch (e) {
        this.log.error('[engine] listener failed', e);
      }
    }
  }
  now() {
    return this.clock();
  }
  iso(ms = this.now()) {
    return new Date(ms).toISOString();
  }
  settings() {
    const s = { ...DEFAULT_SETTINGS, ...(this.store.get('meta', 'settings') || {}) };
    if (!Array.isArray(s.cities) || !s.cities.length) s.cities = DEFAULT_SETTINGS.cities;
    return s;
  }
  vendors() {
    return this.store.all('vendors');
  }
  vendor(id) {
    return this.store.get('vendors', id);
  }
  /** FR-52: the city's current daily price list ({ city, uploaded_at, uploaded_by, rows }) or null. */
  cityPrices(city) {
    return this.store.get('meta', `prices:${String(city || '').toLowerCase()}`) || null;
  }
  setPrices(actor, { city, rows }) {
    return this.mutate(async () => {
      const name = this.priceCity(actor, city);
      const v = validatePriceRows(Array.isArray(rows) ? rows : [], this.skuMap());
      if (v.errors.length) throw bad(`Nothing saved. Fix these rows: ${v.errors.slice(0, 5).join('; ')}`);
      if (!v.rows.length) throw bad('The list has no prices to save');
      await this.store.put('meta', { id: `prices:${name.toLowerCase()}`, city: name, uploaded_at: this.iso(), uploaded_by: actor.email, rows: v.rows });
      await this.audit(actor, 'PRICES_UPDATED', { title: `Daily prices for ${name}: ${v.rows.length} product(s)`, city: name });
      return { saved: v.rows.length };
    });
  }
  /** FR-52 AC2: the city's name as set up, if this user works in it. */
  priceCity(actor, city) {
    const name = findCity(this.settings(), city)?.name;
    if (!name) throw bad('Choose a city');
    if (!this.canManageCity(actor, name)) throw forbidden(`You do not work in ${name}.`);
    return name;
  }
  skuMap() {
    return new Map(this.store.all('skus').map((s) => [s.sku_code, s]));
  }
  /** D-001: SKU code -> name+unit group key (memoised; reset whenever SKUs are written). */
  skuGroups() {
    this._groups ||= new Map(this.store.all('skus').map((s) => [s.sku_code, groupKey(s.item_name, s.unit)]));
    return this._groups;
  }
  /** FR-26: a supplier carries a line if any of its codes shares a name+unit group with their catalogue. */
  /** T-031: a supplier's catalogue groups, built once per supplier record and SKU master (both are replaced, never edited, on change). */
  _catalogue(vendor) {
    const g = this.skuGroups();
    let mine = this._carries?.get(vendor);
    if (mine?.g !== g) (this._carries ||= new WeakMap()).set(vendor, (mine = { g, set: new Set((vendor.supplied_skus || []).map((c) => g.get(c) || c)) }));
    return mine.set;
  }
  carries(vendor, item) {
    const g = this.skuGroups();
    const mine = this._catalogue(vendor);
    return (item.components || [item]).some((c) => mine.has(g.get(c.sku_code) || c.sku_code));
  }
  /** T-031: catalogVendorsFor(item, { city }) for every line of a board: one pass over suppliers, then a lookup per line (same order). */
  catalogLookup(city) {
    const g = this.skuGroups();
    const byGroup = new Map();
    const pos = new Map();
    for (const v of this.vendors()) {
      if (v.active === false || !this.vendorServesCity(v, city)) continue;
      pos.set(v, pos.size);
      for (const k of this._catalogue(v)) (byGroup.get(k) ?? byGroup.set(k, []).get(k)).push(v);
    }
    return (item) => [...new Set((item.components || [item]).flatMap((c) => byGroup.get(g.get(c.sku_code) || c.sku_code) || []))].sort((a, b) => pos.get(a) - pos.get(b));
  }
  ratingOf = (vendorId) => compositeRating(this.vendor(vendorId)?.ratings, this.settings().rating_weights);

  /** FR-37: one working indent per city (newest first). */
  activeIndents() {
    const open = this.store.all('indents').filter((i) => i.status !== 'CLOSED' && i.status !== 'CANCELLED');
    return open.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  /** The working indent of a city; without a city, the newest of any city. */
  activeIndent(city) {
    const c = String(city || '').toLowerCase();
    return this.activeIndents().find((i) => !c || i.city.toLowerCase() === c) || null;
  }
  /** FR-37: cities a user works in. Admin and an empty pick = every city (D-009). */
  userCities(user) {
    const all = this.settings().cities.map((c) => c.name);
    const mine = user.role === 'VENDOR' ? this.vendor(user.vendor_id)?.cities : user.cities;
    const picked = (mine || []).map((c) => String(c).toLowerCase());
    if (user.role === 'ADMIN' || (!picked.length && user.role === 'VENDOR')) return all;
    if (user.role === 'SOURCING') return all.filter((c) => c.toLowerCase() === picked[0]); // FR-40: one city, also for older multi-city picks
    return all.filter((c) => picked.includes(c.toLowerCase())); // FR-40 AC3: Sourcing with no city sees none
  }
  /** FR-40 AC4: staff act on a supplier/application of their own city; one with no city is open to all staff. */
  canManageVendorCity(user, cities) {
    return user.role === 'ADMIN' || !cities?.length || this.canManageCity(user, cities[0]);
  }
  _checkVendorCity(actor, cities) {
    if (actor.role !== 'VENDOR' && !this.canManageVendorCity(actor, cities)) throw forbidden(`You do not work in ${cities[0]}.`);
  }
  canManageCity(user, city) {
    return this.userCities(user).some((c) => c.toLowerCase() === String(city).toLowerCase());
  }
  indentsNewestFirst() {
    return this.store.all('indents').sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  /** city: the city an entry belongs to ('*' = every city, e.g. settings; none = Admin only). FR-42 AC1 */
  async audit(actor, type, { title, message, severity = 'info', indent, sku_code, data, city } = {}) {
    const cityKey = indent?.city || city;
    const entry = {
      id: newId('log'),
      at: this.iso(),
      type,
      severity,
      title,
      message: message || '',
      indent_id: indent?.id || null,
      city_key: cityKey ? String(cityKey).toLowerCase() : null,
      sku_code: sku_code || null,
      actor: { id: actor.id, email: actor.email, role: actor.role, name: actor.name, vendor_id: actor.vendor_id || null },
      data: data || null,
    };
    await this.store.appendAudit(entry);
    return entry;
  }

  /** A change. `fn` may narrow `scope` ({ city, vendors }) to the screens it touches (T-031); untouched = every screen. */
  mutate(fn) {
    const writes = []; // T-031 group commit: the next change starts while this one's writes are in flight
    return this.queue
      .run(() =>
        this.store.collect(writes, async () => {
          const scope = {};
          const result = await fn(scope);
          writes.after.push(() => this._changed(scope.city ? scope : null));
          return result;
        }),
      )
      .then(
        async (result) => {
          await Promise.all(writes); // saved before the caller answers (NFR Persistence)
          for (const fn of writes.after) {
            try {
              fn(); // alerts, pushes and screen updates: only once saved
            } catch (e) {
              this.log.error('[engine] after-save step failed', e);
            }
          }
          return result;
        },
        async (e) => {
          await Promise.allSettled(writes);
          throw e;
        },
      );
  }

  // ------------------------------------------------------------------ window state
  /** Recompute the indent-level window summary from its lines. */
  _syncWindow(indent) {
    const lines = indent.items;
    const open = lines.filter((i) => !i.locked_at);
    const closes = lines.map((i) => i.closes_at).filter(Boolean).sort();
    const prev = indent.window || {};
    indent.window = {
      ...prev,
      status: open.length === 0 ? 'LOCKED' : open.length === lines.length ? 'OPEN' : 'PARTLY_LOCKED',
      opens_at: prev.opens_at || indent.created_at,
      first_close_at: closes[0] || null,
      closes_at: closes.at(-1) || null,
      next_close_at: open.map((i) => i.closes_at).sort()[0] || null,
      locked_at: open.length === 0 ? lines.map((i) => i.locked_at).sort().at(-1) || null : null,
    };
    // Fill-rate snapshot at cut-off, aggregated over lines that have locked so far.
    const locked = lines.filter((i) => i.locked_at && i.lock_snapshot);
    if (locked.length) {
      const req = locked.reduce((n, i) => n + i.required_qty, 0);
      const alloc = locked.reduce((n, i) => n + i.lock_snapshot.allocated_qty, 0);
      indent.lock_snapshot = { lines_locked: locked.length, lines_total: lines.length, required_qty: round3(req), allocated_qty: round3(alloc), fill_rate_pct: req ? round2((alloc / req) * 100) : 0 };
    } else indent.lock_snapshot = null;
  }
  isLocked(indent) {
    return indent.items.every((i) => i.locked_at);
  }

  /** Line figures for its current phase. Before its cut-off they are provisional (live L1 preview). */
  deriveItem(indent, item) {
    if (!item.matched) {
      return { phase: 'PENDING_MASTER', allocated: 0, remaining: item.required_qty, status: 'PENDING_MASTER', lines: [], avg_rate: 0, cost: 0 };
    }
    if (!item.locked_at) {
      const a = allocate(item.required_qty, item.quotes, this.ratingOf);
      return {
        phase: 'PROVISIONAL',
        allocated: a.allocated,
        remaining: a.remaining,
        lines: a.lines,
        cost: a.cost,
        avg_rate: a.allocated ? round2(a.cost / a.allocated) : 0,
        status: a.remaining <= 0 ? 'COVERED' : a.allocated > 0 ? 'PARTIAL' : 'OPEN',
      };
    }
    let allocated = 0;
    let cost = 0;
    for (const aw of item.awards) {
      const net = round3(aw.qty - aw.released_qty);
      allocated += net;
      cost += net * aw.rate;
    }
    allocated = round3(allocated);
    const remaining = round3(Math.max(0, item.required_qty - allocated));
    return {
      phase: 'AWARDED',
      allocated,
      remaining,
      lines: [],
      cost: round2(cost),
      avg_rate: allocated ? round2(cost / allocated) : 0,
      status: remaining <= 0 ? 'FULFILLED' : allocated > 0 ? 'PARTIAL' : 'GAP',
    };
  }

  vendorServesCity(vendor, city) {
    return !vendor.cities?.length || !city || vendor.cities.some((c) => c.toLowerCase() === String(city).toLowerCase());
  }
  vendorSeesItem(vendor, item, indent) {
    if (!vendor) return false;
    const involved =
      item.quotes.some((q) => q.vendor_id === vendor.id) ||
      item.awards.some((a) => a.vendor_id === vendor.id) ||
      item.round2.applications.some((a) => a.vendor_id === vendor.id);
    if (involved) return true;
    return item.matched && this.carries(vendor, item) && this.vendorServesCity(vendor, indent?.city);
  }

  catalogVendorsFor(item, { except, city } = {}) {
    return this.vendors().filter((v) => v.active !== false && v.id !== except && this.carries(v, item) && this.vendorServesCity(v, city));
  }

  _item(indent, skuCode) {
    const item = indent.items.find((i) => i.sku_code === skuCode);
    if (!item) throw notFound(`SKU ${skuCode} is not in the current indent`);
    return item;
  }
  /** FR-37: the active indent an action names (indent_id); without one, only unambiguous if a single indent is active. */
  _requireIndent(actor, indentId) {
    const open = this.activeIndents();
    const indent = indentId ? open.find((i) => i.id === indentId) : open.length === 1 ? open[0] : null;
    if (!indent && indentId) throw conflict('That indent is no longer active. Refresh the page.');
    if (!indent) throw conflict(open.length ? 'Choose the city’s indent first.' : 'No active indent. Sourcing has not uploaded tonight’s indent yet.');
    if (actor && !this.canManageCity(actor, indent.city)) throw forbidden(`You do not work in ${indent.city}. Pick it under My cities first.`);
    return indent;
  }
  _rateCheck(item, rate) {
    const { max_over_target_pct: cap } = this.settings();
    if (cap !== null && cap !== undefined && hasTarget(item) && item.target_rate > 0) {
      const ceiling = round2(item.target_rate * (1 + Number(cap) / 100));
      if (rate > ceiling) throw bad(`Rate ₹${rate} is above the allowed ceiling ₹${ceiling} (target ₹${item.target_rate} + ${cap}%).`);
    }
  }
  _num(v, name, { min = 0, allowZero = false } = {}) {
    const n = Number(v);
    if (!Number.isFinite(n) || (allowZero ? n < min : n <= min)) throw bad(`${name} must be a positive number`);
    return n;
  }

  // ------------------------------------------------------------------ settings & master data
  updateSettings(actor, patch) {
    return this.mutate(async () => {
      const s = this.settings();
      const next = { ...s };
      if (patch.close_time_ist !== undefined) {
        if (!parseHHMM(patch.close_time_ist)) throw bad('close_time_ist must be HH:MM');
        next.close_time_ist = patch.close_time_ist;
      }
      if (patch.arrival_cutoff_ist !== undefined) {
        if (!parseHHMM(patch.arrival_cutoff_ist)) throw bad('arrival_cutoff_ist must be HH:MM');
        next.arrival_cutoff_ist = patch.arrival_cutoff_ist;
      }
      if (patch.cities !== undefined) {
        try {
          next.cities = cleanCities(patch.cities);
        } catch (e) {
          throw bad(e.message);
        }
        if (!next.cities.length) throw bad('Keep at least one city');
        // FR-45 AC3: a hub cannot be emptied; a city still waiting for one does not hold up the other settings.
        const emptied = next.cities.find((c) => cityGap(c) && findCity(s, c.name)?.delivery_hub);
        if (emptied) throw bad(cityGap(emptied));
      }
      const renamed = patch.cities !== undefined;
      if (patch.max_over_target_pct !== undefined) {
        const v = patch.max_over_target_pct;
        if (v === null || v === '') next.max_over_target_pct = null;
        else next.max_over_target_pct = this._num(v, 'max_over_target_pct', { allowZero: true });
      }
      if (patch.rating_weights) {
        const w = {};
        for (const k of Object.keys(DEFAULT_WEIGHTS)) w[k] = this._num(patch.rating_weights[k] ?? 1, `weight ${k}`, { allowZero: true });
        if (!Object.values(w).some((x) => x > 0)) throw bad('At least one rating weight must be above 0');
        next.rating_weights = w;
      }
      if (patch.auto_round2_on_gap !== undefined) next.auto_round2_on_gap = Boolean(patch.auto_round2_on_gap);
      await this.store.put('meta', next);
      if (renamed) await this._canonCities();
      await this.audit(actor, 'SETTINGS_UPDATED', { title: 'Settings updated', data: patch, city: '*' });
      return next;
    });
  }

  /** FR-45: Sourcing changes the times, hub and product rules of their own city; renaming, adding or removing cities and the global settings stay Admin-only. */
  updateCity(actor, name, body) {
    return this.mutate(async () => {
      const s = this.settings();
      const i = s.cities.findIndex((c) => c.name.toLowerCase() === String(name).toLowerCase());
      if (i < 0) throw notFound('City not found');
      const city = s.cities[i];
      if (!this.canManageCity(actor, city.name)) throw forbidden(`You do not work in ${city.name}.`);
      const pick = (k) => (body[k] !== undefined ? body[k] : city[k]);
      const edited = { name: city.name, close_time_ist: pick('close_time_ist'), arrival_cutoff_ist: pick('arrival_cutoff_ist'), delivery_hub: pick('delivery_hub'), rules: pick('rules') };
      let cities;
      try {
        cities = cleanCities(s.cities.map((c, j) => (j === i ? edited : c)));
      } catch (e) {
        throw bad(e.message);
      }
      if (cityGap(cities[i])) throw bad(cityGap(cities[i])); // FR-45 AC3
      await this.store.put('meta', { ...s, cities });
      await this.audit(actor, 'CITY_SETTINGS_UPDATED', { title: `${city.name} settings updated`, data: edited, city: city.name });
      return cities[i];
    });
  }

  upsertSku(actor, body) {
    return this.mutate(async () => {
      const code = String(body.sku_code || '').trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9_-]{1,40}$/.test(code)) throw bad('sku_code must be 2-40 letters, digits, - or _');
      const name = String(body.item_name || '').trim();
      if (!name) throw bad('item_name is required');
      const prev = this.store.get('skus', code);
      const sku = {
        ...(prev || {}),
        id: code,
        sku_code: code,
        item_name: name.slice(0, 120),
        category: String(body.category || prev?.category || 'Uncategorised').trim(),
        unit: String(body.unit || prev?.unit || 'kg').trim(),
        benchmark_rate: body.benchmark_rate === undefined || body.benchmark_rate === '' ? prev?.benchmark_rate ?? 0 : round2(this._num(body.benchmark_rate, 'benchmark_rate', { allowZero: true })),
        mandi_spec: String(body.mandi_spec ?? prev?.mandi_spec ?? '').slice(0, 300),
        active: body.active === undefined ? prev?.active ?? true : Boolean(body.active),
        updated_at: this.iso(),
      };
      await this.store.put('skus', sku);
      this._groups = null;
      // Keep tonight's lines (every city, FR-37) in step with the master (name/category/spec, and go live if unmatched).
      let touched = null;
      for (const indent of this.activeIndents()) {
        const line = indent.items.find((i) => i.components.some((c) => c.sku_code === code));
        if (!line || !sku.active) continue;
        Object.assign(line, { matched: line.components.every((c) => this.store.get('skus', c.sku_code)?.active !== false), category: sku.category, mandi_spec: sku.mandi_spec, ...(line.components.length === 1 ? { item_name: sku.item_name } : {}) });
        await this.store.put('indents', indent);
        touched ||= indent;
      }
      await this.audit(actor, prev ? 'SKU_UPDATED' : 'SKU_CREATED', { title: `${prev ? 'Updated' : 'Added'} SKU ${code}`, sku_code: code, indent: touched, data: sku, city: '*' });
      return sku;
    });
  }

  onboardVendor(actor, body) {
    return this.mutate(() => this._createVendor(actor, body));
  }
  async _createVendor(actor, body) {
    {
      const email = String(body.email || '').trim().toLowerCase();
      const name = String(body.name || '').trim();
      if (!name) throw bad('Supplier name is required');
      if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) throw bad('A valid email is required (used for login OTP)');
      if (this.store.find('vendors', (v) => v.email === email)) throw conflict('A supplier with this email already exists');
      const city = this._oneCity(body.cities).length ? this._oneCity(body.cities) : this._ownCity(actor);
      if (actor.role === 'SOURCING' && !city.length) throw forbidden('You have no city yet. Ask Admin to set your city.'); // FR-40 AC3
      this._checkVendorCity(actor, city);
      if (this.store.find('users', (u) => u.email === email && u.role !== 'VENDOR')) throw conflict('This email belongs to a Pluckk staff login');
      const skus = this.skuMap();
      const supplied = [...new Set((body.supplied_skus || []).map((s) => String(s).toUpperCase()))].filter((s) => skus.has(s));
      const vendor = {
        id: newId('v'),
        name: name.slice(0, 100),
        email,
        phone: String(body.phone || '').trim().slice(0, 20),
        vendor_code: String(body.vendor_code || '').trim().slice(0, 30), // FR-53
        cities: city,
        supplied_skus: supplied,
        ratings: { quality: 3, price: 3, fill_rate: 3, delivery_time: 3 },
        active: true,
        created_at: this.iso(),
        created_by: actor.email,
      };
      await this.store.put('vendors', vendor);
      await this.audit(actor, 'VENDOR_ONBOARDED', { title: `Onboarded supplier ${vendor.name}`, data: { id: vendor.id, email }, city: vendor.cities[0] });
      return vendor;
    }
  }

  // ------------------------------------------------------------------ FR-32 supplier applications (D-007)
  latestApplication(email) {
    return this.store.all('applications').filter((a) => a.email === email).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] || null;
  }

  submitApplication(email, googleSub, body) {
    return this.mutate(async () => {
      if (this.store.find('vendors', (v) => v.email === email)) throw conflict('This email is already a Pluckk supplier. Sign in again.');
      if (this.latestApplication(email)?.status === 'PENDING') throw conflict('Your application is already being reviewed.');
      const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
      const app = {
        id: newId('app'),
        email,
        google_sub: googleSub,
        name: text(body.name, 100),
        contact_person: text(body.contact_person, 100),
        phone: text(body.phone, 20),
        cities: this._oneCity(body.cities),
        supplies: text(body.supplies, 500),
        notes: text(body.notes, 500),
        vendor_form_submitted: body.vendor_form_submitted === true, // FR-34: applicant's word; finance checks Zoho
        status: 'PENDING',
        created_at: this.iso(),
        reviewed_at: null,
        reviewed_by: null,
        review_note: null,
      };
      if (!app.name) throw bad('Business name is required');
      if (!/^\+?[\d\s-]{8,20}$/.test(app.phone)) throw bad('Enter a valid phone number');
      if (!app.supplies) throw bad('Tell us what you supply');
      if (!app.cities.length) throw bad('Pick at least one city you supply');
      await this.store.put('applications', app);
      const actor = { id: `applicant:${email}`, email, role: 'APPLICANT', name: app.name };
      await this.audit(actor, 'APPLICATION_SUBMITTED', { title: `Supplier application: ${app.name}`, message: `${email} · ${app.phone}`, data: { application_id: app.id }, city: app.cities[0] });
      this.notifier.staff({ severity: 'warning', title: 'New supplier application', body: `${app.name} (${email}) wants to supply. Review it under Suppliers.`, tag: `app-${app.id}` }, app.cities[0]);
      return { id: app.id, status: app.status };
    });
  }

  reviewApplication(actor, id, { action, note } = {}) {
    return this.mutate(async () => {
      const app = this.store.get('applications', id);
      if (!app) throw notFound('Application not found');
      if (app.status !== 'PENDING') throw conflict(`Application is already ${app.status.toLowerCase()}`);
      this._checkVendorCity(actor, app.cities);
      const why = String(note || '').trim().slice(0, 300);
      if (action === 'APPROVE') {
        // Onboarded meanwhile (e.g. CSV import): link to that supplier instead of failing.
        const profile = { contact_person: app.contact_person, supplies: app.supplies, notes: app.notes };
        const existing = this.store.find('vendors', (v) => v.email === app.email);
        const vendor = existing || (await this._createVendor(actor, { name: app.name, email: app.email, phone: app.phone, cities: app.cities }));
        await this.store.put('vendors', { ...vendor, application_profile: profile });
        await this.store.put('applications', { ...app, status: 'APPROVED', reviewed_at: this.iso(), reviewed_by: actor.email, review_note: why || null, vendor_id: vendor.id });
        await this.audit(actor, 'APPLICATION_APPROVED', { severity: 'success', title: `Application approved: ${app.name}`, data: { application_id: id, vendor_id: vendor.id }, city: app.cities[0] });
        return { status: 'APPROVED', vendor_id: vendor.id };
      }
      if (action === 'REJECT') {
        if (!why) throw bad('Give a reason; the applicant will see it');
        await this.store.put('applications', { ...app, status: 'REJECTED', reviewed_at: this.iso(), reviewed_by: actor.email, review_note: why });
        await this.audit(actor, 'APPLICATION_REJECTED', { severity: 'warning', title: `Application rejected: ${app.name}`, message: why, data: { application_id: id }, city: app.cities[0] });
        return { status: 'REJECTED' };
      }
      throw bad('action must be APPROVE or REJECT');
    });
  }
  _cleanVendorCities(list) {
    if (!Array.isArray(list)) return [];
    const known = this.settings().cities.map((c) => c.name);
    return [...new Set(list.map((c) => known.find((k) => k.toLowerCase() === String(c).toLowerCase())).filter(Boolean))];
  }
  /** FR-38: a supplier belongs to one city. */
  /** Rollout step 2: a supplier Sourcing adds without a city belongs to that Sourcing user's city, not to every city. */
  _ownCity(actor) {
    return actor.role === 'SOURCING' ? this.userCities(actor).slice(0, 1) : [];
  }
  _oneCity(list) {
    const cities = this._cleanVendorCities(list);
    if (cities.length > 1) throw bad('A supplier belongs to one city only. Pick one.');
    return cities;
  }

  updateVendor(actor, vendorId, body) {
    return this.mutate(async () => {
      const v = this.vendor(vendorId);
      if (!v) throw notFound('Supplier not found');
      this._checkVendorCity(actor, v.cities);
      const next = { ...v };
      if (body.name !== undefined) next.name = String(body.name).trim().slice(0, 100) || v.name;
      if (body.phone !== undefined) next.phone = String(body.phone).trim().slice(0, 20);
      if (body.vendor_code !== undefined) next.vendor_code = String(body.vendor_code).trim().slice(0, 30); // FR-53
      if (body.active !== undefined) next.active = Boolean(body.active);
      if (body.cities !== undefined) {
        next.cities = this._oneCity(body.cities);
        if (actor.role !== 'ADMIN' && !next.cities.length && v.cities?.length) throw bad('Pick the supplier’s city. Only Admin can leave it empty.'); // QA T-018: a cleared city made the supplier serve every city
        this._checkVendorCity(actor, next.cities);
      }
      await this.store.put('vendors', next);
      const login = body.active === false && this.store.find('users', (u) => u.email === v.email);
      if (login) await this.store.put('users', { ...login, session_v: (login.session_v || 0) + 1 }); // FR-46 AC3: switching off ends remembered logins for good
      await this.audit(actor, 'VENDOR_UPDATED', { title: `Updated supplier ${next.name}`, data: body, city: next.cities?.[0] });
      return next;
    });
  }

  /** FR-44: Admin, or Sourcing of the supplier's city, removes a supplier. Past indents, POs and the audit log keep their name. */
  removeVendor(actor, vendorId) {
    return this.mutate(async () => {
      const v = this.vendor(vendorId);
      if (!v) throw notFound('Supplier not found');
      this._checkVendorCity(actor, v.cities);
      const busy = this.activeIndents().some((indent) =>
        indent.items.some(
          (item) =>
            item.quotes.some((q) => q.vendor_id === v.id && q.status === 'ACTIVE' && !item.locked_at) ||
            item.awards.some((a) => a.vendor_id === v.id && a.qty - a.released_qty > 0) ||
            item.round2.applications.some((a) => a.vendor_id === v.id && a.status === 'PENDING'),
        ),
      );
      if (busy) throw conflict(`${v.name} has a quote or order in a live indent. Switch them off now and remove them after the indent closes.`);
      await this.store.remove('vendors', v.id);
      for (const u of this.store.all('users').filter((x) => x.vendor_id === v.id || x.email === v.email)) await this.store.remove('users', u.id);
      for (const s of this.store.all('subscriptions').filter((x) => x.vendor_id === v.id)) await this.store.remove('subscriptions', s.id);
      await this.audit(actor, 'VENDOR_REMOVED', { severity: 'warning', title: `Removed supplier ${v.name}`, message: v.email, data: { id: v.id, email: v.email }, city: v.cities?.[0] });
      return { removed: v.id };
    });
  }

  /** FR-37 AC2/AC3: Sourcing and suppliers pick the cities they work in (D-009). */
  setMyCities(actor, list) {
    return this.mutate(async () => {
      if (actor.role === 'ADMIN') throw bad('Admin works in every city');
      const current = actor.role === 'VENDOR' ? this.vendor(actor.vendor_id)?.cities : this.store.get('users', actor.id)?.cities;
      const me = actor.role === 'VENDOR' ? actor : this.store.get('users', actor.id); // FR-40 AC5 (D-013): a city removed from Settings counts as none
      if (current?.length && this.userCities(me).length) throw forbidden(actor.role === 'VENDOR' ? 'Your city is set. Ask Pluckk to change it.' : 'Your city is set. Ask an Admin to change it.'); // FR-40 AC1, FR-42 AC2
      const cities = this._oneCity(list);
      if (!cities.length) throw bad('Pick a city');
      if (actor.role === 'VENDOR') await this.store.put('vendors', { ...this.vendor(actor.vendor_id), cities });
      else await this.store.put('users', { ...this.store.get('users', actor.id), cities });
      await this.audit(actor, 'CITIES_UPDATED', { title: `${actor.email} works in ${cities.join(', ')}`, data: { cities }, city: cities[0] });
      return { cities };
    });
  }

  /** FR-40 AC2: Admin lists Sourcing users and sets each one's city. */
  staffUsers() {
    return this.store
      .all('users')
      .filter((u) => u.role === 'SOURCING')
      .sort((a, b) => a.email.localeCompare(b.email))
      .map((u) => ({ id: u.id, email: u.email, name: u.name || '', cities: u.cities || [], active: u.active !== false, last_login_at: u.last_login_at || null, added_by_admin: Boolean(u.added_by_admin) }));
  }
  /** FR-43 AC1: Admin adds a Sourcing person (any email) with their city, before they first sign in. */
  addStaff(actor, body) {
    return this.mutate(async () => {
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) throw bad('Enter a valid email');
      if (this.store.find('vendors', (v) => v.email === email)) throw conflict('This email is a supplier');
      const old = this.store.find('users', (u) => u.email === email); // e.g. a former Admin: has a login but no access
      if (old?.added_by_admin) throw conflict('This person already has a login; change their city or access below');
      const cities = this._oneCity(body.cities);
      if (!cities.length) throw bad('Pick a city');
      const user = { ...old, id: old?.id || newId('u'), email, name: String(body.name || '').trim().slice(0, 100) || old?.name || email.split('@')[0], role: 'SOURCING', vendor_id: null, cities, active: true, added_by_admin: true, created_at: old?.created_at || this.iso() };
      await this.store.put('users', user);
      await this.audit(actor, 'STAFF_ADDED', { title: `Sourcing added: ${email} (${cities[0]})`, data: { user_id: user.id }, city: cities[0] });
      return { id: user.id };
    });
  }
  /** FR-43 AC2: switch a Sourcing login off (signed out at once) or back on. */
  setStaffActive(actor, userId, active) {
    return this.mutate(async () => {
      const u = this.store.get('users', userId);
      if (!u || u.role !== 'SOURCING') throw notFound('Sourcing user not found');
      await this.store.put('users', { ...u, active: Boolean(active), ...(active ? {} : { session_v: (u.session_v || 0) + 1 }) }); // FR-46 AC3: switching off ends remembered logins for good
      await this.audit(actor, active ? 'STAFF_ENABLED' : 'STAFF_DISABLED', { title: `${u.email} ${active ? 'switched on' : 'switched off'}`, data: { user_id: u.id }, city: u.cities?.[0] });
      return { id: u.id, active: Boolean(active) };
    });
  }
  setStaffCity(actor, userId, list) {
    return this.mutate(async () => {
      const u = this.store.get('users', userId);
      if (!u || u.role !== 'SOURCING') throw notFound('Sourcing user not found');
      const cities = this._oneCity(list);
      if (!cities.length) throw bad('Pick a city');
      await this.store.put('users', { ...u, cities });
      await this.audit(actor, 'CITIES_UPDATED', { title: `${u.email} now works in ${cities[0]}`, data: { user_id: u.id, cities }, city: cities[0] });
      return { id: u.id, cities };
    });
  }

  /** FR-26 AC6: with `was` (the list the screen loaded), only the differences are applied to the catalogue as it is now. */
  setCatalog(actor, vendorId, skuCodes, was) {
    return this.mutate(async () => {
      if (actor.role === 'VENDOR' && actor.vendor_id !== vendorId) throw forbidden('You can only edit your own catalogue');
      const v = this.vendor(vendorId);
      if (!v) throw notFound('Supplier not found');
      this._checkVendorCity(actor, v.cities);
      if (!Array.isArray(skuCodes)) throw bad('supplied_skus must be a list of SKU codes');
      const skus = this.skuMap();
      if (Array.isArray(was)) {
        const [seen, want] = [new Set(was), new Set(skuCodes)]; // Sets: a crafted huge list must not stall the server
        skuCodes = [...v.supplied_skus.filter((s) => want.has(s) || !seen.has(s)), ...skuCodes.filter((s) => !seen.has(s))];
      }
      const clean = [...new Set(skuCodes.map((s) => String(s).toUpperCase()))].filter((s) => skus.has(s) && skus.get(s).active !== false);
      await this.store.put('vendors', { ...v, supplied_skus: clean });
      await this.audit(actor, 'CATALOG_UPDATED', {
        title: `Catalogue updated: ${v.name}`,
        message: `${clean.length} SKUs`,
        data: { vendor_id: v.id, added: clean.filter((s) => !v.supplied_skus.includes(s)), removed: v.supplied_skus.filter((s) => !clean.includes(s)) },
        city: v.cities?.[0],
      });
      return clean;
    });
  }

  setRatings(actor, vendorId, ratings) {
    return this.mutate(async () => {
      const v = this.vendor(vendorId);
      if (!v) throw notFound('Supplier not found');
      const next = {};
      for (const k of Object.keys(DEFAULT_WEIGHTS)) {
        const n = Number(ratings?.[k]);
        if (!Number.isFinite(n) || n < 1 || n > 5) throw bad(`${k} must be between 1 and 5`);
        next[k] = round2(n);
      }
      await this.store.put('vendors', { ...v, ratings: next, ratings_updated_at: this.iso(), ratings_updated_by: actor.email });
      await this.audit(actor, 'RATINGS_UPDATED', { title: `Ratings updated: ${v.name}`, data: { before: v.ratings, after: next }, city: v.cities?.[0] });
      return next;
    });
  }

  /** FR-25: load the full product list (zero-quantity rows included) into the SKU Master. */
  importSkus(actor, rows) {
    return this.mutate(async () => {
      const at = this.iso();
      const seen = new Set();
      const changed = [];
      let added = 0;
      for (const r of rows) {
        const code = String(r.sku_code || '').trim().toUpperCase();
        const name = String(r.item_name || '').trim();
        if (!code || !name || seen.has(code)) continue;
        seen.add(code);
        const prev = this.store.get('skus', code);
        const unit = String(r.unit || prev?.unit || 'kg').trim();
        if (prev && prev.item_name === name && prev.unit === unit) continue;
        if (!prev) added++;
        changed.push({ ...(prev || { category: 'Uncategorised', benchmark_rate: 0, mandi_spec: '', active: true, created_from: 'product import' }), id: code, sku_code: code, item_name: name.slice(0, 120), unit, updated_at: at });
      }
      if (!seen.size) throw bad('No rows with sku_code and a product name found');
      await this.store.putMany('skus', changed);
      this._groups = null;
      await this.audit(actor, 'SKU_IMPORTED', { title: `Product list imported: ${added} new, ${changed.length - added} updated`, message: `${seen.size} rows read`, data: { added, updated: changed.length - added, rows: seen.size }, city: '*' });
      return { rows: seen.size, added, updated: changed.length - added, unchanged: seen.size - changed.length };
    });
  }

  /** FR-51: update category and/or benchmark rate of existing SKUs from one CSV; blank cell = unchanged; any bad row -> nothing changes. */
  bulkUpdateSkus(actor, rows) {
    return this.mutate(async () => {
      const has = (col) => rows.some((r) => r[col] !== undefined);
      if (!rows.length) throw bad('The file has no rows');
      if (!has('category') && !has('benchmark_rate')) throw bad('The file needs a category or benchmark_rate column (with sku_code)');
      const errors = [];
      const seen = new Set();
      const plan = rows.flatMap((r, i) => {
        const line = i + 2;
        const code = String(r.sku_code || '').trim().toUpperCase();
        const prev = this.store.get('skus', code);
        const category = String(r.category ?? '').trim();
        const rate = String(r.benchmark_rate ?? '').trim();
        if (!code && !category && !rate) return []; // blank row (Excel leaves them at the end)
        if (!code) errors.push(`Line ${line}: sku_code is empty`);
        else if (seen.has(code)) errors.push(`Line ${line}: ${code} appears twice`);
        else if (!prev) errors.push(`Line ${line}: unknown SKU code ${code}`);
        seen.add(code);
        if (category.length > 60) errors.push(`Line ${line}: category is over 60 characters`);
        if (rate && !/^\d*\.?\d+$/.test(rate)) errors.push(`Line ${line}: benchmark_rate "${rate}" is not a number of 0 or more`);
        return { prev, category, rate };
      });
      if (errors.length) throw bad(`Nothing updated. Fix these rows: ${errors.join('; ')}`);
      const at = this.iso();
      const changed = plan
        .map(({ prev, category, rate }) => ({ ...prev, category: category || prev.category, benchmark_rate: rate ? round2(Number(rate)) : prev.benchmark_rate }))
        .filter((s, i) => s.category !== plan[i].prev.category || s.benchmark_rate !== plan[i].prev.benchmark_rate)
        .map((s) => ({ ...s, updated_at: at }));
      await this.store.putMany('skus', changed);
      // FR-51 AC3: tonight's lines show the new category; their cut-off stays as set at upload.
      const codes = new Set(changed.map((s) => s.sku_code));
      for (const indent of this.activeIndents()) {
        let touched = false;
        for (const line of indent.items) {
          if (!line.components.some((x) => codes.has(x.sku_code))) continue;
          const c = this.store.get('skus', line.components[0].sku_code)?.category; // a merged line takes its first code's, as at upload
          if (c && line.category !== c) {
            line.category = c;
            touched = true;
          }
        }
        if (touched) await this.store.put('indents', indent);
      }
      await this.audit(actor, 'SKU_BULK_UPDATED', { title: `SKU master updated from CSV: ${changed.length} changed`, message: `${plan.length} rows read`, data: { rows: plan.length, updated: changed.length, codes: changed.map((s) => s.sku_code).slice(0, 200) }, city: '*' });
      return { rows: plan.length, updated: changed.length, unchanged: plan.length - changed.length };
    });
  }

  /** FR-29: onboard/update suppliers + catalogues from one CSV; any bad row -> nothing changes. */
  importVendors(actor, rows) {
    return this.mutate(async () => {
      const skus = this.skuMap();
      const cities = this.settings().cities.map((c) => c.name);
      const list = (v) => String(v || '').split(/[;|,\s]+/).map((x) => x.trim()).filter(Boolean);
      const errors = [];
      const seen = new Set();
      if (!rows.length) errors.push('The file has no rows');
      const plan = rows.map((r, i) => {
        const line = i + 2;
        const email = String(r.email || '').trim().toLowerCase();
        const existing = this.store.find('vendors', (v) => v.email === email);
        if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) errors.push(`Line ${line}: invalid email "${r.email || ''}"`);
        else if (seen.has(email)) errors.push(`Line ${line}: ${email} appears twice`);
        else if (this.store.find('users', (u) => u.email === email && u.role !== 'VENDOR')) errors.push(`Line ${line}: ${email} is a Pluckk staff login`);
        seen.add(email);
        if (!existing && !String(r.name || '').trim()) errors.push(`Line ${line}: name is required for a new supplier`);
        const codes = list(r.sku_codes).map((c) => c.toUpperCase());
        const unknown = codes.filter((c) => !skus.has(c));
        if (unknown.length) errors.push(`Line ${line}: unknown SKU code(s) ${unknown.join(', ')}`);
        const cityList = list(r.cities);
        const badCity = cityList.filter((c) => !cities.some((k) => k.toLowerCase() === c.toLowerCase()));
        if (badCity.length) errors.push(`Line ${line}: unknown city ${badCity.join(', ')} (Settings has ${cities.join(', ')})`);
        else if (cityList.length > 1) errors.push(`Line ${line}: a supplier belongs to one city only (${cityList.join(', ')})`);
        else if (!this.canManageVendorCity(actor, cityList) || (existing && !this.canManageVendorCity(actor, existing.cities))) errors.push(`Line ${line}: ${email} is outside your city`);
        else if (!existing && !cityList.length && actor.role === 'SOURCING' && !this._ownCity(actor).length) errors.push(`Line ${line}: you have no city yet; ask Admin to set it`);
        return { existing, email, name: String(r.name || '').trim(), phone: String(r.phone || '').trim(), vendorCode: String(r.vendor_code || '').trim().slice(0, 30), codes, cityList, hasCities: cityList.length > 0, hasCodes: codes.length > 0 };
      });
      if (errors.length) throw bad(`Nothing imported. Fix these rows: ${errors.join('; ')}`);
      const at = this.iso();
      const docs = plan.map((p) => {
        const v = p.existing || { id: newId('v'), email: p.email, ratings: { quality: 3, price: 3, fill_rate: 3, delivery_time: 3 }, active: true, created_at: at, created_by: actor.email, supplied_skus: [], cities: [] };
        return {
          ...v,
          name: (p.name || v.name).slice(0, 100),
          phone: p.phone ? p.phone.slice(0, 20) : v.phone || '',
          vendor_code: p.vendorCode || v.vendor_code || '',
          cities: p.hasCities ? this._cleanVendorCities(p.cityList) : p.existing ? v.cities || [] : this._ownCity(actor),
          supplied_skus: p.hasCodes ? [...new Set(p.codes)] : v.supplied_skus,
        };
      });
      await this.store.putMany('vendors', docs);
      const created = plan.filter((p) => !p.existing).length;
      await this.audit(actor, 'VENDORS_IMPORTED', { title: `Supplier import: ${created} new, ${docs.length - created} updated`, data: { emails: docs.map((d) => d.email) }, city: actor.role === 'ADMIN' ? null : actor.cities?.[0] });
      return { created, updated: docs.length - created };
    });
  }

  // ------------------------------------------------------------------ indent lifecycle
  /** Timing for each row in a city (used by upload preview and publish). */
  planTiming(rows, cityName, fromMs = this.now()) {
    const s = this.settings();
    return rows.map((r) => {
      const t = resolveTiming(s, cityName, r);
      const closesAt = nextIstTime(t.close_time_ist, fromMs);
      return { ...t, closes_at: this.iso(closesAt), arrival_cutoff_at: this.iso(nextIstTime(t.arrival_cutoff_ist, closesAt)) };
    });
  }

  createIndent(actor, { rows, title, city, delivery_hub, replace = false }) {
    return this.mutate(async () => {
      if (!Array.isArray(rows) || rows.length === 0) throw bad('Indent has no lines with a quantity above 0');
      const s = this.settings();
      const cityCfg = findCity(s, city) || (city ? null : s.cities[0]);
      if (!cityCfg) throw bad(`Choose a city (${s.cities.map((c) => c.name).join(', ')})`);
      if (!this.canManageCity(actor, cityCfg.name)) throw forbidden(`You do not work in ${cityCfg.name}. Pick it under My cities first.`);
      if (cityGap(cityCfg)) throw bad(cityGap(cityCfg)); // FR-45 AC3
      const current = this.activeIndent(cityCfg.name);
      if (current && !replace)
        throw conflict(`Indent ${current.number} (${current.city}) is still active. Confirm to archive it and start the new one.`);
      const now = this.now();
      if (current) {
        current.status = 'CLOSED';
        current.closed_at = this.iso(now);
        current.closed_by = actor.email;
        await this.store.put('indents', current);
        await this.audit(actor, 'INDENT_ARCHIVED', { title: `Indent ${current.number} archived`, indent: current });
      }

      // New SKUs in the file go into the SKU Master so suppliers can add them to their catalogue.
      const created = [];
      const newSkus = rows.flatMap((r) => (r.components || [r]).filter((c) => !this.store.get('skus', c.sku_code)).map((c) => ({ id: c.sku_code, sku_code: c.sku_code, item_name: r.item_name, category: r.category || 'Uncategorised', unit: r.unit, benchmark_rate: 0, mandi_spec: '', active: true, updated_at: this.iso(now), created_from: 'indent upload' })));
      await this.store.putMany('skus', newSkus);
      created.push(...newSkus.map((x) => x.sku_code));
      this._groups = null;
      const skus = this.skuMap();
      const timing = this.planTiming(rows, cityCfg.name, now);

      const date = istDate(now);
      const sameDay = this.store.all('indents').filter((i) => i.business_date === date).length;
      const hub = (String(delivery_hub || '').trim() || cityCfg.delivery_hub).slice(0, 200);
      const indent = {
        id: newId('ind'),
        number: `IND-${cityCfg.name.slice(0, 3).toUpperCase()}-${date.replaceAll('-', '')}-${sameDay + 1}`,
        title: String(title || 'Nightly indent').slice(0, 120),
        city: cityCfg.name,
        business_date: date,
        status: 'ACTIVE',
        created_at: this.iso(now),
        created_by: actor.email,
        delivery: { hub },
        window: { opens_at: this.iso(now) },
        lock_snapshot: null,
        items: rows.map((r, idx) => {
          const m = skus.get(r.sku_code);
          const t = timing[idx];
          return {
            sku_code: r.sku_code,
            item_name: r.item_name,
            category: m?.category || r.category || 'Uncategorised',
            unit: r.unit,
            mandi_spec: m?.mandi_spec || r.mandi_spec || '',
            required_qty: r.required_qty,
            target_rate: r.target_rate ?? null,
            matched: (r.components || [r]).every((c) => skus.get(c.sku_code)?.active !== false),
            components: (r.components || [r]).map((c) => ({ sku_code: c.sku_code, required_qty: c.required_qty, target_rate: c.target_rate ?? null })),
            close_time_ist: t.close_time_ist,
            closes_at: t.closes_at,
            arrival_cutoff_ist: t.arrival_cutoff_ist,
            arrival_cutoff_at: t.arrival_cutoff_at,
            timing_source: t.source,
            locked_at: null,
            lock_source: null,
            lock_snapshot: null,
            quotes: [],
            awards: [],
            prelock_releases: [],
            round2: { status: 'IDLE', opened_at: null, opened_by: null, closed_at: null, applications: [] },
          };
        }),
      };
      this._syncWindow(indent);
      await this.store.put('indents', indent);
      if (created.length)
        await this.audit(actor, 'SKU_CREATED', { title: `${created.length} new SKU(s) added from indent upload`, message: created.slice(0, 20).join(', '), indent, data: { skus: created } });
      const cutoffs = [...new Set(indent.items.map((i) => i.close_time_ist))].sort();
      await this.audit(actor, 'INDENT_UPLOADED', {
        title: `Indent ${indent.number} uploaded · ${indent.city} (${indent.items.length} SKUs)`,
        message: `Cut-offs: ${cutoffs.join(', ')} IST.${created.length ? ` ${created.length} new SKU(s) added to the master.` : ''}`,
        indent,
        data: { title: indent.title, city: indent.city, items: indent.items.length, new_skus: created.length, cutoffs },
      });
      if (Date.parse(indent.window.first_close_at) - now > 12 * 3600 * 1000) this.log.warn(`[engine] Indent ${indent.number}: first cut-off is more than 12h away.`);

      for (const v of this.vendors().filter((x) => x.active !== false && this.vendorServesCity(x, indent.city))) {
        const mine = indent.items.filter((i) => i.matched && this.carries(v, i));
        if (!mine.length) continue;
        const first = mine.map((i) => i.closes_at).sort()[0];
        this.notifier.vendors([v.id], {
          title: `Pluckk ${indent.city} indent is live`,
          body: `${mine.length} item${mine.length > 1 ? 's' : ''} from your catalogue. First cut-off ${fmtIst(Date.parse(first))}.`,
          tag: `indent-${indent.id}`,
        });
      }
      return { ...indent, new_skus: created };
    });
  }

  // ------------------------------------------------------------------ quotes (bidding window)
  _ensureItemOpen(item) {
    if (item.locked_at) throw conflict(`Bidding for ${item.item_name} closed at ${fmtIst(Date.parse(item.locked_at))}. Quotes are locked.`);
    if (this.now() >= Date.parse(item.closes_at)) throw conflict(`Bidding for ${item.item_name} has reached its cut-off. Quotes are locked.`);
  }

  _myProvisional(indent, item, vendorId) {
    return this.deriveItem(indent, item).lines.find((l) => l.quote.vendor_id === vendorId)?.award_qty || 0;
  }

  async _prelockRelease(actor, indent, item, vendor, before, after, reason) {
    const released = round3(before - after);
    if (released <= 0) return;
    const release = { at: this.iso(), vendor_id: vendor.id, vendor_name: vendor.name, qty: released, reason: reason || null };
    const alerted = item.prelock_releases.filter((r) => r.vendor_id === vendor.id && r.alerted_remaining !== undefined && Date.parse(release.at) - Date.parse(r.at) < 60_000);
    item.prelock_releases.push(release);
    const d = this.deriveItem(indent, item);
    // D-014 (T-032): quote flipping cannot flood phones: one alert per supplier per line per minute, unless more is now
    // uncovered than that alert said (FR-15); never more than 3 a minute.
    const quiet = alerted.length >= 3 || (alerted.length > 0 && d.remaining <= alerted.at(-1).alerted_remaining);
    if (!quiet) release.alerted_remaining = d.remaining;
    await this.store.put('indents', indent); // T-032: the drop is saved now, not on the indent's next write
    await this.audit(actor, 'RELEASE_PRELOCK', {
      severity: 'critical',
      title: `Shortfall: ${vendor.name} dropped ${released} ${item.unit} ${item.item_name}`,
      message: `${reason ? `Reason: ${reason}. ` : ''}Still uncovered: ${d.remaining} ${item.unit}. Re-offered to other suppliers.`,
      indent,
      sku_code: item.sku_code,
      data: { vendor_id: vendor.id, released, remaining: d.remaining },
    });
    if (quiet) return;
    this.notifier.staff({ severity: 'critical', title: `Shortfall: ${item.item_name}`, body: `${vendor.name} dropped ${released} ${item.unit}. Uncovered now ${d.remaining} ${item.unit}.`, tag: `release-${item.sku_code}` }, indent.city);
    if (d.remaining > 0)
      this.notifier.vendors(
        this.catalogVendorsFor(item, { except: vendor.id, city: indent.city }).map((v) => v.id),
        { title: `${item.item_name}: quotes welcome`, body: `Quantity re-opened.${tgt(item)} Quote before ${fmtIst(Date.parse(item.closes_at))}.`, tag: `reopen-${item.sku_code}` }, // FR-41: no live cover figure while bidding is open
      );
  }

  submitQuote(actor, { indent_id, sku_code, rate, qty }) {
    return this.mutate(async (scope) => {
      const vendor = this.vendor(actor.vendor_id);
      if (!vendor || vendor.active === false) throw forbidden('Supplier account is not active');
      const indent = this._requireIndent(actor, indent_id);
      Object.assign(scope, { city: indent.city, vendors: [vendor.id] }); // T-031: before cut-off a quote changes only its city's staff screens and the supplier's own (FR-41)
      const item = this._item(indent, String(sku_code || '').toUpperCase());
      this._ensureItemOpen(item);
      if (!item.matched || !this.carries(vendor, item) || !this.vendorServesCity(vendor, indent.city))
        throw forbidden('This item is not in your supply catalogue. Add it to your catalogue first.');
      const r = round2(this._num(rate, 'Rate'));
      const q = round3(this._num(qty, 'Quantity'));
      if (q > item.required_qty) throw bad(`Quantity cannot exceed Pluckk's requirement of ${item.required_qty} ${item.unit}`);
      this._rateCheck(item, r);

      const before = this._myProvisional(indent, item, vendor.id);
      const now = this.iso();
      let quote = item.quotes.find((x) => x.vendor_id === vendor.id);
      const prev = quote ? { rate: quote.rate, qty: quote.qty, status: quote.status } : null;
      if (quote) {
        if (quote.status === 'ACTIVE' && quote.rate === r && quote.qty === q) return { quote, unchanged: true };
        if (quote.rate !== r || quote.status !== 'ACTIVE') quote.rank_time = now;
        Object.assign(quote, { rate: r, qty: q, status: 'ACTIVE', updated_at: now, revisions: quote.revisions + 1, withdrawn_reason: null });
      } else {
        quote = { id: newId('q'), vendor_id: vendor.id, vendor_name: vendor.name, rate: r, qty: q, status: 'ACTIVE', created_at: now, updated_at: now, rank_time: now, revisions: 0, withdrawn_reason: null };
        item.quotes.push(quote);
      }
      const after = this._myProvisional(indent, item, vendor.id);
      await this.store.put('indents', indent);
      await this.audit(actor, prev ? 'QUOTE_REVISED' : 'QUOTE_SUBMITTED', {
        title: `${prev ? 'Quote revised' : 'Quote'}: ${vendor.name} · ${item.item_name}`,
        message: `₹${r}/${item.unit} × ${q} ${item.unit}${prev ? ` (was ₹${prev.rate} × ${prev.qty})` : ''}${aboveTarget(item, r) ? ' · above target' : ''}`,
        indent,
        sku_code: item.sku_code,
        data: { vendor_id: vendor.id, rate: r, qty: q, prev },
      });
      // Lowering quantity (or raising price) so that a provisional award shrinks is a shortfall.
      if (prev && after < before) await this._prelockRelease(actor, indent, item, vendor, before, after, 'Quote reduced');
      return { quote };
    });
  }

  withdrawQuote(actor, { indent_id, sku_code, reason }) {
    return this.mutate(async () => {
      const vendor = this.vendor(actor.vendor_id);
      const indent = this._requireIndent(actor, indent_id);
      const item = this._item(indent, String(sku_code || '').toUpperCase());
      this._ensureItemOpen(item);
      const quote = item.quotes.find((x) => x.vendor_id === vendor?.id && x.status === 'ACTIVE');
      if (!quote) throw notFound('You have no active quote on this item');
      const why = String(reason || '').trim();
      if (!why) throw bad('Please give a reason');
      const before = this._myProvisional(indent, item, vendor.id);
      Object.assign(quote, { status: 'WITHDRAWN', withdrawn_reason: why.slice(0, 200), updated_at: this.iso() });
      await this.store.put('indents', indent);
      await this.audit(actor, 'QUOTE_WITHDRAWN', { title: `Quote withdrawn: ${vendor.name} · ${item.item_name}`, message: why, indent, sku_code: item.sku_code, data: { vendor_id: vendor.id, qty: quote.qty, rate: quote.rate } });
      if (before > 0) await this._prelockRelease(actor, indent, item, vendor, before, 0, why);
      return { quote };
    });
  }

  // ------------------------------------------------------------------ cut-off: award lines
  /** Close bidding now for every line that is still open (manual). */
  lockWindow(actor = SYSTEM, source = 'MANUAL', indentId) {
    return this.mutate(async () => {
      const indent = this._requireIndent(actor, indentId);
      const open = indent.items.filter((i) => !i.locked_at);
      if (!open.length) throw conflict('Bidding is already closed for every line');
      return this._lock(indent, open, actor, source);
    });
  }

  async _lock(indent, items, actor, source) {
    const nowMs = this.now();
    const now = this.iso(nowMs);
    const perVendor = new Map();
    for (const item of items) {
      const a = item.matched ? allocate(item.required_qty, item.quotes, this.ratingOf) : { lines: [], allocated: 0 };
      item.awards = a.lines
        .filter((l) => l.award_qty > 0)
        .map((l) => ({ id: newId('aw'), vendor_id: l.quote.vendor_id, vendor_name: l.quote.vendor_name, qty: l.award_qty, rate: l.quote.rate, source: 'L1', rank: l.rank, awarded_at: now, released_qty: 0, releases: [] }));
      for (const q of item.quotes) {
        const line = a.lines.find((l) => l.quote.id === q.id);
        q.result = q.status !== 'ACTIVE' ? 'WITHDRAWN' : line?.award_qty >= q.qty ? 'AWARDED' : line?.award_qty > 0 ? 'PARTIAL' : 'NOT_AWARDED';
        q.awarded_qty = line?.award_qty || 0;
      }
      item.locked_at = now;
      item.lock_source = source;
      item.lock_delay_seconds = source === 'AUTO' ? Math.max(0, Math.round((nowMs - Date.parse(item.closes_at)) / 1000)) : null;
      item.lock_snapshot = { allocated_qty: a.allocated, fill_rate_pct: item.required_qty ? round2((a.allocated / item.required_qty) * 100) : 0 };
      for (const aw of item.awards) {
        if (!perVendor.has(aw.vendor_id)) perVendor.set(aw.vendor_id, []);
        perVendor.get(aw.vendor_id).push(`${item.item_name} ${aw.qty}${item.unit} @ ₹${aw.rate}`);
      }
    }
    this._syncWindow(indent);
    indent.window.lock_delay_seconds = source === 'AUTO' ? Math.max(...items.map((i) => i.lock_delay_seconds || 0)) : null;

    const gaps = items.filter((i) => i.matched && this.deriveItem(indent, i).remaining > 0);
    const autoR2 = this.settings().auto_round2_on_gap && !indent.round2_final; // FR-50 AC2
    if (autoR2) for (const it of gaps) this._openR2(it, actor, now);

    const req = items.reduce((n, i) => n + i.required_qty, 0);
    const alloc = items.reduce((n, i) => n + i.lock_snapshot.allocated_qty, 0);
    const fill = req ? round2((alloc / req) * 100) : 0;
    const label = items.length === indent.items.length ? 'all lines' : `${items.length} line(s) at ${items[0].close_time_ist || 'cut-off'}`;
    await this.store.put('indents', indent);
    await this.audit(actor, 'WINDOW_LOCKED', {
      severity: 'success',
      title: `Bidding closed for ${label} · L1 awards made (${fill}% fill)`,
      message: `${source === 'AUTO' ? 'Automatic cut-off' : `Closed manually by ${actor.email}`}. ${gaps.length} SKU(s) with a gap${autoR2 && gaps.length ? ', Round 2 opened for them' : ''}.${indent.window.status === 'LOCKED' ? ' Indent fully awarded.' : ''}`,
      indent,
      data: { skus: items.map((i) => i.sku_code), fill_rate_pct: fill, gaps: gaps.map((g) => g.sku_code), lock_delay_seconds: indent.window.lock_delay_seconds },
    });

    for (const [vid, lines] of perVendor) this.notifier.vendors([vid], { title: 'Your Pluckk order is confirmed', body: lines.join(' · ').slice(0, 220), tag: `award-${indent.id}-${now}` });
    const losers = new Set(items.flatMap((i) => i.quotes.filter((q) => q.status === 'ACTIVE' && q.result === 'NOT_AWARDED').map((q) => q.vendor_id)));
    for (const vid of losers)
      if (!perVendor.has(vid)) this.notifier.vendors([vid], { title: 'Bidding closed', body: 'Your quotes were not the lowest this time. Watch for Round 2 gaps.', tag: `award-${indent.id}-${now}` });
    this.notifier.staff({
      severity: gaps.length ? 'warning' : 'success',
      title: `Cut-off: ${label} awarded · ${fill}% fill`,
      body: gaps.length ? `${gaps.length} SKU(s) short: ${gaps.map((g) => g.item_name).slice(0, 4).join(', ')}` : 'Every line in this batch is covered.',
      tag: `lock-${indent.id}-${now}`,
    }, indent.city);
    if (autoR2 && gaps.length) this._notifyR2(indent, gaps);
    return indent;
  }

  /** Scheduler tick: award every line whose cut-off has passed (also after the server slept). */
  async tick() {
    const due = (ind) => ind?.items.filter((i) => !i.locked_at && this.now() >= Date.parse(i.closes_at)) || [];
    for (const indent of this.activeIndents()) {
      if (!due(indent).length) continue;
      // One city's failure must not stop the other cities' cut-offs (FR-37 AC1).
      await this.mutate(async () => {
        const cur = this.store.get('indents', indent.id);
        const items = cur?.status === 'CLOSED' || cur?.status === 'CANCELLED' ? [] : due(cur);
        if (items.length) await this._lock(cur, items, SYSTEM, 'AUTO');
      }).catch((e) => this.log.error(`[scheduler] ${indent.city} cut-off failed`, e));
    }
  }

  reopenWindow(actor, { indent_id, close_in_minutes } = {}) {
    return this.mutate(async () => {
      const indent = this._requireIndent(actor, indent_id);
      const lockedLines = indent.items.filter((i) => i.locked_at);
      if (!lockedLines.length) throw conflict('Bidding is already open for every line');
      const now = this.now();
      let fixed = null;
      if (close_in_minutes !== undefined && close_in_minutes !== null && close_in_minutes !== '') fixed = now + Math.round(this._num(close_in_minutes, 'close_in_minutes') * 60_000);
      const timing = this.planTiming(lockedLines, indent.city, now);
      const hadAwards = lockedLines.reduce((n, i) => n + i.awards.length, 0);
      lockedLines.forEach((item, idx) => {
        const t = timing[idx];
        Object.assign(item, {
          awards: [],
          round2: { status: 'IDLE', opened_at: null, opened_by: null, closed_at: null, applications: [] },
          locked_at: null,
          lock_source: null,
          lock_snapshot: null,
          lock_delay_seconds: null,
          closes_at: fixed ? this.iso(fixed) : t.closes_at,
          close_time_ist: fixed ? null : t.close_time_ist,
          arrival_cutoff_at: fixed ? this.iso(nextIstTime(t.arrival_cutoff_ist, fixed)) : t.arrival_cutoff_at,
        });
        for (const q of item.quotes) {
          delete q.result;
          delete q.awarded_qty;
        }
      });
      indent.window.reopened_by = actor.email;
      this._syncWindow(indent);
      await this.store.put('indents', indent);
      await this.audit(actor, 'WINDOW_REOPENED', {
        severity: 'warning',
        title: `Bidding re-opened for ${lockedLines.length} line(s)`,
        message: `${hadAwards} award(s) and their Round 2 activity cleared. Next cut-off ${fmtIst(Date.parse(indent.window.next_close_at))} IST.`,
        indent,
        data: { cleared_awards: hadAwards, skus: lockedLines.map((i) => i.sku_code) },
      });
      this.notifier.vendors(
        this.vendors().filter((v) => this.vendorServesCity(v, indent.city)).map((v) => v.id),
        { title: 'Bidding re-opened', body: `You can revise quotes until ${fmtIst(Date.parse(indent.window.next_close_at))}.`, tag: `indent-${indent.id}` },
      );
      return indent;
    });
  }

  // ------------------------------------------------------------------ post-cut-off releases
  releaseAward(actor, { award_id, qty, reason }) {
    return this.mutate(async () => {
      const vendor = this.vendor(actor.vendor_id);
      const indent = this.activeIndents().find((ind) => ind.items.some((i) => i.awards.some((a) => a.id === award_id)));
      const item = indent?.items.find((i) => i.awards.some((a) => a.id === award_id));
      const award = item?.awards.find((a) => a.id === award_id);
      if (!award || award.vendor_id !== vendor?.id) throw notFound('Order not found');
      const open = round3(award.qty - award.released_qty);
      if (open <= 0) throw conflict('This order is already fully released');
      const q = qty === undefined || qty === null || qty === '' ? open : round3(this._num(qty, 'Quantity'));
      if (q > open) throw bad(`You can release at most ${open} ${item.unit}`);
      const why = String(reason || '').trim();
      if (!why) throw bad('Please give a reason');
      const at = this.iso();
      award.released_qty = round3(award.released_qty + q);
      award.releases.push({ qty: q, reason: why.slice(0, 200), at });
      const d = this.deriveItem(indent, item);
      const autoR2 = this.settings().auto_round2_on_gap && !indent.round2_final && !item.round2.stopped; // FR-50 AC2; FR-47: a staff stop is not undone automatically
      const r2opened = autoR2 && item.round2.status !== 'ACTIVE';
      if (autoR2) this._openR2(item, actor, at);
      await this.store.put('indents', indent);
      await this.audit(actor, 'RELEASE_POSTLOCK', {
        severity: 'critical',
        title: `Shortfall: ${vendor.name} released ${q} ${item.unit} ${item.item_name}`,
        message: `Reason: ${why}. Gap now ${d.remaining} ${item.unit}.${r2opened ? ' Round 2 opened automatically.' : ''}`,
        indent,
        sku_code: item.sku_code,
        data: { vendor_id: vendor.id, award_id, qty: q, remaining: d.remaining },
      });
      this.notifier.staff({
        severity: 'critical',
        title: `Shortfall: ${item.item_name} −${q} ${item.unit}`,
        body: `${vendor.name}: ${why}. Gap ${d.remaining} ${item.unit}.${autoR2 ? ' Round 2 is open.' : indent.round2_final ? ' Round 2 is closed for good: call suppliers to re-source.' : ' Open Round 2 to re-source.'}`,
        tag: `release-${item.sku_code}`,
      }, indent.city);
      if (autoR2) this._notifyR2(indent, [item], vendor.id);
      return { award, remaining: d.remaining };
    });
  }

  // ------------------------------------------------------------------ Round 2 (Fastest Finger First)
  _openR2(item, actor, at) {
    if (!item.matched || !item.locked_at) return false;
    if (item.round2.status === 'ACTIVE') return false;
    Object.assign(item.round2, { status: 'ACTIVE', opened_at: at, opened_by: actor.email, closed_at: null, stopped: false });
    return true;
  }
  _notifyR2(indent, items, exceptVendor) {
    for (const item of items) {
      const d = this.deriveItem(indent, item);
      if (d.remaining <= 0) continue;
      this.notifier.vendors(
        this.catalogVendorsFor(item, { except: exceptVendor, city: indent.city }).map((v) => v.id),
        { title: `Round 2: ${item.item_name} ${d.remaining} ${item.unit} needed`, body: `First to apply is reviewed first.${tgt(item)}`, tag: `r2-${item.sku_code}` },
      );
    }
  }

  openRound2(actor, { indent_id, sku_codes } = {}) {
    return this.mutate(async () => {
      const indent = this._requireIndent(actor, indent_id);
      if (indent.round2_final) throw conflict('Round 2 is closed for good for this indent'); // FR-50 AC2
      const targets = indent.items.filter((i) => i.matched && i.locked_at && (!sku_codes?.length || sku_codes.includes(i.sku_code)) && this.deriveItem(indent, i).remaining > 0);
      if (!targets.length) throw conflict('No shortfall to re-offer among lines past their cut-off');
      const at = this.iso();
      const opened = targets.filter((i) => this._openR2(i, actor, at));
      if (!opened.length) throw conflict('Round 2 is already open for these SKUs');
      await this.store.put('indents', indent);
      await this.audit(actor, 'ROUND2_OPENED', { severity: 'warning', title: `Round 2 opened for ${opened.length} SKU(s)`, message: opened.map((i) => i.item_name).join(', '), indent, data: { skus: opened.map((i) => i.sku_code) } });
      this._notifyR2(indent, opened);
      return { opened: opened.map((i) => i.sku_code) };
    });
  }

  closeRound2(actor, { indent_id, sku_code }) {
    return this.mutate(async () => {
      const indent = this._requireIndent(actor, indent_id);
      const item = this._item(indent, sku_code);
      if (item.round2.status !== 'ACTIVE') throw conflict('Round 2 is not open for this SKU');
      this._closeR2(item, 'CLOSED_BY_SOURCING');
      item.round2.stopped = true; // FR-47: stays closed until staff open it again
      await this.store.put('indents', indent);
      await this.audit(actor, 'ROUND2_CLOSED', { title: `Round 2 closed: ${item.item_name}`, indent, sku_code });
      return { ok: true };
    });
  }
  /** FR-47: end Round 2 for every open item of the indent; accepted offers stay, waiting suppliers are told. */
  /** FR-47; with `final` (FR-50 AC2) Round 2 also cannot open again for this indent. */
  stopRound2(actor, { indent_id, final: finalFlag }) {
    const final = finalFlag === true; // an irreversible step: only a real true
    return this.mutate(async () => {
      const indent = this._requireIndent(actor, indent_id);
      const items = indent.items.filter((i) => i.round2.status === 'ACTIVE');
      if (final) {
        if (indent.round2_final) throw conflict('Round 2 is already closed for good');
        const bidding = indent.items.filter((i) => !i.locked_at).length;
        if (bidding) throw conflict(`${bidding} line(s) are still in bidding. Close Round 2 for good after the last cut-off.`);
        indent.round2_final = { at: this.iso(), by: actor.email };
      } else if (!items.length) throw conflict('Round 2 is not open for any item');
      for (const item of items) {
        const waiting = this.pendingQueue(item).map((a) => a.vendor_id);
        this._closeR2(item, 'STOPPED_BY_SOURCING');
        item.round2.stopped = true;
        this.notifier.vendors(waiting, { title: `Round 2 closed: ${item.item_name}`, body: 'Pluckk no longer needs this. Your application is closed.', tag: `r2stop-${item.sku_code}` });
      }
      await this.store.put('indents', indent);
      await this.audit(actor, final ? 'ROUND2_FINAL' : 'ROUND2_STOPPED', { severity: 'warning', title: final ? `Round 2 closed for good${items.length ? ` (${items.length} SKU(s) stopped)` : ''}` : `Round 2 stopped for ${items.length} SKU(s)`, message: items.map((i) => i.item_name).join(', '), indent });
      return { stopped: items.map((i) => i.sku_code), final: Boolean(final) };
    });
  }

  /** FR-48: cancel a wrong indent before any line is awarded; it stays in history as Cancelled and suppliers who quoted are told. */
  cancelIndent(actor, { indent_id, reason }) {
    return this.mutate(async () => {
      const indent = this._requireIndent(actor, indent_id);
      const why = String(reason || '').trim().slice(0, 300);
      if (why.length < 3) throw bad('Give a reason for cancelling');
      if (indent.items.some((i) => i.locked_at))
        throw conflict('Some lines are already awarded and suppliers are buying. Cancel only works before the first cut-off: upload a new indent to replace it, or call the suppliers.');
      const quoted = [...new Set(indent.items.flatMap((i) => i.quotes.filter((q) => q.status === 'ACTIVE').map((q) => q.vendor_id)))];
      Object.assign(indent, { status: 'CANCELLED', closed_at: this.iso(), closed_by: actor.email, cancel_reason: why });
      await this.store.put('indents', indent);
      await this.audit(actor, 'INDENT_CANCELLED', { severity: 'warning', title: `Indent ${indent.number} cancelled`, message: why, indent, data: { suppliers_quoted: quoted.length } });
      this.notifier.vendors(quoted, { title: `Indent ${indent.number} cancelled`, body: `Pluckk cancelled tonight's ${indent.city} indent. Your quotes are void and nothing will be ordered from it.`, tag: `cancel-${indent.id}` });
      return { cancelled: indent.id, suppliers_alerted: quoted.length };
    });
  }

  _closeR2(item, reason) {
    item.round2.status = 'CLOSED';
    item.round2.closed_at = this.iso();
    for (const a of item.round2.applications) if (a.status === 'PENDING') Object.assign(a, { status: 'NOT_NEEDED', note: reason });
  }

  pendingQueue(item) {
    return item.round2.applications.filter((a) => a.status === 'PENDING').sort((a, b) => a.received_at.localeCompare(b.received_at) || a.seq - b.seq);
  }

  applyRound2(actor, { indent_id, sku_code, qty, rate }) {
    return this.mutate(async () => {
      const receivedMs = this.now(); // server time is the only clock that counts for "fastest"
      const vendor = this.vendor(actor.vendor_id);
      if (!vendor || vendor.active === false) throw forbidden('Supplier account is not active');
      const indent = this._requireIndent(actor, indent_id);
      const item = this._item(indent, String(sku_code || '').toUpperCase());
      if (!this.carries(vendor, item) || !this.vendorServesCity(vendor, indent.city)) throw forbidden('This item is not in your supply catalogue');
      if (item.round2.status !== 'ACTIVE') throw conflict('Round 2 is not open for this item');
      const d = this.deriveItem(indent, item);
      if (d.remaining <= 0) throw conflict('This item is already covered');
      if (item.round2.applications.some((a) => a.vendor_id === vendor.id && a.status === 'PENDING')) throw conflict('You already have an application waiting for this item');
      const q = round3(this._num(qty, 'Quantity'));
      if (q > d.remaining) throw bad(`Only ${d.remaining} ${item.unit} is needed`);
      const r = round2(this._num(rate, 'Rate'));
      this._rateCheck(item, r);
      const app = { id: newId('r2'), seq: ++this.r2seq, vendor_id: vendor.id, vendor_name: vendor.name, qty: q, rate: r, received_at: this.iso(receivedMs), status: 'PENDING', reviewed_at: null, reviewed_by: null, accepted_qty: 0, note: null };
      item.round2.applications.push(app);
      const position = this.pendingQueue(item).findIndex((a) => a.id === app.id) + 1;
      await this.store.put('indents', indent);
      await this.audit(actor, 'ROUND2_APPLIED', {
        title: `Round 2 application #${position}: ${vendor.name} · ${item.item_name}`,
        message: `${q} ${item.unit} @ ₹${r}`,
        indent,
        sku_code: item.sku_code,
        data: { application_id: app.id, vendor_id: vendor.id, qty: q, rate: r, received_at: app.received_at },
      });
      this.notifier.staff({ severity: 'warning', title: `Round 2 applicant: ${item.item_name}`, body: `${vendor.name} offers ${q} ${item.unit} @ ₹${r} (#${position} in queue). Review now.`, tag: `r2app-${item.sku_code}` }, indent.city);
      return { application: app, position };
    });
  }

  withdrawRound2(actor, { application_id }) {
    return this.mutate(async () => {
      for (const indent of this.activeIndents()) {
        for (const item of indent.items) {
          const app = item.round2.applications.find((a) => a.id === application_id);
          if (!app) continue;
          if (app.vendor_id !== actor.vendor_id) throw forbidden();
          if (app.status !== 'PENDING') throw conflict('Application already reviewed');
          Object.assign(app, { status: 'WITHDRAWN', reviewed_at: this.iso() });
          await this.store.put('indents', indent);
          await this.audit(actor, 'ROUND2_WITHDRAWN', { title: `Round 2 application withdrawn: ${app.vendor_name}`, indent, sku_code: item.sku_code });
          return { application: app };
        }
      }
      throw notFound('Application not found');
    });
  }

  reviewRound2(actor, { indent_id, sku_code, application_id, action, note }) {
    return this.mutate(async () => {
      const indent = this._requireIndent(actor, indent_id);
      const item = this._item(indent, sku_code);
      const queue = this.pendingQueue(item);
      const app = item.round2.applications.find((a) => a.id === application_id);
      if (!app) throw notFound('Application not found');
      if (app.status !== 'PENDING') throw conflict(`Application is already ${app.status.toLowerCase()}`);
      // BRD: ranked strictly by arrival; rejection passes the slot to the next applicant.
      if (queue[0]?.id !== app.id) throw conflict(`Review ${queue[0].vendor_name}'s earlier application first (arrival order).`);
      const at = this.iso();
      if (action === 'ACCEPT') {
        const d = this.deriveItem(indent, item);
        if (d.remaining <= 0) throw conflict('Item is already covered');
        const q = round3(Math.min(app.qty, d.remaining));
        Object.assign(app, { status: 'ACCEPTED', accepted_qty: q, reviewed_at: at, reviewed_by: actor.email, note: note || null });
        item.awards.push({ id: newId('aw'), vendor_id: app.vendor_id, vendor_name: app.vendor_name, qty: q, rate: app.rate, source: 'ROUND2', rank: null, awarded_at: at, released_qty: 0, releases: [], application_id: app.id });
        const after = this.deriveItem(indent, item);
        if (after.remaining <= 0) this._closeR2(item, 'Requirement covered');
        await this.store.put('indents', indent);
        await this.audit(actor, 'ROUND2_ACCEPTED', {
          severity: 'success',
          title: `Round 2 accepted: ${app.vendor_name} · ${item.item_name}`,
          message: `${q} ${item.unit} @ ₹${app.rate}. Gap now ${after.remaining} ${item.unit}.`,
          indent,
          sku_code: item.sku_code,
          data: { application_id: app.id, vendor_id: app.vendor_id, qty: q, rate: app.rate },
        });
        this.notifier.vendors([app.vendor_id], {
          title: `Accepted: ${item.item_name} ${q} ${item.unit}`,
          body: `@ ₹${app.rate}/${item.unit}. Deliver to ${indent.delivery.hub} by ${item.arrival_cutoff_ist}.`,
          tag: `r2res-${app.id}`,
        });
        return { application: app, remaining: after.remaining };
      }
      if (action === 'REJECT') {
        Object.assign(app, { status: 'REJECTED', reviewed_at: at, reviewed_by: actor.email, note: note || null });
        await this.store.put('indents', indent);
        await this.audit(actor, 'ROUND2_REJECTED', { severity: 'warning', title: `Round 2 rejected: ${app.vendor_name} · ${item.item_name}`, message: note || '', indent, sku_code: item.sku_code, data: { application_id: app.id, vendor_id: app.vendor_id } });
        this.notifier.vendors([app.vendor_id], { title: `Not accepted: ${item.item_name}`, body: note || 'Pluckk chose another offer this time.', tag: `r2res-${app.id}` });
        return { application: app };
      }
      throw bad('action must be ACCEPT or REJECT');
    });
  }

  sendSos(actor, { indent_id, sku_code }) {
    return this.mutate(async () => {
      const indent = this._requireIndent(actor, indent_id);
      const item = this._item(indent, sku_code);
      const d = this.deriveItem(indent, item);
      if (d.remaining <= 0) throw conflict('Item is already covered');
      if (item.locked_at && indent.round2_final) throw conflict('Round 2 is closed for good for this indent'); // FR-50 AC2
      const targets = this.catalogVendorsFor(item, { city: indent.city });
      this.notifier.vendors(
        targets.map((v) => v.id),
        { title: item.locked_at ? `URGENT: ${item.item_name} ${d.remaining} ${item.unit}` : `URGENT: ${item.item_name}`, body: `${tgt(item).trim()} ${item.locked_at ? 'Apply in Round 2 now.' : 'Quote now.'}`.trim(), tag: `sos-${item.sku_code}` },
      );
      await this.audit(actor, 'SOS_SENT', { severity: 'warning', title: `SOS sent: ${item.item_name} (${d.remaining} ${item.unit})`, message: `To ${targets.length} catalogue-matched supplier(s)`, indent, sku_code });
      return { sent_to: targets.length };
    });
  }

  // ------------------------------------------------------------------ demo reset (admin, DEMO_MODE only)
  resetDemo(actor) {
    return this.mutate(async () => {
      for (const i of this.store.all('indents')) await this.store.remove('indents', i.id);
      await this.audit(actor, 'DEMO_RESET', { severity: 'warning', title: 'Demo data reset: all indents removed', city: '*' });
      return { ok: true };
    });
  }
}
