// FR-25..FR-30 (plan items B1-B3): product import, name+unit catalogue, merged lines,
// smallest-first award split, bulk supplier import, per-IP login-code limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';
import { validateIndentRows } from '../server/domain/indentParse.js';
import { splitAwards } from '../server/domain/allocation.js';
import { staffBoard } from '../server/services/views.js';

const quietLog = { info() {}, warn() {}, error: console.error, log() {} };
const ADMIN = { id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN', name: 'Om' };
const PRODUCTS = [
  { sku_code: 'R-111111103AM', item_name: 'American Sweet Corn', unit: 'ea' },
  { sku_code: 'R-111111103HZ', item_name: 'American Sweet Corn', unit: 'ea' },
  { sku_code: 'R-111111272AA', item_name: 'Papaya Raw', unit: 'ea' },
  { sku_code: 'R-111111272AA-VK', item_name: 'Papaya Raw', unit: 'gm' },
];

async function boot(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', sourcingEmails: ['desk@pluckk.in'], demoMode: false, otpDevEcho: true, otpResendSeconds: 0, smtp: { url: '' }, ...extra };
  let now = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST
  const ctx = await createApp(cfg, { clock: () => now, log: quietLog });
  t.after(() => ctx.close().catch(() => {}));
  return { ctx, engine: ctx.engine, setNow: (iso) => (now = Date.parse(iso)) };
}

test('FR-25 AC1/AC2: product import loads every row, re-import adds no duplicates', async (t) => {
  const { engine } = await boot(t);
  const before = engine.store.all('skus').length;
  const r = await engine.importSkus(ADMIN, PRODUCTS);
  assert.deepEqual([r.rows, r.added], [4, 4]);
  assert.equal(engine.store.all('skus').length, before + 4);
  const again = await engine.importSkus(ADMIN, [...PRODUCTS.slice(0, 3), { ...PRODUCTS[3], item_name: 'Papaya Raw (cut)' }]);
  assert.deepEqual([again.added, again.updated, again.unchanged], [0, 1, 3]);
  assert.equal(engine.store.get('skus', 'R-111111272AA-VK').item_name, 'Papaya Raw (cut)');
});

test('FR-26 AC1/AC2/AC3: catalogue option = name + unit, covering every code with both', async (t) => {
  const { engine } = await boot(t);
  await engine.importSkus(ADMIN, PRODUCTS);
  const v = await engine.onboardVendor(ADMIN, { name: 'V', email: 'v@x.test' });
  await engine.setCatalog(ADMIN, v.id, ['R-111111103AM', 'R-111111272AA']);
  const vendor = engine.vendor(v.id);
  assert.equal(engine.carries(vendor, { sku_code: 'R-111111103HZ' }), true, 'AC1: same name + unit');
  assert.equal(engine.carries(vendor, { sku_code: 'R-111111272AA-VK' }), false, 'AC2: same name, other unit');
  await engine.importSkus(ADMIN, [{ sku_code: 'R-111111103ZZ', item_name: 'American  sweet corn', unit: 'EA' }]);
  assert.equal(engine.carries(vendor, { sku_code: 'R-111111103ZZ' }), true, 'AC3: code added later joins the group');
});

test('FR-26 AC6: a save applies only its own ticks to the catalogue as it is now', async (t) => {
  const { engine } = await boot(t);
  const [POT, ONI, TOM, BAN] = engine.store.all('skus').map((s) => s.sku_code);
  const v = await engine.onboardVendor(ADMIN, { name: 'V', email: 'v@x.test', supplied_skus: [POT, ONI] });
  const seen = engine.vendor(v.id).supplied_skus; // staff opens the catalogue
  await engine.setCatalog({ id: 'u', role: 'VENDOR', vendor_id: v.id }, v.id, [ONI, TOM], seen); // meanwhile the supplier swaps one product for another
  assert.deepEqual((await engine.setCatalog(ADMIN, v.id, [POT, ONI, BAN], seen)).sort(), [ONI, TOM, BAN].sort(), 'staff adds one: the supplier\'s changes stay');
  assert.deepEqual((await engine.setCatalog(ADMIN, v.id, [POT], seen)).sort(), [TOM, BAN].sort(), 'staff unticks one: only that one goes');
  const start = performance.now();
  await engine.setCatalog(ADMIN, v.id, Array(50_000).fill('1'), Array(50_000).fill('2'));
  assert.ok(performance.now() - start < 1000, 'NFR Latency: a crafted huge save cannot stall the server');
});

test('FR-27 AC1/AC2: same name + unit lines merge with summed qty; other unit stays separate', () => {
  const { rows } = validateIndentRows(
    [
      { sku_code: 'R-111111103AM', sku_name: 'American Sweet Corn', buy_uom: 'ea', total_quantity_buy_uom: '6' },
      { sku_code: 'R-111111103HZ', sku_name: 'American Sweet Corn', buy_uom: 'ea', total_quantity_buy_uom: '8' },
      { sku_code: 'R-111111272AA', sku_name: 'Papaya Raw', buy_uom: 'ea', total_quantity_buy_uom: '2' },
      { sku_code: 'R-111111272AA-VK', sku_name: 'Papaya Raw', buy_uom: 'gm', total_quantity_buy_uom: '500' },
      { sku_code: 'R-111111999ZZ', sku_name: 'Papaya Raw', buy_uom: 'gm', total_quantity_buy_uom: '0' },
    ],
    new Map(),
  );
  assert.deepEqual(
    rows.map((r) => [r.item_name, r.unit, r.required_qty, r.components.map((c) => c.sku_code)]),
    [
      ['American Sweet Corn', 'ea', 14, ['R-111111103AM', 'R-111111103HZ']],
      ['Papaya Raw', 'ea', 2, ['R-111111272AA']],
      ['Papaya Raw', 'gm', 500, ['R-111111272AA-VK']],
    ],
  );
  // a preview row sent back on publish keeps its components
  assert.deepEqual(validateIndentRows(rows, new Map()).rows.map((r) => r.required_qty), [14, 2, 500]);
});

test('FR-28 AC1/AC2: awards split back to codes smallest requirement first', () => {
  const comps = [
    { sku_code: 'HZ', required_qty: 8 },
    { sku_code: 'AM', required_qty: 6 },
  ];
  const one = (qty) => splitAwards(comps, [{ id: 'a', qty, released_qty: 0 }]).get('a');
  assert.deepEqual(one(10), [{ sku_code: 'AM', qty: 6 }, { sku_code: 'HZ', qty: 4 }]);
  assert.deepEqual(one(4), [{ sku_code: 'AM', qty: 4 }]);
  // across awards in order, and after a release (10 awarded, 3 released -> 7 kept)
  const many = splitAwards(comps, [{ id: 'a', qty: 10, released_qty: 3 }, { id: 'b', qty: 4, released_qty: 0 }]);
  assert.deepEqual([many.get('a'), many.get('b')], [[{ sku_code: 'AM', qty: 6 }, { sku_code: 'HZ', qty: 1 }], [{ sku_code: 'HZ', qty: 4 }]]);
  // ties keep file order
  assert.deepEqual(splitAwards([{ sku_code: 'X', required_qty: 5 }, { sku_code: 'Y', required_qty: 5 }], [{ id: 'a', qty: 6, released_qty: 0 }]).get('a').map((p) => p.sku_code), ['X', 'Y']);
});

test('FR-27/FR-28 end to end: one merged line, split on the staff board and in the PO CSV', async (t) => {
  const { ctx, engine, setNow } = await boot(t);
  await engine.importSkus(ADMIN, PRODUCTS);
  const v = await engine.onboardVendor(ADMIN, { name: 'V', email: 'v@x.test' });
  await engine.setCatalog(ADMIN, v.id, ['R-111111103HZ']);
  const { rows } = validateIndentRows(
    [
      { sku_code: 'R-111111103AM', sku_name: 'American Sweet Corn', buy_uom: 'ea', total_quantity_buy_uom: '6' },
      { sku_code: 'R-111111103HZ', sku_name: 'American Sweet Corn', buy_uom: 'ea', total_quantity_buy_uom: '8' },
    ],
    engine.skuMap(),
  );
  await engine.createIndent(ADMIN, { rows, city: 'Mumbai' });
  await engine.submitQuote({ ...v, vendor_id: v.id, role: 'VENDOR' }, { sku_code: 'R-111111103AM', rate: 20, qty: 10 });
  setNow('2026-11-30T23:31:00Z');
  await engine.tick();
  const corn = staffBoard(engine, { role: 'ADMIN' }).items[0];
  assert.equal(corn.required_qty, 14);
  assert.deepEqual(corn.awards[0].split, [{ sku_code: 'R-111111103AM', qty: 6 }, { sku_code: 'R-111111103HZ', qty: 4 }]);
  await new Promise((r) => ctx.server.listen(0, r));
  const base = `http://127.0.0.1:${ctx.server.address().port}/api`;
  const post = (u, body) => fetch(base + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const { dev_code } = await post('/auth/request-otp', { email: 'desk@pluckk.in' });
  const { token } = await post('/auth/verify-otp', { email: 'desk@pluckk.in', code: dev_code });
  await fetch(`${base}/me/cities`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ cities: ['Mumbai'] }) }); // FR-40
  const csv = await (await fetch(`${base}/staff/indents/current/po.csv`, { headers: { authorization: `Bearer ${token}` } })).text();
  const lines = csv.split('\r\n').slice(1).map((l) => l.split(','));
  assert.deepEqual(lines.map((c) => [c[5], c[8], c[10]]), [['R-111111103AM', '6', '120'], ['R-111111103HZ', '4', '80']], 'FR-28 AC1: PO lines AM 6, HZ 4');
});

test('FR-29 AC1/AC2: bulk supplier import creates/updates, any bad row changes nothing', async (t) => {
  const { engine } = await boot(t);
  await engine.importSkus(ADMIN, PRODUCTS);
  const existing = await engine.onboardVendor(ADMIN, { name: 'Old', email: 'old@x.test', phone: '1' });
  const bad = [
    { name: 'New', email: 'new@x.test', sku_codes: 'R-111111103AM; R-NOPE', cities: 'Mumbai' },
    { name: '', email: 'not-an-email' },
  ];
  await assert.rejects(engine.importVendors(ADMIN, bad), (e) => /Line 2: unknown SKU code\(s\) R-NOPE/.test(e.message) && /Line 3: invalid email/.test(e.message));
  assert.equal(engine.vendors().length, 1, 'nothing created');
  const twenty = Array.from({ length: 20 }, (_, i) => ({ name: 'X', email: `bad${i}` }));
  await assert.rejects(engine.importVendors(ADMIN, twenty), (e) => e.message.split('; ').length === 20 && /Line 21:/.test(e.message));
  const r = await engine.importVendors(ADMIN, [
    { name: 'New', email: 'NEW@x.test', phone: '+9198', sku_codes: 'R-111111103AM;R-111111272AA', cities: 'mumbai' },
    { email: 'old@x.test', phone: '2', sku_codes: 'R-111111272AA-VK' },
  ]);
  assert.deepEqual(r, { created: 1, updated: 1 });
  const fresh = engine.store.find('vendors', (x) => x.email === 'new@x.test');
  assert.deepEqual([fresh.supplied_skus, fresh.cities], [['R-111111103AM', 'R-111111272AA'], ['Mumbai']]);
  const old = engine.vendor(existing.id);
  assert.deepEqual([old.name, old.phone, old.supplied_skus], ['Old', '2', ['R-111111272AA-VK']]);
  await engine.importVendors(ADMIN, [{ email: 'old@x.test', phone: '3', sku_codes: '', cities: '' }]);
  assert.deepEqual(engine.vendor(existing.id).supplied_skus, ['R-111111272AA-VK'], 'empty cell leaves the catalogue unchanged');
});

test('FR-30 AC1: the 11th login-code request from one IP within the window is refused', async (t) => {
  const { ctx } = await boot(t, { otpIpLimit: 10, sourcingEmails: Array.from({ length: 11 }, (_, i) => `s${i}@pluckk.in`) });
  await new Promise((r) => ctx.server.listen(0, r));
  const url = `http://127.0.0.1:${ctx.server.address().port}/api/auth/request-otp`;
  const statuses = [];
  for (let i = 0; i < 11; i++) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `s${i}@pluckk.in` }) });
    statuses.push(res.status);
  }
  assert.deepEqual(statuses, [...Array(10).fill(200), 429]);
});

test('FR-30 AC1: a faked X-Forwarded-For header does not reset the limit (TRUST_PROXY off)', async (t) => {
  const { ctx } = await boot(t, { otpIpLimit: 10, trustProxy: 0 });
  await new Promise((r) => ctx.server.listen(0, r));
  const url = `http://127.0.0.1:${ctx.server.address().port}/api/auth/request-otp`;
  const statuses = [];
  for (let i = 0; i < 11; i++) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${i}` }, body: JSON.stringify({ email: `f${i}@pluckk.in` }) });
    statuses.push(res.status);
  }
  assert.equal(statuses.at(-1), 429);
});

test('FR-33 AC1/AC2: staff board lists, per line, only the suppliers who carry it, with their WhatsApp number', async (t) => {
  const { engine } = await boot(t);
  await engine.importSkus(ADMIN, PRODUCTS);
  const corn = await engine.onboardVendor(ADMIN, { name: 'Corn Co', email: 'corn@x.test', phone: '9820111223' });
  const papaya = await engine.onboardVendor(ADMIN, { name: 'Papaya Co', email: 'papaya@x.test', phone: '+919820222334' });
  await engine.onboardVendor(ADMIN, { name: 'Idle Co', email: 'idle@x.test', phone: '9000000000' });
  await engine.setCatalog(ADMIN, corn.id, ['R-111111103HZ']);
  await engine.setCatalog(ADMIN, papaya.id, ['R-111111272AA']);
  const { rows } = validateIndentRows(
    [
      { sku_code: 'R-111111103AM', sku_name: 'American Sweet Corn', buy_uom: 'ea', total_quantity_buy_uom: '6' },
      { sku_code: 'R-111111272AA', sku_name: 'Papaya Raw', buy_uom: 'ea', total_quantity_buy_uom: '2' },
    ],
    engine.skuMap(),
  );
  await engine.createIndent(ADMIN, { rows, city: 'Mumbai' });
  const board = staffBoard(engine, { role: 'ADMIN' });
  const ids = Object.fromEntries(board.items.map((i) => [i.item_name, i.catalogue_vendor_ids]));
  assert.deepEqual(ids, { 'American Sweet Corn': [corn.id], 'Papaya Raw': [papaya.id] }, 'AC1 only carriers per line');
  assert.deepEqual(
    board.vendor_contacts.map((v) => [v.name, v.phone]).sort(),
    [['Corn Co', '9820111223'], ['Papaya Co', '+919820222334']],
    'AC2 contacts: carriers only, with phone',
  );
});
