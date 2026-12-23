// QA T-018 (2026-12-17): checks the spec QA auditor found missing from the repo tests (probes P1-P7).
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
const PUNE = 'pune.buyer@pluckk.in';
const MUM = 'mumbai.buyer@pluckk.in';
const SUP = 'sup@x.test';
const SUP2 = 'sup2@x.test';

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-probe-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, smtp: { url: '' }, sourcingEmails: [PUNE, MUM], demoLogins: [PUNE, MUM, SUP, SUP2, ADMIN.email, 'p2@pluckk.in'], port: 0 };
  let now = Date.parse('2026-11-30T19:00:00Z');
  const ctx = await createApp(cfg, { clock: () => now, log: quietLog });
  await new Promise((r) => ctx.server.listen(0, r));
  t.after(() => ctx.close().catch(() => {}));
  const { engine } = ctx;
  await engine.updateSettings(ADMIN, { cities: CITIES, auto_round2_on_gap: true });
  const rows = (qty) => validateIndentRows([{ sku_code: 'PLK-VEG-POT-01', item_name: 'Potato', category: 'Vegetables', unit: 'kg', required_qty: qty }], engine.skuMap()).rows;
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const call = async (method, url, token, body) => {
    const res = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  };
  const login = async (email) => (await (await fetch(`${base}/api/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).json()).token;
  return { ctx, engine, base, rows, call, login };
}
const V = (v, email) => ({ role: 'VENDOR', vendor_id: v.id, email });

test('FR-40 AC4: other-city application hidden and review refused', async (t) => {
  const { engine, call, login } = await boot(t);
  await engine.store.put('applications', { id: 'app1', email: 'k@x.test', name: 'K', phone: '1', cities: ['Mumbai'], status: 'PENDING', created_at: engine.iso() });
  const pune = await login(PUNE);
  await call('PUT', '/api/me/cities', pune, { cities: ['Pune'] });
  assert.deepEqual((await call('GET', '/api/staff/applications', pune)).json.applications, []);
  assert.equal((await call('POST', '/api/staff/applications/app1/review', pune, { action: 'REJECT', note: 'no' })).status, 403);
  const nocity = await login(MUM);
  assert.deepEqual((await call('GET', '/api/staff/applications', nocity)).json.applications, [], 'AC3 no-city sees no city applications');
});

test('FR-42 AC1: legacy audit entry (no city_key field) is Admin-only', async (t) => {
  const { engine, call, login } = await boot(t);
  await engine.store.appendAudit({ id: 'legacy1', at: engine.iso(), type: 'LEGACY', severity: 'info', title: 'legacy-entry', message: '', indent_id: null, sku_code: null, actor: ADMIN, data: null });
  const pune = await login(PUNE);
  await call('PUT', '/api/me/cities', pune, { cities: ['Pune'] });
  assert.ok(!(await call('GET', '/api/staff/audit', pune)).json.entries.some((e) => e.title === 'legacy-entry'));
  const admin = await login(ADMIN.email);
  assert.ok((await call('GET', '/api/staff/audit', admin)).json.entries.some((e) => e.title === 'legacy-entry'));
});

test('FR-44 AC1/AC2/AC3: subscriptions deleted; pending R2 blocks; PO CSV + early-drop name kept', async (t) => {
  const { engine, call, login, rows } = await boot(t);
  const a = await engine.onboardVendor(ADMIN, { name: 'Alpha', email: SUP, cities: ['Pune'] });
  const b = await engine.onboardVendor(ADMIN, { name: 'Beta', email: SUP2, cities: ['Pune'] });
  for (const v of [a, b]) await engine.setCatalog(ADMIN, v.id, ['PLK-VEG-POT-01']);
  await engine.store.put('subscriptions', { id: 'sub1', vendor_id: b.id, user_id: 'x', role: 'VENDOR', endpoint: 'https://e/1' });
  const ind = await engine.createIndent(ADMIN, { rows: rows(100), city: 'Pune' });
  // Beta quotes then drops part (early drop), then withdraws: not busy
  await engine.submitQuote(V(b, SUP2), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 30, qty: 40 });
  await engine.submitQuote(V(b, SUP2), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 30, qty: 20 });
  await engine.submitQuote(V(a, SUP), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 50 });
  await engine.lockWindow(ADMIN, 'MANUAL', ind.id); // gap -> R2 auto-opens
  const admin = await login(ADMIN.email);
  // pending R2 offer by Alpha blocks Alpha's removal (Alpha also has an award, so check Beta via R2)
  await engine.applyRound2(V(b, SUP2), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', qty: 10, rate: 31 });
  assert.equal((await call('DELETE', `/api/staff/vendors/${b.id}`, admin)).status, 409, 'AC2 pending R2 offer blocks');
  const item = () => engine.store.get('indents', ind.id).items[0];
  // Beta's award? Beta quoted 20 @30, Alpha 50 @20; need 100 -> both awarded. Close indent to allow removal.
  await engine.store.put('indents', { ...engine.store.get('indents', ind.id), status: 'CLOSED' });
  const r = await call('DELETE', `/api/staff/vendors/${b.id}`, admin);
  assert.equal(r.status, 200, r.text);
  assert.ok(!engine.store.get('subscriptions', 'sub1'), 'AC1 subscription deleted');
  const csv = (await call('GET', `/api/staff/indents/${ind.id}/po.csv`, admin)).text;
  assert.ok(csv.includes('Beta'), 'AC3 PO CSV keeps removed supplier name');
  const sum = (await call('GET', `/api/staff/indents/${ind.id}/summary.csv`, admin)).text;
  assert.ok(sum.includes('Beta'), 'AC3 summary CSV keeps name');
  assert.equal(item().prelock_releases[0].vendor_name, 'Beta', 'early drop stores name');
});

test('FR-41 AC2: post-cut-off supplier board shows only own awards and the gap', async (t) => {
  const { engine, call, login, rows } = await boot(t);
  const a = await engine.onboardVendor(ADMIN, { name: 'Alpha', email: SUP, cities: ['Pune'] });
  const b = await engine.onboardVendor(ADMIN, { name: 'Beta', email: SUP2, cities: ['Pune'] });
  for (const v of [a, b]) await engine.setCatalog(ADMIN, v.id, ['PLK-VEG-POT-01']);
  const ind = await engine.createIndent(ADMIN, { rows: rows(100), city: 'Pune' });
  await engine.submitQuote(V(a, SUP), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 50 });
  await engine.submitQuote(V(b, SUP2), { indent_id: ind.id, sku_code: 'PLK-VEG-POT-01', rate: 25, qty: 30 });
  await engine.lockWindow(ADMIN, 'MANUAL', ind.id);
  const bb = await call('GET', '/api/vendor/board', await login(SUP2));
  const it = bb.json.items.find((i) => i.sku_code === 'PLK-VEG-POT-01');
  assert.equal(it.my_awards.length, 1);
  assert.equal(it.my_awards[0].qty, 30);
  assert.equal(it.remaining_qty, 20, 'gap shown after cut-off');
  assert.ok(!bb.text.includes('Alpha') && !bb.text.includes(a.id), 'no rival identity');
  assert.ok(!/"rate":20\b/.test(bb.text), 'no rival rate');
});

test('FR-43 AC2: switched-off Sourcing gets no staff alert and the socket is cut on next publish', async (t) => {
  const { engine, base, call, login, rows } = await boot(t);
  await engine.addStaff(ADMIN, { email: 'p2@pluckk.in', name: 'P2', cities: ['Pune'] });
  const tok = await login('p2@pluckk.in');
  const s = ioClient(base, { auth: { token: tok }, transports: ['websocket'] });
  const alerts = [];
  let disconnected = false;
  s.on('alert', (a) => alerts.push(a.title));
  s.on('disconnect', () => (disconnected = true));
  await new Promise((r) => s.once('board', r));
  const id = engine.store.find('users', (u) => u.email === 'p2@pluckk.in').id;
  await engine.setStaffActive(ADMIN, id, false);
  await engine.createIndent(ADMIN, { rows: rows(50), city: 'Pune' });
  engine.notifier.staff({ title: 'probe-alert', body: 'x' }, 'Pune');
  await new Promise((r) => setTimeout(r, 400));
  s.close();
  assert.ok(!alerts.includes('probe-alert'), 'no staff alert');
  assert.ok(disconnected, 'live feed cut');
});

test('FR-40 / DS-007: an older multi-city Sourcing user gets alerts only for their first city', async (t) => {
  const { engine, base, login } = await boot(t);
  const tok = await login(PUNE);
  const u = engine.store.find('users', (x) => x.email === PUNE);
  await engine.store.put('users', { ...u, cities: ['Pune', 'Mumbai'] });
  assert.deepEqual(engine.userCities(engine.store.get('users', u.id)), ['Pune']);
  const s = ioClient(base, { auth: { token: tok }, transports: ['websocket'] });
  const alerts = [];
  s.on('alert', (a) => alerts.push(a.title));
  await new Promise((r) => s.once('board', r));
  engine.notifier.staff({ title: 'mumbai-alert', body: 'x' }, 'Mumbai');
  await new Promise((r) => setTimeout(r, 300));
  s.close();
  assert.ok(!alerts.includes('mumbai-alert'), 'no alert for a city they cannot act on');
});

test('FR-40 AC4 / FR-46 AC5: Sourcing edits a city-less supplier; "all devices" sign-out ends the login on every device', async (t) => {
  const { engine, call, login } = await boot(t);
  const loose = await engine.onboardVendor(ADMIN, { name: 'Loose', email: 'loose@x.test' });
  const pune = await login(PUNE);
  await call('PUT', '/api/me/cities', pune, { cities: ['Pune'] });
  assert.equal((await call('PATCH', `/api/staff/vendors/${loose.id}`, pune, { phone: '+911' })).status, 200, 'phone-only edit of city-less supplier works');
  assert.equal((await call('PATCH', `/api/staff/vendors/${loose.id}`, pune, { phone: '+912', cities: [] })).status, 200, 'UI-style PATCH keeping no city is allowed');
  assert.equal((await call('PATCH', `/api/staff/vendors/${loose.id}`, pune, { cities: ['Pune'] })).status, 200, 'assigns own city');
  const a1 = await login(ADMIN.email);
  const a2 = await login(ADMIN.email);
  await call('POST', '/api/auth/logout', a1, { all: true });
  assert.equal((await call('GET', '/api/auth/me', a2)).status, 401, 'FR-46 AC5: ended on every device');
  assert.equal((await call('GET', '/api/staff/board', pune)).status, 200, 'other users unaffected');
});
