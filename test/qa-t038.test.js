// T-038: clauses the 2026-12-21 QA audits checked by hand (scratch probes) now proven by tests.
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
const city = (name, close) => ({ name, close_time_ist: close, arrival_cutoff_ist: '08:30', delivery_hub: 'Hub', rules: [] });
const CITIES = [city('Mumbai', '05:00'), city('Pune', '05:30')];
const PB = 'pune.buyer@pluckk.in';
const MB = 'mumbai.buyer@pluckk.in';
const PS = 'pune.sup@x.test';
const MS = 'mum.sup@x.test';
const POT = 'PLK-VEG-POT-01';

async function boot(t, { log } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, smtp: { url: '' }, sourcingEmails: [PB, MB], demoLogins: [PB, MB, PS, MS, ADMIN.email], port: 0 };
  let now = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST
  const pushed = [];
  const ctx = await createApp(cfg, { clock: () => now, log: log || { info() {}, warn() {}, error: console.error, log() {} }, sendPush: async (sub) => (pushed.push(sub.endpoint), { statusCode: 201 }) });
  await new Promise((r) => ctx.server.listen(0, r));
  t.after(() => ctx.close().catch(() => {}));
  const { engine } = ctx;
  await engine.updateSettings(ADMIN, { cities: CITIES });
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const call = async (method, url, token, body) => {
    const res = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const login = async (email) => (await (await fetch(`${base}/api/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).json()).token;
  const rows = (qty) => validateIndentRows([{ sku_code: POT, item_name: 'Potato', category: 'Vegetables', unit: 'kg', required_qty: qty }], engine.skuMap()).rows;
  // Two cities, each with a Sourcing user and a potato supplier, and an indent each.
  const sup = {};
  for (const [email, c] of [[PS, 'Pune'], [MS, 'Mumbai']]) {
    const v = await engine.onboardVendor(ADMIN, { name: email, email, cities: [c] });
    await engine.setCatalog(ADMIN, v.id, [POT]);
    sup[email] = v;
  }
  const mum = await engine.createIndent(ADMIN, { rows: rows(100), city: 'Mumbai' });
  const pune = await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune' });
  const tok = { pb: await login(PB), mb: await login(MB), adm: await login(ADMIN.email), ps: await login(PS), ms: await login(MS) };
  await call('PUT', '/api/me/cities', tok.pb, { cities: ['Pune'] });
  await call('PUT', '/api/me/cities', tok.mb, { cities: ['Mumbai'] });
  const listen = async (token) => {
    const s = ioClient(base, { auth: { token }, transports: ['websocket'] });
    const alerts = [];
    s.on('alert', (a) => alerts.push(a.title));
    await new Promise((r) => s.once('board', r));
    t.after(() => s.close());
    return alerts;
  };
  return { engine, call, tok, sup, mum, pune, pushed, listen, setNow: (iso) => (now = Date.parse(iso)), base };
}

test('FR-37 AC2: Sourcing is refused another city\'s indent detail, upload and Round 2 close/review/stop; Admin sees each city', async (t) => {
  const { call, tok, mum } = await boot(t);
  assert.equal((await call('GET', `/api/staff/indents/${mum.id}`, tok.pb)).status, 403, 'FR-37 AC2 indent detail of another city');
  assert.equal((await call('POST', '/api/staff/indents', tok.pb, { rows: [{ sku_code: POT, required_qty: 5 }], city: 'Mumbai', replace: true })).status, 403, 'FR-37 AC2 upload for another city');
  for (const [url, body] of [
    ['/api/staff/round2/close', { indent_id: mum.id, sku_code: POT }],
    ['/api/staff/round2/review', { indent_id: mum.id, sku_code: POT, application_id: 'x', action: 'ACCEPT' }],
    ['/api/staff/round2/stop', { indent_id: mum.id, final: true }],
  ])
    assert.equal((await call('POST', url, tok.pb, body)).status, 403, `FR-37 AC2 ${url} for another city`);
  assert.equal((await call('GET', '/api/staff/board?city=Mumbai', tok.adm)).json.indent.city, 'Mumbai', 'FR-37 AC2 Admin sees Mumbai');
  assert.equal((await call('GET', '/api/staff/board?city=Pune', tok.adm)).json.indent.city, 'Pune', 'FR-37 AC2 Admin sees Pune');
  assert.deepEqual((await call('GET', '/api/staff/indents', tok.adm)).json.indents.map((i) => i.city).sort(), ['Mumbai', 'Pune'], 'FR-37 AC2 Admin history lists every city');
});

test('FR-37 AC3/AC4: Round 2 only for the city\'s suppliers; cut-off and applicant alerts (socket and push) reach only that city\'s staff and Admin', async (t) => {
  const { engine, call, tok, mum, pushed, listen, setNow } = await boot(t);
  const ids = {};
  for (const [k, token] of Object.entries({ pb: tok.pb, mb: tok.mb, adm: tok.adm })) ids[k] = (await call('GET', '/api/auth/me', token)).json.user.id;
  for (const k of ['pb', 'mb', 'adm']) await engine.store.put('subscriptions', { id: `s-${k}`, endpoint: `https://fcm.googleapis.com/${k}`, keys: { p256dh: 'x', auth: 'y' }, user_id: ids[k], role: k === 'adm' ? 'ADMIN' : 'SOURCING', vendor_id: null });
  const [P, M, A] = [await listen(tok.pb), await listen(tok.mb), await listen(tok.adm)];
  await call('POST', '/api/vendor/quotes', tok.ms, { indent_id: mum.id, sku_code: POT, rate: 20, qty: 40 });

  setNow('2026-11-30T23:31:00Z'); // 05:01 IST: Mumbai due, Pune (05:30) not
  pushed.length = 0;
  await engine.tick();
  await new Promise((r) => setTimeout(r, 300));
  const cutoff = (list) => list.filter((x) => /cut-off/i.test(x)).length;
  assert.ok(cutoff(M) > 0 && cutoff(A) > 0, 'FR-37 AC4 Mumbai cut-off alert reaches Mumbai Sourcing and Admin');
  assert.equal(cutoff(P), 0, 'FR-37 AC4 no Mumbai cut-off alert to Pune Sourcing');
  assert.ok(!pushed.includes('https://fcm.googleapis.com/pb') && pushed.includes('https://fcm.googleapis.com/mb') && pushed.includes('https://fcm.googleapis.com/adm'), 'FR-37 AC4 push goes to Mumbai staff and Admin only');

  assert.equal((await call('POST', '/api/vendor/round2/apply', tok.ps, { indent_id: mum.id, sku_code: POT, qty: 10, rate: 21 })).status, 403, 'FR-37 AC3 Pune supplier cannot apply on Mumbai');
  pushed.length = 0;
  const before = { P: P.length, M: M.length };
  assert.equal((await call('POST', '/api/vendor/round2/apply', tok.ms, { indent_id: mum.id, sku_code: POT, qty: 10, rate: 21 })).status, 200);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(M.length > before.M && P.length === before.P, 'FR-37 AC4 Round 2 applicant alert to Mumbai Sourcing only');
  assert.ok(!pushed.includes('https://fcm.googleapis.com/pb') && pushed.includes('https://fcm.googleapis.com/adm'), 'FR-37 AC4 applicant push skips Pune, reaches Admin');
});

test('FR-37 AC1: one city\'s failed cut-off does not stop another city\'s', async (t) => {
  const errors = [];
  const { engine, mum, pune, setNow } = await boot(t, { log: { info() {}, warn() {}, error: (...a) => errors.push(a.join(' ')), log() {} } });
  const lock = engine._lock.bind(engine);
  engine._lock = async (indent, ...rest) => (indent.city === 'Mumbai' ? Promise.reject(new Error('disk full')) : lock(indent, ...rest));
  setNow('2026-11-30T23:31:00Z');
  await engine.tick(); // Mumbai due and failing
  setNow('2026-12-01T00:01:00Z'); // 05:31 IST: Pune due too
  await engine.tick();
  assert.ok(engine.store.get('indents', pune.id).items[0].locked_at, 'FR-37 AC1 Pune still locks');
  assert.ok(!engine.store.get('indents', mum.id).items[0].locked_at, 'Mumbai failed');
  assert.ok(errors.some((e) => /Mumbai cut-off failed/.test(e)), 'the failure is logged with its city');
});

test('FR-38 AC1/AC3: an application naming two cities is refused; a case rename re-spells applications', async (t) => {
  const { engine } = await boot(t);
  const form = { name: 'A', contact_person: 'B', phone: '+919800000000', supplies: 'potato', vendor_form_submitted: true };
  await assert.rejects(engine.submitApplication('two@x.test', 'g1', { ...form, cities: ['Mumbai', 'Pune'] }), (e) => e.status === 400, 'FR-38 AC1 two cities refused');
  await engine.updateSettings(ADMIN, { cities: [city('mumbai', '05:00'), CITIES[1]] });
  await engine.submitApplication('one@x.test', 'g2', { ...form, cities: ['mumbai'] });
  await engine.updateSettings(ADMIN, { cities: CITIES });
  assert.deepEqual(engine.store.find('applications', (a) => a.email === 'one@x.test').cities, ['Mumbai'], 'FR-38 AC3 application re-spelled');
});

test('FR-50 AC2/AC3: Admin closes Round 2 for good over HTTP; the waiting supplier is told; the next indent opens Round 2 again', async (t) => {
  const { engine, call, tok, sup, pune, listen } = await boot(t);
  const supplier = { role: 'VENDOR', vendor_id: sup[PS].id, email: PS };
  await engine.submitQuote(supplier, { indent_id: pune.id, sku_code: POT, rate: 20, qty: 10 });
  await engine.lockWindow(ADMIN, 'MANUAL', pune.id); // gap 40 -> Round 2 opens
  await engine.applyRound2(supplier, { indent_id: pune.id, sku_code: POT, qty: 10, rate: 20 });
  const told = await listen(tok.ps);
  assert.equal((await call('POST', '/api/staff/round2/stop', tok.adm, { indent_id: pune.id, final: true })).status, 200, 'FR-50 AC2 Admin closes for good');
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(told.length > 0, 'FR-50 AC2 the waiting supplier is told');
  const board = (await call('GET', '/api/staff/board?city=Pune', tok.adm)).json;
  assert.ok(board.indent.round2_final?.at && board.indent.round2_final.by === ADMIN.email, 'FR-50 AC3 time and who are recorded');

  const next = await engine.createIndent(ADMIN, { rows: validateIndentRows([{ sku_code: POT, item_name: 'Potato', category: 'Vegetables', unit: 'kg', required_qty: 30 }], engine.skuMap()).rows, city: 'Pune', replace: true });
  await engine.lockWindow(ADMIN, 'MANUAL', next.id); // nobody quoted: gap 30
  assert.equal(engine.store.get('indents', next.id).items[0].round2.status, 'ACTIVE', 'FR-50 AC3 the next indent opens Round 2 again');
});

test('FR-40 AC5: a Sourcing user whose city was removed is asked to pick again, once', async (t) => {
  const { engine, call, tok } = await boot(t);
  await engine.updateSettings(ADMIN, { cities: [CITIES[0]] }); // Pune removed
  assert.equal((await call('GET', '/api/staff/board', tok.pb)).json.needs_cities, true, 'FR-40 AC5 asked to pick again');
  assert.equal((await call('PUT', '/api/me/cities', tok.pb, { cities: ['Mumbai'] })).status, 200, 'FR-40 AC5 may pick an existing city');
  assert.equal((await call('GET', '/api/staff/board', tok.pb)).json.city, 'Mumbai');
  assert.equal((await call('PUT', '/api/me/cities', tok.pb, { cities: ['Mumbai'] })).status, 403, 'FR-40 AC1 after that only Admin changes it');
});

test('FR-40 AC5: also for a supplier, and for an older two-city Sourcing record whose first city was removed', async (t) => {
  const { engine, call, tok, mum } = await boot(t);
  const u = engine.store.find('users', (x) => x.email === MB);
  await engine.store.put('users', { ...u, cities: ['Pune', 'Mumbai'] }); // older multi-city pick; Sourcing works in the first
  await engine.updateSettings(ADMIN, { cities: [CITIES[0]] }); // Pune removed
  assert.equal((await call('GET', '/api/staff/board', tok.mb)).json.needs_cities, true, 'FR-40 AC5 two-city record asked to pick again');
  assert.equal((await call('PUT', '/api/me/cities', tok.mb, { cities: ['Mumbai'] })).status, 200);
  assert.equal((await call('GET', '/api/vendor/board', tok.ps)).json.needs_cities, true, 'FR-40 AC5 supplier whose city was removed is asked to pick');
  assert.equal((await call('POST', '/api/vendor/quotes', tok.ps, { indent_id: mum.id, sku_code: POT, rate: 20, qty: 5 })).status, 403, 'FR-40 AC5 until they pick they serve no city');
  assert.equal((await call('PUT', '/api/me/cities', tok.ps, { cities: ['Mumbai'] })).status, 200);
  assert.equal((await call('PUT', '/api/me/cities', tok.ps, { cities: ['Mumbai'] })).status, 403, 'FR-42 AC2 then set once again');
  assert.equal((await call('GET', '/api/vendor/board', tok.ms)).json.needs_cities, false, 'a supplier whose city still exists is not asked');
});
