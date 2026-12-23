// End-to-end night cycle over real HTTP + Socket.io against a temp JSON store and a real (in-memory) MongoDB, with a fake clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as ioClient } from 'socket.io-client';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';

const quietLog = { info() {}, warn() {}, error: console.error, log() {} };

test('full night cycle on the JSON file store', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  await nightCycle(t, { dataFile: path.join(dir, 'db.json'), mongoUri: '' });
});

test('full night cycle on MongoDB', async (t) => {
  if (process.env.SKIP_MONGO_TEST) return t.skip('SKIP_MONGO_TEST set');
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  t.after(() => mongod.stop());
  await nightCycle(t, { mongoUri: mongod.getUri(), mongoDb: 'pluckk_test' });
});

// upload → quotes → 5 AM lock → release → Round 2 → PO → restart
async function nightCycle(t, storeCfg) {
  const cfg = { ...config, ...storeCfg, sourcingEmails: ['night.desk@pluckk.in'], demoMode: false, otpDevEcho: true, otpResendSeconds: 0, otpIpLimit: 1000, smtp: { url: '' }, port: 0 };
  let now = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST, 1 Dec 2026
  const clock = () => now;

  let ctx = await createApp(cfg, { clock, log: quietLog });
  await new Promise((r) => ctx.server.listen(0, r));
  let base = `http://127.0.0.1:${ctx.server.address().port}`;
  t.after(() => ctx.close().catch(() => {}));

  const call = async (method, url, { token, body, form } = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: form || (body ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, json, text };
  };
  const login = async (email) => {
    const a = await call('POST', '/api/auth/request-otp', { body: { email } });
    assert.equal(a.status, 200, JSON.stringify(a.json));
    const wrong = await call('POST', '/api/auth/verify-otp', { body: { email, code: a.json.dev_code === '000000' ? '111111' : '000000' } });
    assert.equal(wrong.status, 401);
    const b = await call('POST', '/api/auth/verify-otp', { body: { email, code: a.json.dev_code } });
    assert.equal(b.status, 200);
    return b.json;
  };

  // --- auth & roles
  const adminS = await login('om.mahindroo@pluckk.co.in');
  assert.equal(adminS.user.role, 'ADMIN');
  const srcS = await login('night.desk@pluckk.in');
  assert.equal(srcS.user.role, 'SOURCING');
  const admin = adminS.token;
  const src = srcS.token;
  assert.equal((await call('PUT', '/api/me/cities', { token: src, body: { cities: ['Mumbai'] } })).status, 200, 'FR-40 AC1 Sourcing picks one city');
  assert.equal((await call('POST', '/api/auth/request-otp', { body: { email: 'stranger@gmail.com' } })).status, 403, 'unknown supplier cannot log in');
  assert.equal((await call('GET', '/api/staff/board')).status, 401);
  const forged = 'plk_token_' + Buffer.from(JSON.stringify({ id: adminS.user.id })).toString('base64');
  assert.equal((await call('GET', '/api/staff/board', { token: forged })).status, 401, 'old-style forged token rejected');

  // --- onboard suppliers (BRD example V1/V2/V3 all supply potato)
  const POT = 'PLK-VEG-POT-01';
  const vend = {};
  for (const n of ['v1', 'v2', 'v3']) {
    const r = await call('POST', '/api/staff/vendors', { token: src, body: { name: `Vendor ${n.toUpperCase()}`, email: `${n}@supplier.test`, phone: '+919800000000', supplied_skus: [POT, 'PLK-VEG-ONI-02'] } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    vend[n] = { id: r.json.id };
  }
  assert.equal((await call('PUT', `/api/staff/vendors/${vend.v1.id}/ratings`, { token: src, body: { quality: 5, price: 5, fill_rate: 5, delivery_time: 5 } })).status, 403, 'FR-13 only admin rates');
  for (const n of ['v1', 'v2', 'v3']) vend[n].token = (await login(`${n}@supplier.test`)).token;

  // --- FR-22 directory, FR-04 SKU master, FR-07 catalogue
  const dirV1 = (await call('GET', '/api/staff/vendors', { token: src })).json.vendors.find((v) => v.id === vend.v1.id);
  assert.deepEqual([dirV1.email, dirV1.phone, dirV1.supplied_skus.includes(POT), typeof dirV1.composite_rating], ['v1@supplier.test', '+919800000000', true, 'number'], 'FR-22 directory shows contact, catalogue and rating');
  const sku = { sku_code: 'PLK-TEST-77', item_name: 'Test Gourd', category: 'Vegetables', unit: 'kg', benchmark_rate: 12, active: false };
  assert.equal((await call('POST', '/api/admin/sku-master', { token: src, body: sku })).status, 403, 'FR-04 only Admin edits the SKU master');
  assert.equal((await call('POST', '/api/admin/sku-master', { token: admin, body: sku })).status, 200, 'FR-04 Admin adds a SKU');
  const master = (await call('GET', '/api/sku-master', { token: admin })).json;
  assert.deepEqual((Array.isArray(master) ? master : master.skus).filter((s) => s.sku_code === 'PLK-TEST-77').map((s) => [s.benchmark_rate, s.active]), [[12, false]], 'FR-04 benchmark and active flag saved');
  assert.equal((await call('PUT', '/api/vendor/catalog', { token: vend.v1.token, body: { supplied_skus: [POT] } })).json.supplied_skus.length, 1, 'FR-07 supplier sets own catalogue');
  assert.equal((await call('PUT', `/api/staff/vendors/${vend.v1.id}/catalog`, { token: src, body: { supplied_skus: [POT, 'PLK-VEG-ONI-02'] } })).status, 200, 'FR-07 Sourcing sets a supplier catalogue');

  // --- indent upload (preview, then commit)
  const csv = fs.readFileSync(path.join(cfg.rootDir, 'samples', 'sample-indent.csv'));
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'sample-indent.csv');
  const prev = await call('POST', '/api/staff/indents/preview', { token: src, form });
  assert.equal(prev.status, 200, JSON.stringify(prev.json));
  assert.equal(prev.json.errors.length, 0);
  assert.deepEqual(prev.json.unmatched, ['PLK-VEG-DRU-99'], 'FR-06 unmatched SKU flagged');
  const rows = prev.json.rows.map((r) => (r.sku_code === POT ? { ...r, required_qty: 100, target_rate: 25, components: undefined } : r));
  const up = await call('POST', '/api/staff/indents', { token: src, body: { rows, title: 'Night indent' } });
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.equal((await call('POST', '/api/staff/indents', { token: src, body: { rows } })).status, 409, 'second upload needs explicit replace');

  // vendor sees only catalogue SKUs, never the unmatched line
  const vb = await call('GET', '/api/vendor/board', { token: vend.v1.token });
  assert.deepEqual(vb.json.items.map((i) => i.sku_code).sort(), ['PLK-VEG-ONI-02', POT]);
  assert.equal(vb.json.indent.window.closes_at, '2026-11-30T23:30:00.000Z');
  assert.ok(vb.json.indent.delivery?.hub, 'FR-24 supplier sees the delivery hub of this indent');

  // --- quotes
  const quote = (v, body) => call('POST', '/api/vendor/quotes', { token: vend[v].token, body });
  assert.equal((await quote('v2', { sku_code: POT, rate: 29, qty: 100 })).status, 200);
  assert.equal((await quote('v1', { sku_code: POT, rate: 27, qty: 50 })).status, 200);
  now += 1000;
  assert.equal((await quote('v3', { sku_code: POT, rate: 28, qty: 100 })).status, 200);
  assert.equal((await quote('v1', { sku_code: 'PLK-FRU-BAN-08', rate: 10, qty: 5 })).status, 403, 'not in catalogue');
  assert.equal((await quote('v1', { sku_code: POT, rate: 27, qty: 500 })).status, 400, 'cannot exceed requirement');
  assert.equal((await quote('v1', { sku_code: POT, rate: -1, qty: 5 })).status, 400);
  assert.equal((await call('POST', '/api/vendor/quotes', { token: vend.v1.token, body: { sku_code: POT, rate: 1, qty: 100, vendor_id: vend.v2.id } })).json.quote.vendor_id, vend.v1.id, 'body vendor_id ignored');
  assert.equal((await quote('v1', { sku_code: POT, rate: 27, qty: 50 })).status, 200); // restore

  // --- isolation: v2 must not see competitor rates, quantities or names
  const v2b = await call('GET', '/api/vendor/board', { token: vend.v2.token });
  const potV2 = v2b.json.items.find((i) => i.sku_code === POT);
  assert.deepEqual([potV2.standing, potV2.my_provisional_qty, potV2.remaining_qty, potV2.covered], [undefined, undefined, null, null], 'FR-41 AC1: no standing or live cover before cut-off');
  assert.ok(!v2b.text.includes('Vendor V1') && !v2b.text.includes('Vendor V3') && !v2b.text.includes(vend.v1.id), 'no competitor identity leaks');
  assert.ok(!/"rate":2[78]\b/.test(v2b.text), 'no competitor rate leaks');
  assert.equal((await call('GET', '/api/staff/board', { token: vend.v2.token })).status, 403);

  // socket isolation
  const sock = ioClient(base, { auth: { token: vend.v2.token }, transports: ['websocket'] });
  const firstBoard = await new Promise((res, rej) => {
    sock.once('board', res);
    sock.once('connect_error', rej);
  });
  assert.ok(!JSON.stringify(firstBoard).includes('Vendor V1'), 'FR-20 live board over the socket, without competitor names');
  const bad = ioClient(base, { auth: { token: 'nope' }, transports: ['websocket'] });
  await new Promise((res) => bad.once('connect_error', res));
  bad.close();

  // pre-lock shortfall: v1 reduces potato to 30 → logged as critical release (V3's spare capacity absorbs it)
  assert.equal((await quote('v1', { sku_code: POT, rate: 27, qty: 30 })).status, 200);
  let audit = await call('GET', '/api/staff/audit?type=RELEASE_PRELOCK', { token: src });
  assert.equal(audit.json.entries[0].data.released, 20, 'latest pre-lock release is the 50→30 cut');
  assert.equal(audit.json.entries[0].severity, 'critical', 'FR-15 release raises a critical alert');
  assert.equal((await quote('v1', { sku_code: POT, rate: 27, qty: 50 })).status, 200);
  // onion: v1 is the only quote, then withdraws → gap re-offered to v2 (SOS alert on v2's socket)
  const ONI = 'PLK-VEG-ONI-02';
  assert.equal((await quote('v1', { sku_code: ONI, rate: 28, qty: 120 })).status, 200);
  const alertP = new Promise((res, rej) => {
    sock.once('alert', res);
    setTimeout(() => rej(new Error('no SOS alert received')), 3000);
  });
  assert.equal((await call('POST', '/api/vendor/quotes/withdraw', { token: vend.v1.token, body: { sku_code: ONI } })).status, 400, 'reason required');
  assert.equal((await call('POST', '/api/vendor/quotes/withdraw', { token: vend.v1.token, body: { sku_code: ONI, reason: 'Rate moved up at mandi' } })).status, 200);
  const sosToV2 = await alertP;
  assert.equal(sosToV2.title, 'Onion Nashik Red: quotes welcome', 'FR-15 SOS to other catalogue suppliers; FR-41 AC1: no live cover figure while bidding is open');
  sock.close();

  // --- 5:00 AM: scheduler locks even if it wakes late (server slept)
  now = Date.parse('2026-11-30T23:33:00Z'); // 05:03 IST
  await ctx.engine.tick();
  let board = (await call('GET', '/api/staff/board', { token: src })).json;
  assert.equal(board.indent.window.status, 'LOCKED');
  assert.equal(board.indent.window.lock_delay_seconds, 180);
  let pot = board.items.find((i) => i.sku_code === POT);
  assert.deepEqual(pot.awards.map((a) => [a.vendor_name, a.qty, a.rate]), [['Vendor V1', 50, 27], ['Vendor V3', 50, 28]]);
  assert.equal(pot.status, 'FULFILLED');
  assert.equal((await quote('v2', { sku_code: POT, rate: 20, qty: 10 })).status, 409, 'FR-10 quotes locked after cut-off');

  // --- post-lock release by V3 → gap → Round 2 auto-opens
  const v3b = (await call('GET', '/api/vendor/board', { token: vend.v3.token })).json;
  const myAward = v3b.items.find((i) => i.sku_code === POT).my_awards[0];
  assert.equal((await call('POST', '/api/vendor/release', { token: vend.v1.token, body: { award_id: myAward.id, qty: 5, reason: 'x' } })).status, 404, 'cannot release another supplier’s order');
  assert.equal((await call('POST', '/api/vendor/release', { token: vend.v3.token, body: { award_id: myAward.id, qty: 20, reason: 'Mandi arrival short' } })).status, 200);
  board = (await call('GET', '/api/staff/board', { token: src })).json;
  pot = board.items.find((i) => i.sku_code === POT);
  assert.equal(pot.remaining_qty, 20, 'FR-16 Sourcing sees the shortfall');
  assert.equal(pot.round2.status, 'ACTIVE');

  // --- Round 2: strictly by arrival
  now += 2000;
  const a2 = await call('POST', '/api/vendor/round2/apply', { token: vend.v2.token, body: { sku_code: POT, qty: 20, rate: 29 } });
  assert.equal(a2.status, 200, JSON.stringify(a2.json));
  assert.equal(a2.json.position, 1);
  now += 5;
  const a1 = await call('POST', '/api/vendor/round2/apply', { token: vend.v1.token, body: { sku_code: POT, qty: 10, rate: 27 } });
  assert.equal(a1.json.position, 2);
  assert.equal((await call('POST', '/api/staff/round2/review', { token: src, body: { sku_code: POT, application_id: a1.json.application.id, action: 'ACCEPT' } })).status, 409, 'must review in arrival order');
  assert.equal((await call('POST', '/api/staff/round2/review', { token: vend.v2.token, body: { sku_code: POT, application_id: a2.json.application.id, action: 'ACCEPT' } })).status, 403);
  now += 60_000;
  const acc = await call('POST', '/api/staff/round2/review', { token: src, body: { sku_code: POT, application_id: a2.json.application.id, action: 'ACCEPT' } });
  assert.equal(acc.status, 200, JSON.stringify(acc.json));
  assert.equal(acc.json.remaining, 0);
  board = (await call('GET', '/api/staff/board', { token: src })).json;
  pot = board.items.find((i) => i.sku_code === POT);
  assert.equal(pot.round2.status, 'CLOSED');
  assert.equal(pot.round2.applications.find((a) => a.id === a1.json.application.id).status, 'NOT_NEEDED');
  assert.equal(board.kpis.shortfall_recovery_pct, 100);
  assert.equal(board.kpis.avg_minutes_to_resource, 1.03);

  // --- PO export
  const po = await call('GET', `/api/staff/indents/${board.indent.id}/po.csv`, { token: src });
  assert.equal(po.status, 200);
  assert.match(po.text, /Vendor V1,\+919800000000,PLK-VEG-POT-01,.*,kg,50,27,1350/);
  assert.match(po.text, /Vendor V3,.*,kg,30,28,840/);
  assert.match(po.text, /Vendor V2,.*,kg,20,29,580,25,YES,Round 2/);
  assert.equal((await call('GET', `/api/staff/indents/${board.indent.id}/po.csv`, { token: vend.v1.token })).status, 403);
  const summary = (await call('GET', `/api/staff/indents/${board.indent.id}/summary.csv`, { token: src })).text;
  assert.match(summary, /PLK-VEG-POT-01,Potato Agra Fresh,Vegetables,kg,100,100,0,25,27\.7,.*Vendor V1 50kg @ 27 \| Vendor V3 30kg @ 28 \| Vendor V2 20kg @ 29,FULFILLED/, 'FR-23 SKU summary: required, fulfilled, target, avg procured rate, suppliers, status');
  assert.match(summary, /PLK-VEG-ONI-02,.*,120,0,120,.*,GAP/, 'FR-23 an unfilled line shows its gap');

  // --- vendor history is real data
  const hist = (await call('GET', '/api/vendor/history', { token: vend.v3.token })).json.orders;
  assert.deepEqual(hist.map((h) => [h.sku_code, h.awarded_qty, h.released_qty, h.committed_qty]), [[POT, 50, 20, 30]], 'FR-19 order history is real data');

  // --- audit is complete and survives restart
  const allAudit = (await call('GET', '/api/staff/audit?limit=500', { token: admin })).json.entries; // Admin sees every entry (FR-42 AC1)
  assert.ok(allAudit.length > 20);
  await ctx.close();
  ctx = await createApp(cfg, { clock, log: quietLog });
  await new Promise((r) => ctx.server.listen(0, r));
  base = `http://127.0.0.1:${ctx.server.address().port}`;
  board = (await call('GET', '/api/staff/board', { token: src })).json;
  assert.equal(board.indent.window.status, 'LOCKED', 'state survives restart; token still valid');
  assert.equal(board.items.find((i) => i.sku_code === POT).allocated_qty, 100);
  assert.equal((await call('GET', '/api/staff/audit?limit=500', { token: admin })).json.entries.length, allAudit.length);

  // --- FR-12: Sourcing and Admin re-open bidding (owner, 2026-12-23); Sourcing runs the cut-off by hand
  assert.equal((await call('POST', '/api/staff/window/reopen', { token: src, body: { indent_id: board.indent.id } })).status, 200, 'FR-12 Sourcing re-opens bidding');
  assert.equal((await call('POST', '/api/staff/window/lock', { token: src, body: { indent_id: board.indent.id } })).status, 200, 'FR-12 awarded again');
  assert.equal((await call('POST', '/api/staff/window/reopen', { token: admin, body: { indent_id: board.indent.id } })).status, 200, 'FR-12 Admin re-opens bidding');
  assert.equal((await call('GET', '/api/staff/board', { token: src })).json.indent.window.status, 'OPEN', 'FR-12 window open again');
  assert.equal((await call('POST', '/api/staff/window/lock', { token: src, body: { indent_id: board.indent.id } })).status, 200, 'FR-12 Sourcing runs the allocation by hand');
  assert.equal((await call('GET', '/api/staff/board', { token: src })).json.indent.window.status, 'LOCKED', 'FR-12 window locked after the manual run');
}
