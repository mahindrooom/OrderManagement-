// T-031 / D-017: group commit. Many quotes at once on MongoDB: every caller is answered only after its write,
// and what is saved equals what is in memory (no older copy of the indent lands last).
import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store/index.js';
import { validateIndentRows } from '../server/domain/indentParse.js';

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
