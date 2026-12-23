// T-031 / D-017: group commit. Many quotes at once on MongoDB: every caller is answered only after its write,
// and what is saved equals what is in memory (no older copy of the indent lands last).
import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store/index.js';
import { validateIndentRows } from '../server/domain/indentParse.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as ioClient } from 'socket.io-client';

const ADMIN = { id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN', name: 'Om' };
const quietLog = { info() {}, warn() {}, error: console.error, log() {} };

test('NFR Persistence (D-017): 800 concurrent quotes on MongoDB are each saved before their reply, and the saved indent equals memory', async (t) => {
  if (process.env.SKIP_MONGO_TEST) return t.skip('SKIP_MONGO_TEST set');
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  t.after(() => mongod.stop());
  const cfg = { ...config, mongoUri: mongod.getUri(), mongoDb: 'gc', demoMode: false, smtp: { url: '' }, port: 0 };
  const ctx = await createApp(cfg, { clock: () => Date.parse('2027-01-05T19:00:00Z'), log: quietLog }); // 00:30 IST
  let closed = false;
  t.after(() => closed || ctx.close()); // a failed assertion must not leave the server open
  const { engine } = ctx;
  await engine.updateSettings(ADMIN, { cities: [{ name: 'Pune', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: 'h', rules: [] }] });
  const skus = Array.from({ length: 40 }, (_, i) => ({ sku_code: `GC-${i}`, item_name: `Item ${i}`, unit: 'kg' }));
  await engine.importSkus(ADMIN, skus);
  const vendors = [];
  for (let v = 0; v < 20; v++) {
    const vendor = await engine.onboardVendor(ADMIN, { name: `S${v}`, email: `s${v}@gc.test`, cities: ['Pune'] });
    await engine.setCatalog(ADMIN, vendor.id, skus.map((s) => s.sku_code));
    vendors.push(vendor);
  }
  const indent = await engine.createIndent(ADMIN, { rows: validateIndentRows(skus.map((s) => ({ ...s, required_qty: 100 })), engine.skuMap()).rows, city: 'Pune' });

  // Every replaceOne of the indent: when it finished, and which quotes it carried.
  const saved = [];
  const proto = Object.getPrototypeOf(engine.store.db.collection('indents')); // a new Collection per call: patch the shared method
  const real = proto.replaceOne;
  t.after(() => (proto.replaceOne = real));
  proto.replaceOne = async function (filter, doc, opts) {
    if (this.collectionName !== 'indents') return real.call(this, filter, doc, opts);
    const quotes = new Set(doc.items.flatMap((i) => i.quotes.map((q) => `${q.vendor_id}|${i.sku_code}|${q.rate}`)));
    const r = await real.call(this, filter, doc, opts);
    saved.push(quotes);
    return r;
  };

  const early = [];
  await Promise.all(
    vendors.flatMap((v, vi) =>
      skus.map(async (s, si) => {
        const rate = 20 + vi + si / 100;
        await engine.submitQuote({ role: 'VENDOR', vendor_id: v.id, email: v.email }, { indent_id: indent.id, sku_code: s.sku_code, rate, qty: 10 });
        const key = `${v.id}|${s.sku_code}|${rate}`;
        if (!saved.some((q) => q.has(key))) early.push(key); // answered before any write carrying it had finished
      }),
    ),
  );
  assert.deepEqual(early, [], 'every quote was saved before its caller was answered');
  assert.ok(saved.length < 800, `writes were shared: ${saved.length} indent writes for 800 quotes`);

  const inMemory = JSON.parse(JSON.stringify(engine.store.get('indents', indent.id)));
  proto.replaceOne = real;
  await ctx.close();
  closed = true;
  const fresh = await createStore(cfg);
  t.after(() => fresh.close());
  assert.deepEqual(fresh.get('indents', indent.id), inMemory, 'the saved indent equals memory');
  assert.equal(fresh.get('indents', indent.id).items.reduce((n, i) => n + i.quotes.length, 0), 800);
});

async function mongoApp(t) {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  t.after(() => mongod.stop());
  const cfg = { ...config, mongoUri: mongod.getUri(), mongoDb: 'gc', demoMode: false, smtp: { url: '' }, port: 0 };
  const ctx = await createApp(cfg, { clock: () => Date.parse('2027-01-05T19:00:00Z'), log: quietLog });
  t.after(() => ctx.close().catch(() => {}));
  return { ...ctx, cfg };
}

test('NFR Persistence (D-017, QA T-031 P1): when a save fails, no alert, push, screen update or audit entry goes out', async (t) => {
  if (process.env.SKIP_MONGO_TEST) return t.skip('SKIP_MONGO_TEST set');
  const { engine } = await mongoApp(t);
  const sent = [];
  engine.notifier._staff = (msg) => sent.push(`staff ${msg.title}`);
  engine.notifier._vendors = (ids, msg) => sent.push(`vendors ${msg.title}`);
  engine.onChange(() => sent.push('screens'));
  const proto = Object.getPrototypeOf(engine.store.db.collection('meta'));
  const real = proto.replaceOne;
  t.after(() => (proto.replaceOne = real));
  proto.replaceOne = async function (...a) {
    if (this.collectionName === 'meta') throw new Error('disk full');
    return real.apply(this, a);
  };
  const auditBefore = await engine.store.auditCol.countDocuments();
  await assert.rejects(
    engine.mutate(async () => {
      await engine.store.put('meta', { id: 'probe', v: 1 });
      await engine.audit(ADMIN, 'PROBE', { title: 'probe' });
      engine.notifier.staff({ title: 'Order confirmed' }, 'Pune');
      engine.notifier.vendors(['v1'], { title: 'Order confirmed' });
    }),
    /disk full/,
  );
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(sent, [], 'nothing announced for a change that was not saved');
  assert.equal(await engine.store.auditCol.countDocuments(), auditBefore, 'no audit entry for an unsaved change');
  proto.replaceOne = real;
  await engine.mutate(async () => {
    await engine.store.put('meta', { id: 'probe', v: 2 });
    engine.notifier.staff({ title: 'Order confirmed' }, 'Pune');
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(sent, ['staff Order confirmed', 'screens'], 'announced once saved');
});

test('NFR Persistence (D-017, QA T-031 P2/P3): single, bulk and remove writes of one record land in order on MongoDB', async (t) => {
  if (process.env.SKIP_MONGO_TEST) return t.skip('SKIP_MONGO_TEST set');
  const { store } = await mongoApp(t);
  // A single save that is slow on the wire: its copy is taken when sent, and it lands 300 ms later.
  const proto = Object.getPrototypeOf(store.db.collection('skus'));
  const real = proto.replaceOne;
  t.after(() => (proto.replaceOne = real));
  proto.replaceOne = async function (filter, doc, opts) {
    if (this.collectionName !== 'skus') return real.call(this, filter, doc, opts);
    const copy = structuredClone(doc);
    await new Promise((r) => setTimeout(r, 300));
    return real.call(this, filter, copy, opts);
  };
  const writes = [];
  await store.collect(writes, async () => {
    await store.put('skus', { id: 'S1', sku_code: 'S1', v: 'OLD' });
    await store.putMany('skus', [{ id: 'S1', sku_code: 'S1', v: 'NEW' }]);
    await store.put('skus', { id: 'S2', sku_code: 'S2', v: 1 });
    await store.remove('skus', 'S2');
    await store.put('skus', { id: 'S2', sku_code: 'S2', v: 2 });
  });
  await Promise.all(writes);
  const db = store.db.collection('skus');
  assert.equal((await db.findOne({ _id: 'S1' }))?.v, 'NEW', 'a bulk save is not overtaken by an earlier single save');
  assert.equal((await db.findOne({ _id: 'S2' }))?.v, 2, 'save, remove, save keeps the record');
});

test('NFR Latency (D-017): a quote redraws only its city\'s staff screens and the quoting supplier\'s; other changes redraw every screen', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const emails = { pune: 'pune.buyer@pluckk.in', mumbai: 'mumbai.buyer@pluckk.in', a: 'a@x.test', b: 'b@x.test' };
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, smtp: { url: '' }, sourcingEmails: [emails.pune, emails.mumbai], demoLogins: Object.values(emails), port: 0 };
  const ctx = await createApp(cfg, { clock: () => Date.parse('2026-11-30T19:00:00Z'), log: quietLog });
  await new Promise((r) => ctx.server.listen(0, r));
  t.after(() => ctx.close().catch(() => {}));
  const { engine } = ctx;
  const CITY = (name) => ({ name, close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: 'h', rules: [] });
  await engine.updateSettings(ADMIN, { cities: [CITY('Mumbai'), CITY('Pune')] });
  const rows = validateIndentRows([{ sku_code: 'PLK-VEG-POT-01', item_name: 'Potato', unit: 'kg', required_qty: 100 }], engine.skuMap()).rows;
  for (const [k, city] of [['a', 'Pune'], ['b', 'Pune']]) {
    const v = await engine.onboardVendor(ADMIN, { name: k, email: emails[k], cities: [city] });
    await engine.setCatalog(ADMIN, v.id, ['PLK-VEG-POT-01']);
  }
  const pune = await engine.createIndent(ADMIN, { rows, city: 'Pune' });
  await engine.createIndent(ADMIN, { rows, city: 'Mumbai' });
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const login = async (email) => (await (await fetch(`${base}/api/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).json()).token;
  const tokens = {};
  for (const [k, e] of Object.entries(emails)) tokens[k] = await login(e);
  for (const k of ['pune', 'mumbai'])
    await fetch(`${base}/api/me/cities`, { method: 'PUT', headers: { authorization: `Bearer ${tokens[k]}`, 'content-type': 'application/json' }, body: JSON.stringify({ cities: [k === 'pune' ? 'Pune' : 'Mumbai'] }) });
  const boards = {};
  for (const k of Object.keys(emails)) {
    const s = ioClient(base, { auth: { token: tokens[k], city: k === 'mumbai' ? 'Mumbai' : 'Pune' }, transports: ['websocket'] });
    t.after(() => s.close());
    boards[k] = 0;
    await new Promise((r) => s.once('board', r));
    s.on('board', () => boards[k]++);
  }
  await new Promise((r) => setTimeout(r, 400)); // let the sign-in and city-pick redraws pass
  for (const k of Object.keys(boards)) boards[k] = 0;
  const res = await fetch(`${base}/api/vendor/quotes`, { method: 'POST', headers: { authorization: `Bearer ${tokens.a}`, 'content-type': 'application/json' }, body: JSON.stringify({ indent_id: pune.id, sku_code: 'PLK-VEG-POT-01', rate: 20, qty: 40 }) });
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(boards, { pune: 1, mumbai: 0, a: 1, b: 0 }, 'quote: Pune staff + the quoting supplier only');
  await engine.updateSettings(ADMIN, { cities: [CITY('Mumbai'), CITY('Pune')] });
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(boards, { pune: 2, mumbai: 1, a: 2, b: 1 }, 'any other change: every screen');
});
