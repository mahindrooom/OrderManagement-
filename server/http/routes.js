// REST API. Every route declares who may call it; identity comes only from the signed token,
// never from a vendor_id in the request body (the old API trusted the body, so anyone could
// quote, release or apply as any supplier).
import express from 'express';
import multer from 'multer';
import { AppError } from '../services/engine.js';
import { readIndentFile, validateIndentRows, validatePriceRows, priceLookup, priceWarnings, normaliseKeys, groupKey } from '../domain/indentParse.js';
import { fmtIst, istDateTime } from '../domain/time.js';
import { cityGap, findCity } from '../domain/timing.js';
import { staffBoard, vendorBoard, vendorHistory, vendorDirectory, indentHistory, publicSettings, summarise, indentKpis } from '../services/views.js';
import { publicUser, resolveRole } from '../services/auth.js';
import { round2, round3, splitAwards } from '../domain/allocation.js';

const STAFF = ['ADMIN', 'SOURCING'];

export function buildRouter({ engine, auth, notifier, store, cfg, emailLogin }) {
  const r = express.Router();
  r.use(express.json({ limit: '1mb' })); // T-032: here, so a malformed body reaches the JSON error handler below
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

  const wrap = (fn) => async (req, res, next) => {
    try {
      const out = await fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (e) {
      next(e);
    }
  };
  const authed = (roles) => (req, _res, next) => {
    const h = req.headers.authorization || '';
    const user = auth.userFromToken(h.startsWith('Bearer ') ? h.slice(7) : null);
    if (!user) return next(new AppError(401, 'Please sign in again'));
    if (roles && !roles.includes(user.role)) return next(new AppError(403, 'Your role cannot do this'));
    req.user = user;
    next();
  };
  const staff = authed(STAFF);
  const admin = authed(['ADMIN']);
  const vendor = authed(['VENDOR']);
  const anyone = authed(null);

  // FR-30: login-code requests per client IP, on top of the per-email resend throttle.
  const hits = new Map();
  const ipLimit = (req, _res, next) => {
    const now = Date.now();
    const key = `${req.path.toLowerCase().replace(/\/+$/, '')}|${req.ip}`; // T-032: /Verify-OTP/ shares the /verify-otp bucket
    const recent = (hits.get(key) || []).filter((t) => now - t < cfg.otpIpWindowMs);
    if (recent.length >= cfg.otpIpLimit) return next(new AppError(429, 'Too many login attempts from this network. Try again in a few minutes.'));
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 10_000) for (const [k, ts] of hits) if (now - ts.at(-1) >= cfg.otpIpWindowMs) hits.delete(k); // T-032: bounded memory
    next();
  };
  const readUpload = (req) => {
    if (!req.file) throw new AppError(400, 'Attach a CSV file');
    try {
      return readIndentFile(req.file.buffer, req.file.originalname);
    } catch (e) {
      throw new AppError(400, `Could not read the file: ${e.message}`);
    }
  };

  // ---------------------------------------------------------------- auth
  r.post('/auth/request-otp', ipLimit, wrap((req) => auth.requestOtp(req.body?.email)));
  // FR-03 AC4: the login screen asks which methods exist; email codes only when they can be delivered.
  r.get('/auth/config', wrap(() => ({
    google_client_id: cfg.googleClientId || null,
    vendor_form_url: cfg.vendorFormUrl || null, // FR-34
    email_login: emailLogin,
    demo_logins: cfg.demoLogins.map((email) => ({ email, role: resolveRole(email, cfg) })),
    cities: engine.settings().cities.map((c) => c.name), // for the supplier application form (FR-32)
  })));
  r.post('/auth/apply', ipLimit, wrap((req) => auth.submitApplication(req.body?.apply_token, req.body?.form)));
  r.post('/auth/demo', wrap((req) => auth.loginDemo(req.body?.email)));
  r.post('/auth/google', ipLimit, wrap((req) => auth.loginWithGoogle(req.body?.credential)));
  r.post('/auth/verify-otp', ipLimit, wrap((req) => auth.verifyOtp(req.body?.email, req.body?.code)));
  r.post('/auth/logout', anyone, wrap((req) => auth.logout(req.user, { all: req.body?.all === true, endpoint: req.body?.endpoint }))); // QA T-018: Sign out ends the login on the server too
  r.get('/auth/me', anyone, wrap((req) => ({ user: publicUser(req.user), token: auth.issue(req.user) }))); // FR-46 AC3: renewed on each app open
  r.put('/me/cities', anyone, wrap((req) => engine.setMyCities(req.user, req.body?.cities))); // FR-37

  // client_ip + forwarded_hops let the deployer check TRUST_PROXY: client_ip must be the caller's own public IP (FR-30).
  r.get('/health', wrap((req) => ({ ok: true, store: store.kind, time: new Date().toISOString(), client_ip: req.ip, forwarded_hops: String(req.headers['x-forwarded-for'] || '').split(',').filter((s) => s.trim()).length })));

  // ---------------------------------------------------------------- shared reads
  r.get('/sku-master', anyone, wrap((req) => {
    const all = store.all('skus').sort((a, b) => a.category.localeCompare(b.category) || a.item_name.localeCompare(b.item_name));
    const withGroup = all.map((s) => ({ ...s, group_key: groupKey(s.item_name, s.unit) }));
    return req.user.role === 'VENDOR' ? withGroup.filter((s) => s.active !== false).map(({ sku_code, item_name, category, unit, mandi_spec, group_key }) => ({ sku_code, item_name, category, unit, mandi_spec, group_key })) : withGroup;
  }));

  // ---------------------------------------------------------------- notifications
  r.get('/push/public-key', wrap(() => ({ publicKey: notifier.publicKey })));
  r.post('/push/subscribe', anyone, wrap(async (req) => {
    await notifier.subscribe(req.user, req.body?.subscription);
    return { ok: true };
  }));
  r.post('/push/test', anyone, wrap(async (req) => {
    const result = await notifier.test(req.user);
    if (!result.sent && !result.failed) throw new AppError(409, 'This login has no phone registered for alerts. Tap "Turn on alerts" first.');
    return result;
  }));
  r.post('/push/unsubscribe', anyone, wrap(async (req) => {
    await notifier.unsubscribe(req.user, req.body?.endpoint);
    return { ok: true };
  }));

  // ---------------------------------------------------------------- supplier
  r.get('/vendor/board', vendor, wrap((req) => vendorBoard(engine, req.user, req.query.city)));
  r.get('/vendor/history', vendor, wrap((req) => ({ orders: vendorHistory(engine, req.user.vendor_id) })));
  r.put('/vendor/catalog', vendor, wrap(async (req) => ({ supplied_skus: await engine.setCatalog(req.user, req.user.vendor_id, req.body?.supplied_skus, req.body?.was) })));
  r.post('/vendor/quotes', vendor, wrap((req) => engine.submitQuote(req.user, req.body || {})));
  r.post('/vendor/quotes/withdraw', vendor, wrap((req) => engine.withdrawQuote(req.user, req.body || {})));
  r.post('/vendor/release', vendor, wrap((req) => engine.releaseAward(req.user, req.body || {})));
  r.post('/vendor/round2/apply', vendor, wrap((req) => engine.applyRound2(req.user, req.body || {})));
  r.post('/vendor/round2/withdraw', vendor, wrap((req) => engine.withdrawRound2(req.user, req.body || {})));

  // ---------------------------------------------------------------- staff: live indent
  r.get('/staff/board', staff, wrap((req) => staffBoard(engine, req.user, req.query.city)));

  r.post('/staff/indents/preview', staff, upload.single('file'), wrap((req) => {
    let raw;
    try {
      raw = req.file ? readIndentFile(req.file.buffer, req.file.originalname) : req.body?.rows;
    } catch (e) {
      throw new AppError(400, `Could not read the file: ${e.message}`);
    }
    if (!Array.isArray(raw) || !raw.length) throw new AppError(400, 'The file has no rows');
    const cities = engine.userCities(req.user); // FR-37: only cities this user works in
    // Default the city from the file name, e.g. indent_inventory_import_2026-12-01_mumbai.csv
    const guess = cities.find((c) => (req.file?.originalname || '').toLowerCase().includes(c.toLowerCase()));
    const city = cities.find((c) => c.toLowerCase() === String(req.body?.city || '').toLowerCase()) || guess || cities[0];
    const prices = engine.cityPrices(city); // FR-52
    const out = validateIndentRows(raw, engine.skuMap(), prices ? priceLookup(prices.rows) : undefined);
    out.warnings.push(...priceWarnings(out, city, prices, engine.now(), fmtIst));
    const timing = engine.planTiming(out.rows, city);
    const cfgCity = findCity(engine.settings(), city);
    const rows = out.rows.map((r, i) => ({ ...r, close_time_ist: timing[i].close_time_ist, closes_at: timing[i].closes_at, arrival_cutoff_ist: timing[i].arrival_cutoff_ist, timing_source: timing[i].source, catalogue_vendors: engine.catalogVendorsFor(r, { city }).length }));
    const noSupplier = rows.filter((r) => r.catalogue_vendors === 0).length;
    if (noSupplier) out.warnings.push(`${noSupplier} line(s) are not in any ${city} supplier's catalogue yet — nobody will see them until a catalogue includes them.`);
    return { ...out, rows, city, cities, delivery_hub: cfgCity?.delivery_hub, blocked: cityGap(cfgCity), filename: req.file?.originalname || null };
  }));

  r.post('/staff/indents', staff, wrap(async (req) => {
    const { rows, title, city, delivery_hub, replace } = req.body || {};
    // Re-validate on commit; never trust rows edited on the client.
    const prices = engine.cityPrices(city); // FR-52: rows sent without a preview get the same targets
    const v = validateIndentRows(Array.isArray(rows) ? rows : [], engine.skuMap(), prices ? priceLookup(prices.rows) : undefined);
    if (v.errors.length) throw new AppError(400, `Fix these rows first: ${v.errors.slice(0, 5).join('; ')}`);
    const indent = await engine.createIndent(req.user, { rows: v.rows, title, city, delivery_hub, replace: Boolean(replace) });
    return { id: indent.id, number: indent.number, new_skus: indent.new_skus.length, warnings: v.warnings };
  }));

  // ---------------------------------------------------------------- staff: daily prices (FR-52)
  r.get('/staff/prices', staff, wrap((req) => {
    const city = engine.priceCity(req.user, req.query.city);
    return engine.cityPrices(city) || { city, uploaded_at: null, rows: [] };
  }));
  r.post('/staff/prices/preview', staff, upload.single('file'), wrap((req) => {
    const city = engine.priceCity(req.user, req.body?.city);
    const raw = readUpload(req);
    if (!raw.some((row) => normaliseKeys(row || {}).target_rate !== undefined)) throw new AppError(400, 'The file needs a sku_code and a price column');
    const out = validatePriceRows(raw, engine.skuMap());
    const file = req.file.originalname.toLowerCase();
    const named = engine.settings().cities.map((c) => c.name).find((c) => file.includes(c.toLowerCase()));
    if (named && named !== city) out.warnings.unshift(`The file name says ${named}, but these prices will be saved for ${city}.`);
    return { ...out, city };
  }));
  r.post('/staff/prices', staff, wrap((req) => engine.setPrices(req.user, req.body || {})));

  r.post('/staff/window/lock', staff, wrap(async (req) => {
    await engine.lockWindow(req.user, 'MANUAL', req.body?.indent_id);
    return { ok: true };
  }));
  r.post('/staff/window/reopen', staff, wrap(async (req) => {
    await engine.reopenWindow(req.user, req.body || {});
    return { ok: true };
  }));
  r.post('/staff/round2/open', staff, wrap((req) => engine.openRound2(req.user, req.body || {})));
  r.post('/staff/round2/stop', staff, wrap((req) => engine.stopRound2(req.user, req.body || {}))); // FR-47
  r.post('/staff/indents/:id/cancel', staff, wrap((req) => engine.cancelIndent(req.user, { indent_id: req.params.id, reason: req.body?.reason }))); // FR-48
  r.post('/staff/round2/close', staff, wrap((req) => engine.closeRound2(req.user, req.body || {})));
  r.post('/staff/round2/review', staff, wrap((req) => engine.reviewRound2(req.user, req.body || {})));
  r.post('/staff/sos', staff, wrap((req) => engine.sendSos(req.user, req.body || {})));

  r.get('/staff/indents', staff, wrap((req) => ({ indents: indentHistory(engine, req.user) })));
  r.get('/staff/indents/:id', staff, wrap((req) => {
    const indent = loadIndent(engine, req.params.id, req.user);
    return { indent, summary: summarise(engine, indent), kpis: indentKpis(engine, indent) };
  }));
  r.get('/staff/indents/:id/po.csv', staff, wrap((req, res) => sendCsv(res, poCsv(engine, req.params.id, req.user), `PO-${req.params.id}`)));
  r.get('/staff/indents/:id/wms-po.csv', staff, wrap((req, res) => { // FR-53
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send(wmsPoCsv(engine, req.params.id, req.user));
  }));
  r.get('/staff/indents/:id/summary.csv', staff, wrap((req, res) => sendCsv(res, summaryCsv(engine, req.params.id, req.user), `SKU-summary-${req.params.id}`)));

  r.get('/staff/audit', staff, wrap(async (req) => ({
    entries: await store.queryAudit({
      indentId: req.query.indent_id || undefined,
      type: req.query.type || undefined,
      sku: req.query.sku || undefined,
      before: req.query.before || undefined,
      limit: Math.min(Number(req.query.limit) || 100, 500),
      // FR-42 AC1: Sourcing sees their city's entries and every-city ones; Admin sees all.
      cities: req.user.role === 'ADMIN' ? undefined : [...engine.userCities(req.user).map((c) => c.toLowerCase()), '*'],
    }),
  })));

  // ---------------------------------------------------------------- staff: suppliers
  r.get('/staff/vendors', staff, wrap((req) => ({ vendors: vendorDirectory(engine).filter((v) => engine.canManageVendorCity(req.user, v.cities)) }))); // FR-40 AC4
  r.post('/staff/vendors', staff, wrap((req) => engine.onboardVendor(req.user, req.body || {})));
  r.patch('/staff/vendors/:id', staff, wrap((req) => engine.updateVendor(req.user, req.params.id, req.body || {})));
  r.delete('/staff/vendors/:id', staff, wrap((req) => engine.removeVendor(req.user, req.params.id))); // FR-44
  r.put('/staff/vendors/:id/catalog', staff, wrap(async (req) => ({ supplied_skus: await engine.setCatalog(req.user, req.params.id, req.body?.supplied_skus, req.body?.was) })));
  r.get('/staff/applications', staff, wrap((req) => ({ applications: store.all('applications').filter((a) => engine.canManageVendorCity(req.user, a.cities)).sort((a, b) => b.created_at.localeCompare(a.created_at)).map(({ google_sub, ...a }) => a) })));
  r.post('/staff/applications/:id/review', staff, wrap((req) => engine.reviewApplication(req.user, req.params.id, req.body || {})));
  r.post('/staff/vendors/import', staff, upload.single('file'), wrap((req) => engine.importVendors(req.user, readUpload(req).map((row) => {
    const l = Object.fromEntries(Object.entries(row).map(([k, v]) => [String(k).replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, '_'), v]));
    return { name: l.name, email: l.email, phone: l.phone, cities: l.cities, sku_codes: l.sku_codes, vendor_code: l.vendor_code };
  }))));
  r.put('/staff/vendors/:id/ratings', admin, wrap(async (req) => ({ ratings: await engine.setRatings(req.user, req.params.id, req.body || {}) })));

  // ---------------------------------------------------------------- admin
  r.post('/admin/sku-master/import', admin, upload.single('file'), wrap((req) => engine.importSkus(req.user, readUpload(req).map(normaliseKeys))));
  // FR-51: headers in any case, with spaces or underscores; sku_code also accepted as "sku" or "code"
  r.post('/admin/sku-master/bulk-update', admin, upload.single('file'), wrap((req) => engine.bulkUpdateSkus(req.user, readUpload(req).map((row) => {
    const l = Object.fromEntries(Object.entries(row).map(([k, v]) => [String(k).replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, '_'), v]));
    return { sku_code: l.sku_code ?? l.sku ?? l.code, category: l.category, benchmark_rate: l.benchmark_rate };
  }))));
  r.post('/admin/sku-master', admin, wrap((req) => engine.upsertSku(req.user, req.body || {})));
  r.put('/staff/cities/:name', staff, wrap((req) => engine.updateCity(req.user, req.params.name, req.body || {}))); // FR-45
  r.get('/admin/settings', staff, wrap((req) => ({ my_cities: engine.userCities(req.user), settings: publicSettings(engine.settings(), req.user.role === 'ADMIN' ? null : engine.userCities(req.user)), admin_emails: cfg.adminEmails, store: store.kind, demo_mode: cfg.demoMode, otp_dev_echo: cfg.otpDevEcho })));
  r.get('/admin/staff', admin, wrap(() => ({ users: engine.staffUsers() }))); // FR-40 AC2
  r.post('/admin/staff', admin, wrap((req) => {
    if (cfg.adminEmails.includes(String(req.body?.email || '').trim().toLowerCase())) throw new AppError(409, 'This email is an Admin');
    return engine.addStaff(req.user, req.body || {}); // FR-43
  }));
  r.patch('/admin/staff/:id', admin, wrap((req) => {
    if (typeof req.body?.active !== 'boolean') throw new AppError(400, 'active must be true or false');
    return engine.setStaffActive(req.user, req.params.id, req.body.active);
  }));
  r.put('/admin/staff/:id/city', admin, wrap((req) => engine.setStaffCity(req.user, req.params.id, req.body?.cities)));
  r.put('/admin/settings', admin, wrap(async (req) => ({ settings: publicSettings(await engine.updateSettings(req.user, req.body || {})) })));
  r.post('/admin/demo-reset', admin, wrap(async (req) => {
    if (!cfg.demoMode) throw new AppError(403, 'Demo reset is disabled (DEMO_MODE=false)');
    return engine.resetDemo(req.user);
  }));

  r.use((req, _res, next) => next(new AppError(404, `No API route ${req.method} ${req.path}`)));
  // eslint-disable-next-line no-unused-vars
  r.use((err, _req, res, _next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
    if (status >= 500) console.error('[api]', err);
    // AppError messages are written for users (e.g. the 503 "check SMTP" on login); hide only unexpected crashes.
    res.status(status).json({ ...(err instanceof AppError && err.data ? err.data : {}), error: err instanceof AppError ? err.message : status >= 500 ? 'Server error. Please retry.' : err.message });
  });
  return r;
}

// ---------------------------------------------------------------- CSV exports (FR-23)
const safe = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Block spreadsheet formula injection, but leave phone numbers like +91… alone.
  return typeof v !== 'number' && (/^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !/^[+-]?[\d\s().]+$/.test(s))) ? `'${s}` : s;
};
const cell = (v) => {
  const s = safe(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows) => '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
function sendCsv(res, rows, name) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
  res.send(toCsv(rows));
}
function loadIndent(engine, id, user) {
  const indent = id === 'current' ? engine.activeIndents().find((i) => engine.canManageCity(user, i.city)) : engine.store.get('indents', id);
  if (!indent) throw new AppError(404, 'Indent not found');
  if (!engine.canManageCity(user, indent.city)) throw new AppError(403, `You do not work in ${indent.city}.`); // FR-37 AC2
  return indent;
}

/** One line per supplier per SKU — what the DC receives against. */
function poCsv(engine, id, user) {
  const indent = loadIndent(engine, id, user);
  const rows = [['PO / Indent', 'City', 'Business date', 'Supplier', 'Supplier phone', 'SKU code', 'Item', 'Unit', 'Qty', 'Rate (Rs)', 'Amount (Rs)', 'Target rate (Rs)', 'Above target', 'Award source', 'Delivery hub', 'Arrival cut-off (IST)']];
  for (const item of indent.items) {
    const split = splitAwards(item.components || [item], item.awards);
    for (const a of item.awards) {
      const v = engine.vendor(a.vendor_id);
      const hasT = item.target_rate !== null && item.target_rate !== undefined;
      for (const part of split.get(a.id)) {
        rows.push([indent.number, indent.city || '', indent.business_date, v?.name || a.vendor_name, v?.phone || '', part.sku_code, item.item_name, item.unit, part.qty, a.rate, round2(part.qty * a.rate), hasT ? item.target_rate : '', hasT ? (a.rate > item.target_rate ? 'YES' : 'NO') : '', a.source === 'ROUND2' ? 'Round 2' : 'L1 (cut-off)', indent.delivery?.hub, item.arrival_cutoff_ist || indent.delivery?.arrival_cutoff_ist]);
      }
    }
  }
  return rows;
}

/** FR-53 (D-025): the layout of Pluckk's own po_master_dump: no byte-order mark, text quoted, empty cells bare. */
function wmsPoCsv(engine, id, user) {
  const indent = loadIndent(engine, id, user);
  const byKey = new Map(); // supplier + SKU + rate -> row: a Round 2 award at the same rate adds to the first
  for (const item of indent.items) {
    const split = splitAwards(item.components || [item], item.awards);
    const due = item.arrival_cutoff_at ? istDateTime(Date.parse(item.arrival_cutoff_at)) : '';
    for (const a of item.awards) {
      const v = engine.vendor(a.vendor_id);
      for (const part of split.get(a.id)) {
        const key = `${a.vendor_id}|${part.sku_code}|${a.rate}`;
        const row = byKey.get(key);
        if (row) row[6] = round3(row[6] + part.qty);
        else byKey.set(key, [v?.name || a.vendor_name, v?.vendor_code, due, part.sku_code, item.item_name, a.rate, part.qty, item.unit, '', '']);
      }
    }
  }
  const supplier = (key) => key.split('|')[0];
  const rows = [...byKey].sort(([k, x], [l, y]) => x[0].localeCompare(y[0]) || supplier(k).localeCompare(supplier(l))).map(([, row]) => row); // one supplier's rows together
  rows.unshift(['Vendor_Name', 'Vendor_Code', 'Expected_Date', 'Sku', 'Item', 'Expected_Price', 'Expected_Quantity', 'Buy_UOM', 'Reason', 'Delivery_Fee']);
  return rows.map((r) => r.map((v) => (typeof v === 'number' || !v ? v ?? '' : `"${safe(v).replace(/"/g, '""')}"`)).join(',')).join('\n');
}

function summaryCsv(engine, id, user) {
  const indent = loadIndent(engine, id, user);
  const rows = [['SKU code', 'Item', 'Category', 'Unit', 'Required', 'Fulfilled', 'Gap', 'Target rate', 'Avg procured rate', 'Bidding cut-off', 'Arrival by', 'Suppliers', 'Status']];
  for (const item of indent.items) {
    const d = engine.deriveItem(indent, item);
    const sup = item.awards.filter((a) => a.qty - a.released_qty > 0).map((a) => `${a.vendor_name} ${round3(a.qty - a.released_qty)}${item.unit} @ ${a.rate}`).join(' | ');
    rows.push([(item.components || [item]).map((c) => c.sku_code).join(' + '), item.item_name, item.category, item.unit, item.required_qty, d.allocated, d.remaining, item.target_rate ?? '', d.avg_rate || '', item.close_time_ist || '', item.arrival_cutoff_ist || '', sup || '—', d.status]);
  }
  return rows;
}
