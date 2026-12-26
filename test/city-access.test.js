// FR-37 (D-009): users pick their cities; one active indent per city; screens, actions and staff alerts scoped by city.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as ioClient } from 'socket.io-client';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';
import { validateIndentRows } from '../server/domain/indentParse.js';

const quietLog = { info() {}, warn() {}, error: console.error, log() {} };
const ADMIN = { id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN', name: 'Om' };
const CITIES = [
  { name: 'Mumbai', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: 'Turbhe', rules: [] },
  { name: 'Pune', close_time_ist: '05:30', arrival_cutoff_ist: '09:00', delivery_hub: 'Gultekdi', rules: [] },
];
const PUNE_BUYER = 'pune.buyer@pluckk.in';
const MUMBAI_BUYER = 'mumbai.buyer@pluckk.in';
const SUPPLIER = 'twocity@x.test';

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, smtp: { url: '' }, sourcingEmails: [PUNE_BUYER, MUMBAI_BUYER], demoLogins: [PUNE_BUYER, MUMBAI_BUYER, SUPPLIER, 'outside.buyer@gmail.com', ADMIN.email], port: 0 };
  let now = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST
  const ctx = await createApp(cfg, { clock: () => now, log: quietLog });
  await new Promise((r) => ctx.server.listen(0, r));
  t.after(() => ctx.close().catch(() => {}));
  const { engine } = ctx;
  await engine.updateSettings(ADMIN, { cities: CITIES });
  const rows = (qty) => validateIndentRows([{ sku_code: 'PLK-VEG-POT-01', item_name: 'Potato', category: 'Vegetables', unit: 'kg', required_qty: qty }], engine.skuMap()).rows;
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const call = async (method, url, token, body) => {
    const res = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const login = async (email) => (await (await fetch(`${base}/api/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).json()).token;
  return { engine, base, rows, call, login, setNow: (iso) => (now = Date.parse(iso)) };
}

test('FR-37 AC1: one active indent per city; a new upload replaces only its own city; both cities auto-award', async (t) => {
  const { engine, rows, setNow } = await boot(t);
  const mum = await engine.createIndent(ADMIN, { rows: rows(100), city: 'Mumbai' });
  const pune = await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune' });
  assert.deepEqual(engine.activeIndents().map((i) => i.city).sort(), ['Mumbai', 'Pune']);
  await assert.rejects(engine.createIndent(ADMIN, { rows: rows(80), city: 'Mumbai' }), { status: 409 });
  const mum2 = await engine.createIndent(ADMIN, { rows: rows(80), city: 'Mumbai', replace: true });
  assert.equal(engine.store.get('indents', mum.id).status, 'CLOSED');
  assert.equal(engine.activeIndent('Pune').id, pune.id, 'Pune indent untouched');
  setNow('2026-12-01T00:05:00Z'); // 05:35 IST: past both cut-offs
  await engine.tick();
  assert.ok(engine.store.get('indents', mum2.id).items[0].locked_at, 'Mumbai line awarded');
  assert.ok(engine.store.get('indents', pune.id).items[0].locked_at, 'Pune line awarded');
});

test('FR-37 AC2/AC3/AC5: Sourcing and suppliers pick their cities and see and act only there', async (t) => {
  const { engine, rows, call, login } = await boot(t);
  const v = await engine.onboardVendor(ADMIN, { name: 'Two City', email: SUPPLIER });
  await engine.setCatalog(ADMIN, v.id, ['PLK-VEG-POT-01']);
  const mum = await engine.createIndent(ADMIN, { rows: rows(100), city: 'Mumbai' });
  const pune = await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune' });

  const buyer = await login(PUNE_BUYER);
  assert.equal((await call('GET', '/api/staff/board', buyer)).json.needs_cities, true, 'AC5: asked to pick');
  assert.equal((await call('PUT', '/api/me/cities', buyer, { cities: [] })).status, 400);
  assert.deepEqual((await call('PUT', '/api/me/cities', buyer, { cities: ['pune'] })).json.cities, ['Pune']);
  const board = (await call('GET', '/api/staff/board?city=Mumbai', buyer)).json;
  assert.deepEqual([board.city, board.indent.id, board.needs_cities], ['Pune', pune.id, false], 'AC2: Mumbai not shown');
  assert.deepEqual(board.my_cities.map((c) => c.name), ['Pune']);
  assert.equal((await call('POST', '/api/staff/window/lock', buyer, { indent_id: mum.id })).status, 403, 'AC2: action refused');
  assert.equal((await call('POST', '/api/staff/window/reopen', buyer, { indent_id: mum.id })).status, 403, 'AC2 / FR-12: re-open refused for another city');
  assert.equal((await call('POST', '/api/staff/sos', buyer, { indent_id: mum.id, sku_code: 'PLK-VEG-POT-01' })).status, 403);
  assert.equal((await call('GET', `/api/staff/indents/${mum.id}/po.csv`, buyer)).status, 403, 'AC2: export refused');
  assert.equal((await call('GET', `/api/staff/indents/${mum.id}/summary.csv`, buyer)).status, 403);
  assert.equal((await call('POST', '/api/staff/round2/open', buyer, { indent_id: mum.id })).status, 403, 'AC2: Round 2 refused');
  assert.deepEqual((await call('GET', '/api/staff/indents', buyer)).json.indents.map((i) => i.city), ['Pune'], 'AC2: history');
  assert.equal((await call('POST', '/api/staff/window/lock', buyer, { indent_id: pune.id })).status, 200);

  const sup = await login(SUPPLIER);
  assert.equal((await call('GET', '/api/vendor/board', sup)).json.needs_cities, true, 'AC5');
  await call('PUT', '/api/me/cities', sup, { cities: ['Mumbai'] });
  assert.equal((await call('GET', '/api/vendor/board?city=Pune', sup)).json.indent.id, mum.id, 'AC3: only Mumbai');
  assert.equal((await call('POST', '/api/vendor/quotes', sup, { indent_id: pune.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 10 })).status, 403, 'AC3: Pune refused');
  assert.equal((await call('POST', '/api/vendor/quotes', sup, { indent_id: mum.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 10 })).status, 200);
  assert.equal(engine.store.get('indents', mum.id).items[0].quotes.length, 1);
  assert.equal(engine.store.get('indents', pune.id).items[0].quotes.length, 0);
});

test('FR-37 AC4: a shortfall alert reaches only staff who work in that city', async (t) => {
  const { engine, base, rows, call, login, setNow } = await boot(t);
  const v = await engine.onboardVendor(ADMIN, { name: 'Two City', email: SUPPLIER, cities: ['Mumbai'] });
  await engine.setCatalog(ADMIN, v.id, ['PLK-VEG-POT-01']);
  const mum = await engine.createIndent(ADMIN, { rows: rows(100), city: 'Mumbai' });
  const pBuyer = await login(PUNE_BUYER);
  const mBuyer = await login(MUMBAI_BUYER);
  await call('PUT', '/api/me/cities', pBuyer, { cities: ['Pune'] });
  await call('PUT', '/api/me/cities', mBuyer, { cities: ['Mumbai'] });
  const listen = async (token) => {
    const s = ioClient(base, { auth: { token }, transports: ['websocket'] });
    t.after(() => s.close());
    const alerts = [];
    s.on('alert', (a) => alerts.push(a.title));
    await new Promise((r) => s.once('board', r));
    return alerts;
  };
  const pAlerts = await listen(pBuyer);
  const mAlerts = await listen(mBuyer);
  const sup = await login(SUPPLIER);
  await call('POST', '/api/vendor/quotes', sup, { indent_id: mum.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 40 });
  await call('POST', '/api/vendor/quotes/withdraw', sup, { indent_id: mum.id, sku_code: 'PLK-VEG-POT-01', reason: 'Truck broke' });
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(mAlerts.some((x) => x.startsWith('Shortfall')), 'Mumbai buyer alerted');
  assert.equal(pAlerts.length, 0, 'Pune buyer not alerted');
  // An Admin city change (FR-40 AC2) applies to an already-open connection (other tabs and phones are not reloaded).
  const pId = (await call('GET', '/api/auth/me', pBuyer)).json.user.id;
  await engine.setStaffCity(ADMIN, pId, ['Mumbai']);
  setNow('2026-11-30T19:02:00Z'); // T-032: same supplier's next drop alerts only after a minute
  await call('POST', '/api/vendor/quotes', sup, { indent_id: mum.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 30 });
  await call('POST', '/api/vendor/quotes/withdraw', sup, { indent_id: mum.id, sku_code: 'PLK-VEG-POT-01', reason: 'Rain' });
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(pAlerts.some((x) => x.startsWith('Shortfall')), 'now alerted for Mumbai');
});

test('FR-38 AC1/AC2 + FR-40 AC1: a supplier belongs to one city; Sourcing picks one city once', async (t) => {
  const { engine, call, login } = await boot(t);
  await assert.rejects(engine.onboardVendor(ADMIN, { name: 'Two', email: 'two@x.test', cities: ['Mumbai', 'Pune'] }), /one city only/, 'AC1 onboard');
  const v = await engine.onboardVendor(ADMIN, { name: 'One', email: SUPPLIER });
  await assert.rejects(engine.updateVendor(ADMIN, v.id, { cities: ['Mumbai', 'Pune'] }), /one city only/, 'AC1 edit');
  await assert.rejects(engine.importVendors(ADMIN, [{ name: 'Csv', email: 'csv@x.test', cities: 'Mumbai;Pune' }]), /one city only/, 'AC1 CSV');
  const sup = await login(SUPPLIER);
  assert.equal((await call('PUT', '/api/me/cities', sup, { cities: ['Mumbai', 'Pune'] })).status, 400, 'AC2 supplier picks two');
  assert.deepEqual((await call('PUT', '/api/me/cities', sup, { cities: ['Mumbai'] })).json.cities, ['Mumbai'], 'AC2 supplier picks one');
  const buyer = await login(PUNE_BUYER);
  assert.equal((await call('PUT', '/api/me/cities', buyer, { cities: ['Mumbai', 'Pune'] })).status, 400, 'FR-40 AC1 Sourcing picks two');
  assert.deepEqual((await call('PUT', '/api/me/cities', buyer, { cities: ['Pune'] })).json.cities, ['Pune'], 'FR-40 AC1 first pick');
  assert.equal((await call('PUT', '/api/me/cities', buyer, { cities: ['Mumbai'] })).status, 403, 'FR-40 AC1 then only Admin changes it');
});

test('FR-40 AC2-AC4: Admin sets a Sourcing city; Sourcing with no city sees nothing; supplier admin limited to own city', async (t) => {
  const { engine, rows, call, login } = await boot(t);
  await engine.createIndent(ADMIN, { rows: rows(100), city: 'Mumbai' });
  const mumV = await engine.onboardVendor(ADMIN, { name: 'Mum V', email: 'mum@x.test', cities: ['Mumbai'] });
  const puneV = await engine.onboardVendor(ADMIN, { name: 'Pune V', email: 'pune@x.test', cities: ['Pune'] });
  const loose = await engine.onboardVendor(ADMIN, { name: 'No City', email: 'loose@x.test' });
  const buyer = await login(PUNE_BUYER);
  const noCity = (await call('GET', '/api/staff/board', buyer)).json;
  assert.deepEqual([noCity.indent, noCity.my_cities.length], [null, 0], 'AC3 no board without a city');
  assert.deepEqual((await call('GET', '/api/staff/vendors', buyer)).json.vendors.map((v) => v.id), [loose.id], 'AC3/AC4 only city-less suppliers');
  const id = (await call('GET', '/api/auth/me', buyer)).json.user.id;
  assert.equal((await call('GET', '/api/admin/staff', buyer)).status, 403, 'AC2 Admin only');
  await engine.setStaffCity(ADMIN, id, ['Pune']);
  assert.deepEqual(engine.staffUsers().find((u) => u.id === id).cities, ['Pune'], 'AC2');
  assert.deepEqual((await call('GET', '/api/staff/vendors', buyer)).json.vendors.map((v) => v.name).sort(), ['No City', 'Pune V'], 'AC4 list');
  assert.equal((await call('PATCH', `/api/staff/vendors/${mumV.id}`, buyer, { active: false })).status, 403, 'AC4 edit other city');
  assert.equal((await call('PUT', `/api/staff/vendors/${mumV.id}/catalog`, buyer, { supplied_skus: [] })).status, 403, 'AC4 catalogue other city');
  assert.equal((await call('PATCH', `/api/staff/vendors/${puneV.id}`, buyer, { cities: ['Mumbai'] })).status, 403, 'AC4 move to other city');
  assert.equal((await call('PATCH', `/api/staff/vendors/${puneV.id}`, buyer, { phone: '+919800000001' })).status, 200, 'AC4 own city');
  assert.equal((await call('POST', '/api/staff/vendors', buyer, { name: 'X', email: 'x@x.test', cities: ['Mumbai'] })).status, 403, 'AC4 onboard other city');
  await assert.rejects(engine.importVendors({ ...engine.store.get('users', id), role: 'SOURCING' }, [{ email: 'mum@x.test', sku_codes: '' }]), /outside your city/, 'AC4 CSV');
});

test('FR-38 AC3: renaming a city by case (mumbai -> Mumbai) keeps suppliers, staff and indents linked', async (t) => {
  const { engine, rows, login, call } = await boot(t);
  await engine.updateSettings(ADMIN, { cities: [{ ...CITIES[0], name: 'mumbai' }, CITIES[1]] });
  const v = await engine.onboardVendor(ADMIN, { name: 'One', email: SUPPLIER, cities: ['mumbai'] });
  const buyer = await login(MUMBAI_BUYER);
  await call('PUT', '/api/me/cities', buyer, { cities: ['mumbai'] });
  const ind = await engine.createIndent(ADMIN, { rows: rows(10), city: 'mumbai' });
  await engine.updateSettings(ADMIN, { cities: CITIES }); // rename to "Mumbai"
  assert.deepEqual(engine.vendor(v.id).cities, ['Mumbai']);
  assert.equal(engine.store.get('indents', ind.id).city, 'Mumbai');
  const user = engine.store.find('users', (u) => u.email === MUMBAI_BUYER);
  assert.deepEqual([user.cities, engine.userCities(user)], [['Mumbai'], ['Mumbai']]);
});

test('FR-42 AC1/AC2: audit log limited to the Sourcing city; a supplier sets its city once', async (t) => {
  const { engine, rows, call, login } = await boot(t);
  await engine.onboardVendor(ADMIN, { name: 'Mum V', email: 'mum@x.test', cities: ['Mumbai'] });
  await engine.onboardVendor(ADMIN, { name: 'Pune V', email: 'pune@x.test', cities: ['Pune'] });
  await engine.createIndent(ADMIN, { rows: rows(100), city: 'Mumbai' });
  const buyer = await login(PUNE_BUYER);
  await call('PUT', '/api/me/cities', buyer, { cities: ['Pune'] });
  const titles = (await call('GET', '/api/staff/audit', buyer)).json.entries.map((e) => e.title);
  assert.ok(titles.includes('Onboarded supplier Pune V'), 'AC1 own city');
  assert.ok(titles.includes('Settings updated'), 'AC1 every-city entry');
  assert.ok(!titles.some((x) => x.includes('Mum V') || x.includes('Mumbai')), 'AC1 no Mumbai entries');
  const v = await engine.onboardVendor(ADMIN, { name: 'Sup', email: SUPPLIER });
  const sup = await login(SUPPLIER);
  assert.equal((await call('PUT', '/api/me/cities', sup, { cities: ['Pune'] })).status, 200, 'AC2 first pick');
  assert.equal((await call('PUT', '/api/me/cities', sup, { cities: ['Mumbai'] })).status, 403, 'AC2 then refused');
  assert.equal((await call('PATCH', `/api/staff/vendors/${v.id}`, buyer, { phone: '+919800000002' })).status, 200, 'AC2 staff of that city still edit');
  assert.deepEqual((await engine.updateVendor(ADMIN, v.id, { cities: ['Mumbai'] })).cities, ['Mumbai'], 'AC2 Admin moves it');
});

test('FR-43 AC1-AC3: Admin adds a Sourcing person by email, sets their city, switches them off and on', async (t) => {
  const { engine, call, login } = await boot(t);
  const before = await login('outside.buyer@gmail.com');
  assert.equal(before, undefined, 'unknown gmail is not staff (no supplier, no session)');
  await assert.rejects(engine.addStaff(ADMIN, { email: 'outside.buyer@gmail.com', cities: [] }), /Pick a city/);
  const { id } = await engine.addStaff(ADMIN, { email: 'Outside.Buyer@gmail.com', name: 'Outside', cities: ['Pune'] });
  await assert.rejects(engine.addStaff(ADMIN, { email: 'outside.buyer@gmail.com', cities: ['Pune'] }), /already has a login/, 'AC1 no duplicates');
  const token = await login('outside.buyer@gmail.com');
  const me = (await call('GET', '/api/auth/me', token)).json.user;
  assert.deepEqual([me.id, me.role], [id, 'SOURCING'], 'AC1 signs in as Sourcing');
  assert.equal((await call('GET', '/api/staff/board', token)).json.city, 'Pune', 'AC1 city set by Admin');
  assert.equal((await call('GET', '/api/admin/staff', token)).status, 403, 'AC3 Sourcing cannot open the team list');
  const row = engine.staffUsers().find((u) => u.id === id);
  assert.deepEqual([row.active, row.added_by_admin, row.cities], [true, true, ['Pune']], 'AC3 listed');
  await engine.setStaffActive(ADMIN, id, false);
  assert.equal((await call('GET', '/api/staff/board', token)).status, 401, 'AC2 current session stops');
  assert.equal(await login('outside.buyer@gmail.com'), undefined, 'AC2 sign-in refused');
  await engine.setStaffActive(ADMIN, id, true);
  assert.equal((await call('GET', '/api/staff/board', token)).status, 401, 'FR-46 AC3 old login stays ended');
  assert.equal((await call('GET', '/api/staff/board', await login('outside.buyer@gmail.com'))).status, 200, 'AC2 switched back on: signs in again');
});

test('FR-44 AC1-AC3: Admin or own-city Sourcing removes a supplier; refused while they are in a live indent', async (t) => {
  const { engine, rows, call, login, setNow } = await boot(t);
  const mumV = await engine.onboardVendor(ADMIN, { name: 'Mum V', email: SUPPLIER, cities: ['Mumbai'] });
  await engine.setCatalog(ADMIN, mumV.id, ['PLK-VEG-POT-01']);
  const puneV = await engine.onboardVendor(ADMIN, { name: 'Pune V', email: 'pune@x.test', cities: ['Pune'] });
  const buyer = await login(MUMBAI_BUYER);
  await call('PUT', '/api/me/cities', buyer, { cities: ['Mumbai'] });
  assert.equal((await call('DELETE', `/api/staff/vendors/${puneV.id}`, buyer)).status, 403, 'AC1 other city refused');
  const indent = await engine.createIndent(ADMIN, { rows: rows(100), city: 'Mumbai' });
  const sup = await login(SUPPLIER);
  await call('POST', '/api/vendor/quotes', sup, { indent_id: indent.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 40 });
  setNow('2026-11-30T23:31:00Z');
  await engine.tick();
  assert.equal((await call('DELETE', `/api/staff/vendors/${mumV.id}`, buyer)).status, 409, 'AC2 has an order in a live indent');
  await engine.store.put('indents', { ...engine.store.get('indents', indent.id), status: 'CLOSED' });
  assert.equal((await call('DELETE', `/api/staff/vendors/${mumV.id}`, buyer)).status, 200, 'AC1 own-city Sourcing removes');
  assert.ok(!engine.vendor(mumV.id), 'AC1 record deleted');
  assert.equal((await call('GET', '/api/vendor/board', sup)).status, 401, 'AC1 their session ends');
  assert.equal(await login(SUPPLIER), undefined, 'AC1 cannot sign in');
  assert.equal(engine.store.get('indents', indent.id).items[0].awards[0].vendor_name, 'Mum V', 'AC3 history keeps the name');
  assert.equal((await call('DELETE', `/api/staff/vendors/${puneV.id}`, await login(PUNE_BUYER))).status, 403, 'Sourcing with no city refused');
  await engine.removeVendor(ADMIN, puneV.id);
  assert.ok(!engine.vendor(puneV.id), 'AC1 Admin removes any');
});

test('FR-45 AC1/AC2: Sourcing edits only their own city settings; global settings stay Admin-only', async (t) => {
  const { engine, call, login } = await boot(t);
  const buyer = await login(PUNE_BUYER);
  await call('PUT', '/api/me/cities', buyer, { cities: ['Pune'] });
  const rules = [{ match_type: 'category', match: 'Leafy', close_time_ist: '04:00', arrival_cutoff_ist: null }];
  const r = await call('PUT', '/api/staff/cities/pune', buyer, { close_time_ist: '04:45', delivery_hub: 'Hadapsar DC', rules, name: 'Hacked' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const pune = engine.settings().cities.find((c) => c.name === 'Pune');
  assert.deepEqual([pune.close_time_ist, pune.delivery_hub, pune.rules.length], ['04:45', 'Hadapsar DC', 1], 'AC1 own city saved; name unchanged');
  assert.equal((await call('PUT', '/api/staff/cities/Mumbai', buyer, { delivery_hub: 'X' })).status, 403, 'AC2 other city refused');
  assert.equal(engine.settings().cities.find((c) => c.name === 'Mumbai').delivery_hub, 'Turbhe');
  assert.equal((await call('PUT', '/api/staff/cities/Pune', buyer, { close_time_ist: '25:00' })).status, 400, 'bad time refused');
  assert.equal((await call('PUT', '/api/admin/settings', buyer, { max_over_target_pct: 5 })).status, 403, 'AC2 global settings Admin-only');
  assert.deepEqual((await call('GET', '/api/admin/settings', buyer)).json.my_cities, ['Pune']);
  const log = (await call('GET', '/api/staff/audit', buyer)).json.entries.map((e) => e.title);
  assert.ok(log.includes('Pune settings updated'), 'AC1 logged for that city');
});

test('FR-45 AC3: city details cannot be empty; no indent for a city without a delivery hub, other cities go ahead', async (t) => {
  const { engine, rows, call, login } = await boot(t);
  const buyer = await login(PUNE_BUYER);
  await call('PUT', '/api/me/cities', buyer, { cities: ['Pune'] });
  for (const empty of [{ delivery_hub: '  ' }, { close_time_ist: '' }, { arrival_cutoff_ist: '' }])
    assert.equal((await call('PUT', '/api/staff/cities/Pune', buyer, empty)).status, 400, `Sourcing cannot save ${JSON.stringify(empty)}`);
  await assert.rejects(engine.updateSettings(ADMIN, { cities: [CITIES[0], { ...CITIES[1], delivery_hub: '' }] }), /Pune.*delivery hub/, 'nor can Admin');
  await assert.rejects(engine.updateSettings(ADMIN, { cities: [CITIES[0], { ...CITIES[1], name: '' }] }), /needs a name/);

  const publish = (body) => call('POST', '/api/staff/indents', buyer, { rows: rows(10), city: 'Pune', ...body });
  assert.equal((await publish()).status, 200);
  const active = engine.activeIndent('Pune').id;
  // saved before this rule: Pune without a hub
  await engine.store.put('meta', { ...engine.settings(), delivery_hub: 'Navi Mumbai', cities: [CITIES[0], { ...CITIES[1], delivery_hub: '' }] });
  // an unfinished city does not stop Admin's other settings, and a new city may wait for its Sourcing person
  const unfinished = [...engine.settings().cities, { ...CITIES[1], name: 'Bangalore', delivery_hub: '' }];
  await engine.updateSettings(ADMIN, { max_over_target_pct: 10, cities: unfinished });
  assert.match((await call('POST', '/api/staff/indents/preview', buyer, { rows: rows(10), city: 'Pune' })).json.blocked, /Pune.*delivery hub.*Settings/, 'the upload screen says why');
  const kept = () => [engine.store.all('skus').length, engine.store.all('indents').length];
  const before = kept();
  const newSku = validateIndentRows([{ sku_code: 'NEW-1', item_name: 'New', unit: 'kg', required_qty: 1 }], engine.skuMap()).rows;
  for (const body of [{ replace: true, rows: newSku }, { replace: true, delivery_hub: 'typed at upload' }]) {
    const r = await publish(body);
    assert.equal(r.status, 400);
    assert.match(r.json.error, /Pune.*delivery hub.*Settings/);
  }
  assert.equal(engine.activeIndent('Pune').id, active, 'the active indent stays');
  assert.deepEqual(kept(), before, 'nothing else is saved');
  await engine.createIndent(ADMIN, { rows: rows(10), city: 'Mumbai' });
  assert.equal(engine.activeIndent('Mumbai').delivery.hub, 'Turbhe', 'a complete city is not held up');
  assert.equal((await call('PUT', '/api/staff/cities/Pune', buyer, { delivery_hub: 'Hadapsar DC' })).status, 200, 'Sourcing fills it in');
  assert.equal((await call('POST', '/api/staff/indents/preview', buyer, { rows: rows(10), city: 'Pune' })).json.delivery_hub, 'Hadapsar DC', 'the upload screen gets the hub as saved now');
  assert.equal((await publish({ replace: true, delivery_hub: '  ' })).status, 200);
  assert.equal(engine.activeIndent('Pune').delivery.hub, 'Hadapsar DC');
  assert.equal((await call('POST', '/api/staff/indents/preview', buyer, { rows: rows(10), city: 'Pune' })).json.blocked, undefined);
});

const spyAlerts = (engine) => {
  const sent = [];
  const orig = engine.notifier.vendors.bind(engine.notifier);
  engine.notifier.vendors = (ids, msg) => (sent.push({ ids: [...ids], title: msg.title }), orig(ids, msg));
  return sent;
};

test('FR-48 AC1/AC2/AC3: cancel an indent before the cut-off; quoters alerted; kept in history; own city only; refused after award', async (t) => {
  const { engine, rows, call, login, setNow } = await boot(t);
  const v = await engine.onboardVendor(ADMIN, { name: 'Two City', email: SUPPLIER });
  await engine.setCatalog(ADMIN, v.id, ['PLK-VEG-POT-01']);
  const pune = await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune' });
  await engine.submitQuote({ role: 'VENDOR', vendor_id: v.id, email: SUPPLIER }, { indent_id: pune.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 50 });
  const mumbai = await login(MUMBAI_BUYER);
  await call('PUT', '/api/me/cities', mumbai, { cities: ['Mumbai'] });
  assert.equal((await call('POST', `/api/staff/indents/${pune.id}/cancel`, mumbai, { reason: 'wrong file' })).status, 403, 'AC3 other city refused');
  const buyer = await login(PUNE_BUYER);
  await call('PUT', '/api/me/cities', buyer, { cities: ['Pune'] });
  assert.equal((await call('POST', `/api/staff/indents/${pune.id}/cancel`, buyer, {})).status, 400, 'AC1 reason required');
  const sent = spyAlerts(engine);
  const r = await call('POST', `/api/staff/indents/${pune.id}/cancel`, buyer, { reason: 'wrong file' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.suppliers_alerted, 1);
  assert.deepEqual(sent[0], { ids: [v.id], title: `Indent ${pune.number} cancelled` }, 'AC1 supplier who quoted alerted');
  assert.equal(engine.activeIndent('Pune'), null, 'AC1 off the live board');
  const hist = (await call('GET', '/api/staff/indents', buyer)).json.indents.find((i) => i.id === pune.id);
  assert.deepEqual([hist.status, hist.cancel_reason], ['CANCELLED', 'wrong file'], 'AC2 kept in history with reason');
  assert.ok((await call('GET', '/api/staff/audit', buyer)).json.entries.some((e) => e.type === 'INDENT_CANCELLED'), 'AC2 logged');
  setNow('2026-12-01T00:05:00Z');
  await engine.tick();
  assert.ok(!engine.store.get('indents', pune.id).items[0].locked_at, 'cancelled indent never awarded');
  const again = await engine.createIndent(ADMIN, { rows: rows(40), city: 'Pune' });
  await engine.lockWindow(ADMIN, 'MANUAL', again.id);
  assert.equal((await call('POST', `/api/staff/indents/${again.id}/cancel`, buyer, { reason: 'late' })).status, 409, 'AC1 refused once a line is awarded');
});

test('FR-47 AC1/AC2: Stop Round 2 ends it for every open item; waiting suppliers told; accepted offers stay', async (t) => {
  const { engine, rows, call, login } = await boot(t);
  const v = await engine.onboardVendor(ADMIN, { name: 'Two City', email: SUPPLIER });
  await engine.setCatalog(ADMIN, v.id, ['PLK-VEG-POT-01']);
  await engine.updateSettings(ADMIN, { auto_round2_on_gap: false });
  const ind = await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune' });
  await engine.lockWindow(ADMIN, 'MANUAL', ind.id);
  const buyer = await login(PUNE_BUYER);
  await call('PUT', '/api/me/cities', buyer, { cities: ['Pune'] });
  assert.equal((await call('POST', '/api/staff/round2/stop', buyer, { indent_id: ind.id })).status, 409, 'nothing open');
  await engine.openRound2(ADMIN, { indent_id: ind.id });
  await engine.applyRound2({ role: 'VENDOR', vendor_id: v.id, email: SUPPLIER }, { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', qty: 10, rate: 20 });
  const sent = spyAlerts(engine);
  const r = await call('POST', '/api/staff/round2/stop', buyer, { indent_id: ind.id });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const item = engine.store.get('indents', ind.id).items[0];
  assert.equal(item.round2.status, 'CLOSED', 'AC1 closed');
  assert.equal(item.round2.applications[0].status, 'NOT_NEEDED', 'AC1 waiting application dropped');
  assert.deepEqual(sent[0].ids, [v.id], 'AC2 waiting supplier told');
  assert.equal((await call('POST', '/api/vendor/round2/apply', await login(SUPPLIER), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', qty: 5, rate: 20 })).status, 409, 'AC1 no new applications');
});

test('FR-50 AC2/AC3: Close Round 2 for good: open items stop, nothing reopens it (by hand or auto) until the next indent', async (t) => {
  const { engine, rows, call, login } = await boot(t);
  const v = await engine.onboardVendor(ADMIN, { name: 'Two City', email: SUPPLIER });
  await engine.setCatalog(ADMIN, v.id, ['PLK-VEG-POT-01']);
  const ind = await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune' });
  const buyer = await login(PUNE_BUYER);
  await call('PUT', '/api/me/cities', buyer, { cities: ['Pune'] });
  const final = () => call('POST', '/api/staff/round2/stop', buyer, { indent_id: ind.id, final: true });
  assert.equal((await final()).status, 409, 'AC3 refused while lines are still in bidding');
  const supplier = { role: 'VENDOR', vendor_id: v.id, email: SUPPLIER };
  await engine.submitQuote(supplier, { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 10 });
  await engine.lockWindow(ADMIN, 'MANUAL', ind.id); // 10 awarded, gap 40 -> Round 2 opens automatically
  await engine.applyRound2(supplier, { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', qty: 10, rate: 20 });
  assert.equal((await call('POST', '/api/staff/round2/stop', buyer, { indent_id: ind.id, final: 'false' })).status, 200);
  assert.equal(engine.store.get('indents', ind.id).round2_final, undefined, 'only a real true closes for good');
  await engine.openRound2(ADMIN, { indent_id: ind.id });
  await engine.applyRound2(supplier, { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', qty: 10, rate: 20 });
  await engine.addStaff(ADMIN, { email: 'mum.sourcing@pluckk.in', name: 'Mum', cities: ['Mumbai'] });
  const mum = { ...engine.store.find('users', (u) => u.email === 'mum.sourcing@pluckk.in') };
  await assert.rejects(engine.stopRound2(mum, { indent_id: ind.id, final: true }), { status: 403 }, 'AC3 other city refused');
  const r = await final();
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const item = () => engine.store.get('indents', ind.id).items[0];
  assert.equal(item().round2.status, 'CLOSED', 'AC2 open item stopped');
  assert.equal(item().round2.applications.at(-1).status, 'NOT_NEEDED', 'AC2 waiting application dropped');
  assert.equal((await call('GET', '/api/staff/board?city=Pune', buyer)).json.indent.round2_final.by, PUNE_BUYER, 'AC3 board shows who closed it');
  assert.equal((await call('POST', '/api/staff/round2/open', buyer, { indent_id: ind.id })).status, 409, 'AC2 cannot open again by hand');
  assert.equal((await final()).status, 409, 'already closed for good');
  await assert.rejects(engine.sendSos(ADMIN, { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01' }), { status: 409 }, 'AC2 no SOS asking to apply');
  await engine.releaseAward(supplier, { award_id: item().awards[0].id, qty: 5, reason: 'rain' });
  assert.equal(item().round2.status, 'CLOSED', 'AC2 a supplier release does not reopen it');
  await engine.reopenWindow(ADMIN, { indent_id: ind.id });
  await engine.lockWindow(ADMIN, 'MANUAL', ind.id);
  assert.notEqual(item().round2.status, 'ACTIVE', 'AC2 a new cut-off gap does not reopen it automatically');
  const next = await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune', replace: true });
  assert.equal(engine.store.get('indents', next.id).round2_final, undefined, 'AC3 the next indent starts with Round 2 available');
});

test('FR-49 AC1/AC2: Admin adds a city Sourcing user; that user adds suppliers who land in their own city only', async (t) => {
  const { engine, call, login } = await boot(t);
  await engine.addStaff(ADMIN, { email: 'mum.sourcing@pluckk.in', name: 'Mum', cities: ['Mumbai'] });
  const mum = { ...engine.store.find('users', (u) => u.email === 'mum.sourcing@pluckk.in') };
  const v = await engine.onboardVendor(mum, { name: 'No City Pick', email: 'nocity@x.test' });
  assert.deepEqual(v.cities, ['Mumbai'], "AC1 supplier gets the Sourcing user's city");
  await assert.rejects(engine.onboardVendor(mum, { name: 'Other', email: 'other@x.test', cities: ['Pune'] }), { status: 403 }, 'AC2 other city refused');
  await engine.importVendors(mum, [{ name: 'Csv One', email: 'csv1@x.test' }]);
  assert.deepEqual(engine.store.find('vendors', (x) => x.email === 'csv1@x.test').cities, ['Mumbai'], 'AC1 CSV import lands in own city');
  const pune = await login(PUNE_BUYER);
  await call('PUT', '/api/me/cities', pune, { cities: ['Pune'] });
  const seen = (await call('GET', '/api/staff/vendors', pune)).json.vendors.map((x) => x.email);
  assert.ok(!seen.includes('nocity@x.test') && !seen.includes('csv1@x.test'), 'AC2 Pune Sourcing does not see Mumbai suppliers');
  assert.deepEqual((await engine.onboardVendor(ADMIN, { name: 'Admin Pick', email: 'adm@x.test', cities: ['Pune'] })).cities, ['Pune'], 'Admin picks any city');
});

// ---- QA T-018 (2026-12-17) gap fixes
const SUP = (v) => ({ role: 'VENDOR', vendor_id: v.id, email: SUPPLIER });
async function puneSetup(t, { autoR2 = true } = {}) {
  const ctx = await boot(t);
  const { engine, call, login } = ctx;
  await engine.updateSettings(ADMIN, { auto_round2_on_gap: autoR2 });
  const v = await engine.onboardVendor(ADMIN, { name: 'Two City', email: SUPPLIER, cities: ['Pune'] });
  await engine.setCatalog(ADMIN, v.id, ['PLK-VEG-POT-01']);
  const buyer = await login(PUNE_BUYER);
  await call('PUT', '/api/me/cities', buyer, { cities: ['Pune'] });
  return { ...ctx, v, buyer };
}

test('FR-41 AC1 (D-010): an SOS sent before the cut-off carries no live shortfall figure', async (t) => {
  const { engine, rows, v } = await puneSetup(t);
  const ind = await engine.createIndent(ADMIN, { rows: rows(100), city: 'Pune' });
  await engine.submitQuote(SUP(v), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 70 });
  const sent = spyAlerts(engine);
  await engine.sendSos(ADMIN, { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01' });
  assert.equal(sent[0].title, 'URGENT: Potato', 'no "30 kg" before the cut-off');
  await engine.lockWindow(ADMIN, 'MANUAL', ind.id);
  await engine.sendSos(ADMIN, { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01' });
  assert.equal(sent.at(-1).title, 'URGENT: Potato 30 kg', 'after the cut-off the gap is shown');
});

test('FR-40 AC3/AC4: Sourcing cannot clear a supplier city; Sourcing with no city cannot add suppliers', async (t) => {
  const { engine, call, login, v, buyer } = await puneSetup(t);
  assert.equal((await call('PATCH', `/api/staff/vendors/${v.id}`, buyer, { cities: [] })).status, 400, 'empty city refused');
  assert.equal((await call('PATCH', `/api/staff/vendors/${v.id}`, buyer, { cities: ['Atlantis'] })).status, 400, 'unknown city refused');
  assert.deepEqual(engine.vendor(v.id).cities, ['Pune']);
  const nocity = await login(MUMBAI_BUYER);
  assert.equal((await call('POST', '/api/staff/vendors', nocity, { name: 'X', email: 'x@x.test' })).status, 403, 'AC3 no city: cannot onboard');
  await assert.rejects(engine.importVendors({ role: 'SOURCING', email: MUMBAI_BUYER, cities: [] }, [{ name: 'Y', email: 'y@x.test' }]), { status: 400 }, 'AC3 no city: cannot import');
  await engine.updateVendor(ADMIN, v.id, { cities: [] });
  assert.deepEqual(engine.vendor(v.id).cities, [], 'Admin may clear it');
});

test('FR-47 AC1/AC2: a stopped Round 2 stays stopped after a release; accepted offers stay; other city refused; logged', async (t) => {
  const { engine, rows, call, v, buyer } = await puneSetup(t, { autoR2: true });
  const ind = await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune' });
  await engine.submitQuote(SUP(v), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 30 });
  await engine.lockWindow(ADMIN, 'MANUAL', ind.id); // gap 20 → Round 2 opens automatically
  const item = () => engine.store.get('indents', ind.id).items[0];
  assert.equal(item().round2.status, 'ACTIVE');
  const app = await engine.applyRound2(SUP(v), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', qty: 10, rate: 21 });
  await engine.reviewRound2(ADMIN, { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', application_id: app.application?.id || item().round2.applications[0].id, action: 'ACCEPT' });
  await engine.addStaff(ADMIN, { email: 'mum.sourcing@pluckk.in', name: 'Mum', cities: ['Mumbai'] });
  const mum = { ...engine.store.find('users', (u) => u.email === 'mum.sourcing@pluckk.in') };
  await assert.rejects(engine.stopRound2(mum, { indent_id: ind.id }), { status: 403 }, 'other city refused');
  assert.equal((await call('POST', '/api/staff/round2/stop', buyer, { indent_id: ind.id })).status, 200);
  assert.equal(item().round2.applications[0].status, 'ACCEPTED', 'AC1 accepted offer stays');
  const award = item().awards.find((a) => a.qty - a.released_qty > 0);
  await engine.releaseAward(SUP(v), { award_id: award.id, qty: 5, reason: 'rain' });
  assert.equal(item().round2.status, 'CLOSED', 'AC1 a later release does not reopen it automatically');
  assert.ok((await call('GET', '/api/staff/audit', buyer)).json.entries.some((e) => e.type === 'ROUND2_STOPPED'), 'AC2 logged');
  await engine.openRound2(ADMIN, { indent_id: ind.id });
  assert.equal(item().round2.status, 'ACTIVE', 'staff can still open it again by hand');
});

test('FR-40/FR-45 AC2: an older multi-city Sourcing user works only in the first city; settings show only that city', async (t) => {
  const { engine, call, login } = await boot(t);
  const buyer = await login(PUNE_BUYER);
  const u = engine.store.find('users', (x) => x.email === PUNE_BUYER);
  await engine.store.put('users', { ...u, cities: ['Pune', 'Mumbai'] }); // saved under the old several-cities rule
  assert.deepEqual(engine.userCities(engine.store.get('users', u.id)), ['Pune']);
  const s = (await call('GET', '/api/admin/settings', buyer)).json;
  assert.deepEqual(s.settings.cities.map((c) => c.name), ['Pune'], 'FR-45 AC2 other cities not sent');
  assert.deepEqual((await call('GET', '/api/staff/board', buyer)).json.settings.cities.map((c) => c.name), ['Pune']);
});

test('FR-43 AC1/AC2 + FR-42 AC1: staff add/switch-off guards; sign-out ends the token; logins logged under the city', async (t) => {
  const { engine, call, login } = await puneSetup(t);
  const admin = await login(ADMIN.email);
  assert.equal((await call('POST', '/api/admin/staff', admin, { email: SUPPLIER, cities: ['Pune'] })).status, 409, 'AC1 supplier email refused');
  assert.ok([400, 409].includes((await call('POST', '/api/admin/staff', admin, { email: ADMIN.email, cities: ['Pune'] })).status), 'AC1 Admin email refused');
  assert.equal(engine.store.find('users', (u) => u.email === ADMIN.email).role, 'ADMIN', 'AC1 Admin not turned into Sourcing');
  await engine.addStaff(ADMIN, { email: 'p2@pluckk.in', cities: ['Pune'] });
  const p2 = engine.store.find('users', (u) => u.email === 'p2@pluckk.in');
  assert.equal((await call('PATCH', `/api/admin/staff/${p2.id}`, admin, {})).status, 400, 'missing active does not switch off');
  assert.notEqual(engine.store.get('users', p2.id).active, false);
  const tok = await login(SUPPLIER);
  assert.equal((await call('POST', '/api/auth/logout', tok)).status, 200);
  assert.equal((await call('GET', '/api/auth/me', tok)).status, 401, 'signed-out token no longer works');
  const buyer = await login(PUNE_BUYER);
  const log = (await call('GET', '/api/staff/audit', buyer)).json.entries;
  assert.ok(log.some((e) => e.type === 'LOGIN' && e.title.includes(SUPPLIER)), 'FR-42 AC1 supplier login visible to their city');
});

test('FR-44 AC2/AC3: removal refused while a quote is live; allowed after the line is awarded to others; name kept on early drops', async (t) => {
  const { engine, rows, call, v, buyer } = await puneSetup(t);
  const ind = await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune' });
  await engine.submitQuote(SUP(v), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 50 });
  assert.equal((await call('DELETE', `/api/staff/vendors/${v.id}`, buyer)).status, 409, 'AC2 live quote blocks removal');
  const loser = await engine.onboardVendor(ADMIN, { name: 'Loser', email: 'loser@x.test', cities: ['Pune'] });
  await engine.setCatalog(ADMIN, loser.id, ['PLK-VEG-POT-01']);
  await engine.submitQuote({ role: 'VENDOR', vendor_id: loser.id, email: 'loser@x.test' }, { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 99, qty: 50 });
  await engine.lockWindow(ADMIN, 'MANUAL', ind.id);
  const r = await call('DELETE', `/api/staff/vendors/${loser.id}`, buyer);
  assert.equal(r.status, 200, `a supplier who lost the line can be removed: ${JSON.stringify(r.json)}`);
  assert.ok((await call('GET', '/api/staff/audit', buyer)).json.entries.some((e) => e.type === 'VENDOR_REMOVED'), 'AC3 logged');
});
