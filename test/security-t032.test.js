// T-032 security pass (NFR Security): findings of the 2026-12-21 review, each proven fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as ioClient } from 'socket.io-client';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';
import { validateIndentRows } from '../server/domain/indentParse.js';

const ADMIN = { id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN', name: 'Om' };
const CITIES = [{ name: 'Mumbai', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: 'Turbhe', rules: [] }];
const DESK = 'desk@pluckk.in';
const V1 = 'v1@x.test';
const V2 = 'v2@x.test';
const POT = 'PLK-VEG-POT-01';

async function boot(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, otpDevEcho: false, smtp: { url: '' }, demoLogins: [DESK, V1, V2, ADMIN.email], port: 0, ...extra };
  let now = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST, bidding open
  const pushed = [];
  const ctx = await createApp(cfg, { clock: () => now, log: { info() {}, warn() {}, error() {}, log() {} }, sendPush: async (sub, payload) => (pushed.push({ endpoint: sub.endpoint, ...JSON.parse(payload) }), { statusCode: 201 }) });
  await new Promise((r) => ctx.server.listen(0, r));
  t.after(() => ctx.close().catch(() => {}));
  const { engine } = ctx;
  await engine.updateSettings(ADMIN, { cities: CITIES });
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const raw = (method, url, { token, body, type = 'application/json' } = {}) =>
    fetch(base + url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': type } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const call = async (method, url, opts) => {
    const res = await raw(method, url, opts);
    return { status: res.status, type: res.headers.get('content-type') || '', json: await res.json().catch(() => null) };
  };
  const login = async (email) => (await call('POST', '/api/auth/demo', { body: { email } })).json.token;
  return { ctx, engine, base, raw, call, login, pushed, advance: (ms) => (now += ms) };
}

test('T-032 NFR Security: a crafted email cannot stall the server (linear email check)', async (t) => {
  const { call, engine } = await boot(t);
  const evil = `a@${'.'.repeat(60000)}@`;
  let start = Date.now();
  assert.equal((await call('POST', '/api/auth/request-otp', { body: { email: evil } })).status, 400);
  // The old regex took ~7.5 s on this input; 2 s leaves room for a busy CI machine running every test file at once.
  assert.ok(Date.now() - start < 2000, `login check took ${Date.now() - start} ms`);
  start = Date.now();
  await assert.rejects(engine.onboardVendor(ADMIN, { name: 'X', email: evil }));
  await assert.rejects(engine.addStaff(ADMIN, { email: evil, name: 'X', cities: ['Mumbai'] }));
  assert.ok(Date.now() - start < 2000, `onboard check took ${Date.now() - start} ms`);
});

test('FR-30 AC1: the per-IP login limit cannot be dodged by changing the path\'s case or adding a slash', async (t) => {
  const { call } = await boot(t, { otpIpLimit: 10 });
  for (let i = 0; i < 10; i++) await call('POST', '/api/auth/request-otp', { body: { email: `n${i}@nowhere.test` } });
  for (const p of ['/api/auth/request-otp', '/api/auth/Request-OTP', '/api/auth/request-otp/'])
    assert.equal((await call('POST', p, { body: { email: 'x@nowhere.test' } })).status, 429, `${p} limited`);
});

test('T-032 NFR Security: login codes are never shown on screen unless OTP_DEV_ECHO=true is set', () => {
  if (process.env.OTP_DEV_ECHO === undefined) assert.equal(config.otpDevEcho, false, 'off by default, even without NODE_ENV=production');
});

test('T-032 NFR Security: a malformed JSON body gets a JSON 400, never an HTML stack trace', async (t) => {
  const { call } = await boot(t);
  const r = await call('POST', '/api/auth/request-otp', { body: '{"email":' });
  assert.equal(r.status, 400);
  assert.match(r.type, /application\/json/);
});

test('FR-41 + T-032: a supplier flipping their quantity cannot flood staff and rivals with alerts (one per line per minute)', async (t) => {
  const { engine, call, login, pushed, advance } = await boot(t);
  const ids = {};
  for (const email of [V1, V2]) {
    const v = await engine.onboardVendor(ADMIN, { name: email, email, cities: ['Mumbai'] });
    await engine.setCatalog(ADMIN, v.id, [POT]);
    ids[email] = v.id;
  }
  const rows = validateIndentRows([{ sku_code: POT, item_name: 'Potato', category: 'Vegetables', unit: 'kg', required_qty: 100 }], engine.skuMap()).rows;
  const ind = await engine.createIndent(ADMIN, { rows, city: 'Mumbai' });
  const desk = await login(DESK);
  await call('PUT', '/api/me/cities', { token: desk, body: { cities: ['Mumbai'] } });
  const deskId = (await call('GET', '/api/auth/me', { token: desk })).json.user.id;
  await engine.store.put('subscriptions', { id: 's-desk', endpoint: 'https://fcm.googleapis.com/desk', keys: { p256dh: 'x', auth: 'y' }, user_id: deskId, role: 'SOURCING', vendor_id: null });
  await engine.store.put('subscriptions', { id: 's-v2', endpoint: 'https://fcm.googleapis.com/v2', keys: { p256dh: 'x', auth: 'y' }, user_id: 'u-v2', role: 'VENDOR', vendor_id: ids[V2] });
  const v1 = await login(V1);
  for (let i = 0; i < 20; i++) await call('POST', '/api/vendor/quotes', { token: v1, body: { indent_id: ind.id, sku_code: POT, rate: 20, qty: i % 2 ? 10 : 90 } });
  await new Promise((r) => setTimeout(r, 200));
  const to = (e) => pushed.filter((p) => p.endpoint === `https://fcm.googleapis.com/${e}`).length;
  assert.equal(to('desk'), 1, 'one shortfall alert to staff for the burst');
  assert.equal(to('v2'), 1, 'one "quotes welcome" alert to the rival for the burst');
  assert.equal(engine.store.get('indents', ind.id).items[0].prelock_releases.length, 10, 'every drop is still recorded');
  advance(61_000);
  await call('POST', '/api/vendor/quotes', { token: v1, body: { indent_id: ind.id, sku_code: POT, rate: 20, qty: 90 } });
  await call('POST', '/api/vendor/quotes', { token: v1, body: { indent_id: ind.id, sku_code: POT, rate: 20, qty: 10 } });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(to('desk'), 2, 'a drop a minute later alerts again');
  const v2 = await login(V2);
  await call('POST', '/api/vendor/quotes', { token: v2, body: { indent_id: ind.id, sku_code: POT, rate: 19, qty: 50 } });
  await call('POST', '/api/vendor/quotes', { token: v2, body: { indent_id: ind.id, sku_code: POT, rate: 19, qty: 5 } });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(to('desk'), 3, 'another supplier\'s drop in the same minute still alerts at once');
});

test('FR-15 + D-014: a worse shortfall always alerts; the quiet minute counts from the last alert sent', async (t) => {
  const { engine, call, login, pushed, advance } = await boot(t);
  const v = await engine.onboardVendor(ADMIN, { name: 'V1', email: V1, cities: ['Mumbai'] });
  await engine.setCatalog(ADMIN, v.id, [POT]);
  const rows = validateIndentRows([{ sku_code: POT, item_name: 'Potato', category: 'Vegetables', unit: 'kg', required_qty: 100 }], engine.skuMap()).rows;
  const ind = await engine.createIndent(ADMIN, { rows, city: 'Mumbai' });
  const desk = await login(DESK);
  await call('PUT', '/api/me/cities', { token: desk, body: { cities: ['Mumbai'] } });
  const deskId = (await call('GET', '/api/auth/me', { token: desk })).json.user.id;
  await engine.store.put('subscriptions', { id: 's-desk', endpoint: 'https://fcm.googleapis.com/desk', keys: { p256dh: 'x', auth: 'y' }, user_id: deskId, role: 'SOURCING', vendor_id: null });
  const v1 = await login(V1);
  const quote = (qty) => call('POST', '/api/vendor/quotes', { token: v1, body: { indent_id: ind.id, sku_code: POT, rate: 20, qty } });
  const alerts = () => pushed.filter((p) => p.endpoint === 'https://fcm.googleapis.com/desk');
  const settle = () => new Promise((r) => setTimeout(r, 150));
  await quote(100);
  await quote(90); // 10 kg uncovered
  advance(30_000);
  await call('POST', '/api/vendor/quotes/withdraw', { token: v1, body: { indent_id: ind.id, sku_code: POT, reason: 'Truck broke' } }); // 100 kg uncovered
  await settle();
  assert.equal(alerts().length, 2, 'FR-15 the full back-out alerts at once, inside the minute');
  assert.match(alerts().at(-1).body, /Uncovered now 100 kg/);

  advance(120_000);
  await quote(90);
  let n = alerts().length;
  for (let i = 0; i < 6; i++) { // flip 90 <-> 10 every 50 s for 5 minutes
    await quote(10);
    advance(25_000);
    await quote(90);
    advance(25_000);
  }
  await settle();
  n = alerts().length - n;
  assert.ok(n >= 3 && n <= 6, `D-014 about one alert per minute while flipping (got ${n} in 5 min)`);

  advance(120_000);
  n = alerts().length;
  for (let i = 0; i < 40; i++) { // each drop 0.5 kg deeper than the last: always "worse"
    await quote(100);
    await quote(80 - i * 0.5);
  }
  await settle();
  assert.ok(alerts().length - n <= 3, `D-014 at most 3 alerts per supplier per line per minute (got ${alerts().length - n})`);
});

test('FR-15 + T-032: each drop is saved with the indent at once (not only on its next write)', async (t) => {
  const { engine, call, login } = await boot(t);
  const v = await engine.onboardVendor(ADMIN, { name: 'V1', email: V1, cities: ['Mumbai'] });
  await engine.setCatalog(ADMIN, v.id, [POT]);
  const rows = validateIndentRows([{ sku_code: POT, item_name: 'Potato', category: 'Vegetables', unit: 'kg', required_qty: 100 }], engine.skuMap()).rows;
  const ind = await engine.createIndent(ADMIN, { rows, city: 'Mumbai' });
  const v1 = await login(V1);
  await call('POST', '/api/vendor/quotes', { token: v1, body: { indent_id: ind.id, sku_code: POT, rate: 20, qty: 100 } });
  const saved = [];
  const put = engine.store.put.bind(engine.store);
  engine.store.put = (kind, doc) => (kind === 'indents' && saved.push(JSON.parse(JSON.stringify(doc))), put(kind, doc));
  await call('POST', '/api/vendor/quotes', { token: v1, body: { indent_id: ind.id, sku_code: POT, rate: 20, qty: 70 } });
  assert.equal(saved.at(-1)?.items[0].prelock_releases.length, 1, 'the last saved copy holds the drop');
});

test('T-032 NFR Security: socket "refresh" spam does not rebuild a board per message', async (t) => {
  const { base, login } = await boot(t);
  const s = ioClient(base, { auth: { token: await login(DESK) }, transports: ['websocket'] });
  t.after(() => s.close());
  let boards = 0;
  s.on('board', () => boards++);
  await new Promise((r) => s.once('board', r));
  for (let i = 0; i < 200; i++) s.emit('refresh');
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(boards <= 3, `${boards} boards for 200 refreshes`);
});

test('FR-46 AC3 + T-032: signing out also stops that user\'s phone alerts on every device', async (t) => {
  const { engine, call, login } = await boot(t);
  const desk = await login(DESK);
  const id = (await call('GET', '/api/auth/me', { token: desk })).json.user.id;
  await engine.store.put('subscriptions', { id: 's1', endpoint: 'https://fcm.googleapis.com/shop-phone', keys: { p256dh: 'x', auth: 'y' }, user_id: id, role: 'SOURCING', vendor_id: null });
  assert.equal((await call('POST', '/api/auth/logout', { token: desk })).status, 200);
  assert.equal(engine.store.all('subscriptions').filter((s) => s.user_id === id).length, 0);
});

test('FR-40 AC5 + FR-41: a supplier whose city was removed sees no indent of another city', async (t) => {
  const { engine, call, login } = await boot(t);
  await engine.updateSettings(ADMIN, { cities: [...CITIES, { ...CITIES[0], name: 'Pune' }] });
  await engine.onboardVendor(ADMIN, { name: 'P', email: V1, cities: ['Pune'] });
  const rows = validateIndentRows([{ sku_code: POT, item_name: 'Potato', category: 'Vegetables', unit: 'kg', required_qty: 5 }], engine.skuMap()).rows;
  await engine.createIndent(ADMIN, { rows, city: 'Mumbai' });
  await engine.updateSettings(ADMIN, { cities: CITIES }); // Pune removed
  const board = (await call('GET', '/api/vendor/board', { token: await login(V1) })).json;
  assert.equal(board.needs_cities, true);
  assert.equal(board.indent, null, 'no Mumbai indent header');
});
