// FR-53 (T-044, D-025): the PO file has the columns and layout of Pluckk's own po_master_dump.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';
import { staffBoard } from '../server/services/views.js';

const quietLog = { info() {}, warn() {}, error: console.error, log() {} };
const ADMIN_EMAIL = 'om.mahindroo@pluckk.co.in';
const ADMIN = { id: 'a', email: ADMIN_EMAIL, role: 'ADMIN', name: 'Om' };
const PUNE = 'pune.buyer@pluckk.in';
const HEAD = '"Vendor_Name","Vendor_Code","Expected_Date","Sku","Item","Expected_Price","Expected_Quantity","Buy_UOM","Reason","Delivery_Fee"';

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, smtp: { url: '' }, demoLogins: [ADMIN_EMAIL, PUNE], sourcingEmails: [PUNE], port: 0 };
  let now = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST, 1 Dec
  const ctx = await createApp(cfg, { clock: () => now, log: quietLog });
  await new Promise((r) => ctx.server.listen(0, r));
  t.after(() => ctx.close().catch(() => {}));
  const base = `http://127.0.0.1:${ctx.server.address().port}/api`;
  const login = async (email) => (await (await fetch(`${base}/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).json()).token;
  const admin = await login(ADMIN_EMAIL);
  const call = async (method, url, body, token = admin) => {
    const res = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
  };
  return { engine: ctx.engine, base, call, login, setNow: (iso) => (now = Date.parse(iso)) };
}

test('FR-53 AC1/AC2/AC3: one row per supplier, SKU and rate in Pluckk\'s layout; missing vendor codes are named; other cities are refused', async (t) => {
  const { engine, call, login, setNow } = await boot(t);
  await engine.importSkus(ADMIN, [
    { sku_code: 'R-AM', item_name: 'Corn, "sweet"', unit: 'ea' },
    { sku_code: 'R-HZ', item_name: 'Corn, "sweet"', unit: 'ea' },
    { sku_code: 'R-T', item_name: 'Tomato', unit: 'kg' },
  ]);
  const supplied_skus = ['R-AM', 'R-T'];
  const b = await engine.onboardVendor(ADMIN, { name: 'Beta', email: 'b@x.test', cities: ['Mumbai'], supplied_skus });
  const a = await engine.onboardVendor(ADMIN, { name: 'Alpha', email: 'a@x.test', cities: ['Mumbai'], supplied_skus, vendor_code: ' 1270YX ' });
  const V = (v) => ({ id: v.id, role: 'VENDOR', vendor_id: v.id, email: v.email });
  const ind = await engine.createIndent(ADMIN, { city: 'Mumbai', rows: [
    { sku_code: 'R-AM', item_name: 'Corn, "sweet"', unit: 'ea', required_qty: 14, matched: true, components: [{ sku_code: 'R-AM', required_qty: 6 }, { sku_code: 'R-HZ', required_qty: 8 }] },
    { sku_code: 'R-T', item_name: 'Tomato', unit: 'kg', required_qty: 100, matched: true, components: [{ sku_code: 'R-T', required_qty: 100 }] },
  ] });
  await engine.submitQuote(V(a), { indent_id: ind.id, sku_code: 'R-AM', rate: 20, qty: 14 });
  await engine.submitQuote(V(a), { indent_id: ind.id, sku_code: 'R-T', rate: 27.5, qty: 60 });
  await engine.submitQuote(V(b), { indent_id: ind.id, sku_code: 'R-T', rate: 29, qty: 100 }); // offers 100, wins 40
  setNow('2026-11-30T23:31:00Z'); // 05:01 IST
  await engine.tick();
  const tomato = () => engine.store.get('indents', ind.id).items.find((i) => i.sku_code === 'R-T');
  await engine.releaseAward(V(a), { award_id: tomato().awards.find((x) => x.vendor_id === a.id).id, qty: 9.5, reason: 'Rain' });
  await engine.applyRound2(V(b), { indent_id: ind.id, sku_code: 'R-T', qty: 9.5, rate: 31 });
  await engine.reviewRound2(ADMIN, { indent_id: ind.id, sku_code: 'R-T', application_id: tomato().round2.applications[0].id, action: 'ACCEPT' });

  const { bytes } = await call('GET', `/staff/indents/${ind.id}/wms-po.csv`);
  const due = '"2026-12-01 08:30:00"';
  assert.equal(bytes.toString('utf8'), [
    HEAD,
    `"Alpha","1270YX",${due},"R-AM","Corn, ""sweet""",20,6,"ea",,`,
    `"Alpha","1270YX",${due},"R-HZ","Corn, ""sweet""",20,8,"ea",,`,
    `"Alpha","1270YX",${due},"R-T","Tomato",27.5,50.5,"kg",,`,
    `"Beta",,${due},"R-T","Tomato",29,40,"kg",,`,
    `"Beta",,${due},"R-T","Tomato",31,9.5,"kg",,`,
  ].join('\n'), 'AC1 (no byte-order mark: the first byte is the quote of Vendor_Name)');
  assert.deepEqual(staffBoard(engine, ADMIN, 'Mumbai').no_vendor_code, ['Beta'], 'AC2 named once');

  for (const x of tomato().awards.filter((w) => w.vendor_id === b.id)) await engine.releaseAward(V(b), { award_id: x.id, reason: 'No stock' });
  assert.ok(!(await call('GET', `/staff/indents/${ind.id}/wms-po.csv`)).bytes.toString().includes('Beta'), 'AC1 everything given back: no row');
  assert.deepEqual(staffBoard(engine, ADMIN, 'Mumbai').no_vendor_code, [], 'AC2 no order, no warning');
  assert.match((await call('GET', `/staff/indents/${ind.id}/po.csv`)).bytes.toString(), /Supplier phone.*Delivery hub/, 'AC3 the order details file stays');

  const pune = await login(PUNE);
  await engine.setStaffCity(ADMIN, engine.store.find('users', (u) => u.email === PUNE).id, ['Pune']);
  assert.equal((await call('GET', `/staff/indents/${ind.id}/wms-po.csv`, undefined, pune)).status, 403, 'AC3');
});

test('FR-53 AC2: the vendor code is set by editing or by the supplier CSV; an empty cell keeps it', async (t) => {
  const { engine, call } = await boot(t);
  const v = await engine.onboardVendor(ADMIN, { name: 'Alpha', email: 'a@x.test' });
  assert.equal((await call('PATCH', `/staff/vendors/${v.id}`, { vendor_code: ' 1270YX' })).status, 200);
  assert.equal(engine.vendor(v.id).vendor_code, '1270YX');
  await call('PATCH', `/staff/vendors/${v.id}`, { phone: '9' });
  assert.equal(engine.vendor(v.id).vendor_code, '1270YX', 'an edit without the field keeps it');
  await engine.importVendors(ADMIN, [{ email: 'a@x.test', vendor_code: '' }, { email: 'n@x.test', name: 'New', vendor_code: '99AB' }]);
  assert.equal(engine.vendor(v.id).vendor_code, '1270YX');
  assert.equal(engine.store.find('vendors', (x) => x.email === 'n@x.test').vendor_code, '99AB');
});

test('FR-53 AC1/AC2: the same rate at cut-off and in Round 2 is one row; two suppliers with one name stay apart; current names are used', async (t) => {
  const { engine, call, setNow } = await boot(t);
  await engine.importSkus(ADMIN, [{ sku_code: 'R-T', item_name: 'Tomato', unit: 'kg' }, { sku_code: 'R-S', item_name: 'Spinach', unit: 'kg' }]);
  const add = (name, email) => engine.onboardVendor(ADMIN, { name, email, cities: ['Mumbai'], supplied_skus: ['R-T', 'R-S'], vendor_code: email[0].toUpperCase() });
  const [a, b] = [await add('Fresh', 'a@x.test'), await add('Fresh', 'b@x.test')];
  const c = await engine.onboardVendor(ADMIN, { name: 'Old name', email: 'c@x.test', cities: ['Mumbai'], supplied_skus: ['R-T'] });
  const V = (v) => ({ id: v.id, role: 'VENDOR', vendor_id: v.id, email: v.email });
  const line = (sku_code, item_name, required_qty) => ({ sku_code, item_name, unit: 'kg', required_qty, matched: true, components: [{ sku_code, required_qty }] });
  const ind = await engine.createIndent(ADMIN, { city: 'Mumbai', rows: [line('R-T', 'Tomato', 100), line('R-S', 'Spinach', 20)] });
  const quote = (v, sku_code, qty) => engine.submitQuote(V(v), { indent_id: ind.id, sku_code, rate: 27, qty });
  await quote(a, 'R-T', 30.1);
  await quote(b, 'R-T', 20);
  await quote(c, 'R-T', 5);
  await quote(a, 'R-S', 10);
  await quote(b, 'R-S', 10);
  setNow('2026-11-30T23:31:00Z');
  await engine.tick();
  await engine.applyRound2(V(a), { indent_id: ind.id, sku_code: 'R-T', qty: 40.2, rate: 27 });
  const item = engine.store.get('indents', ind.id).items.find((i) => i.sku_code === 'R-T');
  await engine.reviewRound2(ADMIN, { indent_id: ind.id, sku_code: 'R-T', application_id: item.round2.applications[0].id, action: 'ACCEPT' });
  await call('PATCH', `/staff/vendors/${c.id}`, { name: 'New name' });
  const rows = (await call('GET', `/staff/indents/${ind.id}/wms-po.csv`)).bytes.toString().split('\n').slice(1).map((l) => l.replaceAll('"', '').split(','));
  const got = rows.map((r) => [r[0], r[1], r[3], r[6]].join(' '));
  assert.deepEqual([...got].sort(), ['Fresh A R-S 10', 'Fresh A R-T 70.3', 'Fresh B R-S 10', 'Fresh B R-T 20', 'New name  R-T 5']);
  assert.deepEqual([got[0][6] === got[1][6], got[2][6] === got[3][6]], [true, true], 'each supplier\'s rows are together');
  assert.deepEqual(staffBoard(engine, ADMIN, 'Mumbai').no_vendor_code, ['New name']);
});

test('FR-53 AC2: the supplier CSV upload reads "Vendor Code" as vendor_code', async (t) => {
  const { engine, login, base } = await boot(t);
  const form = new FormData();
  form.append('file', new Blob(['Name,Email,Vendor Code\nNew,n@x.test,99AB\n'], { type: 'text/csv' }), 's.csv');
  const res = await fetch(`${base}/staff/vendors/import`, { method: 'POST', headers: { authorization: `Bearer ${await login(ADMIN_EMAIL)}` }, body: form });
  assert.equal(res.status, 200);
  assert.equal(engine.store.find('vendors', (x) => x.email === 'n@x.test').vendor_code, '99AB');
});
