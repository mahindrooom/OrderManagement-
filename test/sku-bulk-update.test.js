// FR-51 (T-030, plan item B4): bulk SKU master update by CSV (category, benchmark rate), through the upload route.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';
import { validateIndentRows } from '../server/domain/indentParse.js';

const quietLog = { info() {}, warn() {}, error: console.error, log() {} };
const ADMIN_EMAIL = 'om.mahindroo@pluckk.co.in';
const ADMIN = { id: 'a', email: ADMIN_EMAIL, role: 'ADMIN', name: 'Om' };
const SOURCING = 'pune.buyer@pluckk.in';

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, smtp: { url: '' }, demoLogins: [ADMIN_EMAIL, SOURCING], sourcingEmails: [SOURCING], port: 0 };
  const ctx = await createApp(cfg, { clock: () => Date.parse('2026-11-30T19:00:00Z'), log: quietLog }); // 00:30 IST
  await new Promise((r) => ctx.server.listen(0, r));
  t.after(() => ctx.close().catch(() => {}));
  const { engine } = ctx;
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const login = async (email) => (await (await fetch(`${base}/api/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).json()).token;
  const upload = async (csv, email = ADMIN_EMAIL) => {
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'update.csv');
    const res = await fetch(`${base}/api/admin/sku-master/bulk-update`, { method: 'POST', headers: { authorization: `Bearer ${await login(email)}` }, body: form });
    return { status: res.status, json: await res.json() };
  };
  await engine.importSkus(ADMIN, [
    { sku_code: 'R-A', item_name: 'Spinach', unit: 'kg' },
    { sku_code: 'R-B', item_name: 'Tomato', unit: 'kg' },
  ]);
  return { engine, upload };
}

test('FR-51 AC1: each row changes only the columns it has; a blank cell leaves the value; one audit entry', async (t) => {
  const { engine, upload } = await boot(t);
  const before = engine.store.get('skus', 'R-B');
  const r = await upload('sku_code,category,benchmark_rate\nr-a,Leafy,40\nR-B,,25.5\n');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { rows: 2, updated: 2, unchanged: 0 });
  const a = engine.store.get('skus', 'R-A');
  const b = engine.store.get('skus', 'R-B');
  assert.equal(a.category, 'Leafy');
  assert.equal(a.benchmark_rate, 40);
  assert.equal(b.category, before.category, 'blank category cell: unchanged');
  assert.equal(b.benchmark_rate, 25.5);
  assert.deepEqual([a.item_name, a.unit, a.active], ['Spinach', 'kg', true], 'name, unit and on/off untouched');
  // A file with only one of the two columns changes only that one; the same file again changes nothing.
  assert.deepEqual((await upload('SKU_CODE,Benchmark_Rate\nR-A,41\n')).json, { rows: 1, updated: 1, unchanged: 0 });
  assert.equal(engine.store.get('skus', 'R-A').category, 'Leafy');
  assert.deepEqual((await upload('sku_code,benchmark_rate\nR-A,41\n')).json, { rows: 1, updated: 0, unchanged: 1 });
  const audits = engine.store.recentAudit.filter((x) => x.type === 'SKU_BULK_UPDATED');
  assert.equal(audits.length, 3);
  assert.deepEqual(audits[0].data.codes, ['R-A', 'R-B']);
});

test('FR-51 AC2: any bad row, or no category/rate column, changes nothing and names each bad line', async (t) => {
  const { engine, upload } = await boot(t);
  const snapshot = JSON.stringify(engine.store.all('skus'));
  const r = await upload(`sku_code,category,benchmark_rate\nR-A,Leafy,40\nR-NOPE,Leafy,1\nR-A,Leafy,2\nR-B,Veg,-3\nR-B,${'x'.repeat(61)},abc\n`);
  assert.equal(r.status, 400);
  for (const m of ['Line 3: unknown SKU code R-NOPE', 'Line 4: R-A appears twice', 'Line 5: benchmark_rate "-3"', 'Line 6: R-B appears twice', 'Line 6: category is over 60 characters', 'Line 6: benchmark_rate "abc"'])
    assert.ok(r.json.error.includes(m), `${m} in: ${r.json.error}`);
  assert.match(r.json.error, /^Nothing updated\. Fix these rows: /);
  const none = await upload('sku_code,item_name\nR-A,Kale\n');
  assert.equal(none.status, 400);
  assert.match(none.json.error, /needs a category or benchmark_rate column/);
  assert.equal(JSON.stringify(engine.store.all('skus')), snapshot, 'nothing changed');
  assert.equal((await upload('sku_code,category\nR-A,Leafy\n', SOURCING)).status, 403, 'Admin only (FR-04)');
});

test('FR-51 AC3: tonight\'s line shows the new category but keeps its cut-off; the next upload uses the new category and rate', async (t) => {
  const { engine, upload } = await boot(t);
  const CITY = (rules) => ({ name: 'Pune', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: 'h', rules });
  await engine.updateSettings(ADMIN, { cities: [CITY([{ match_type: 'category', match: 'Leafy', close_time_ist: '04:00' }])] });
  const rows = () => validateIndentRows([{ sku_code: 'R-A', item_name: 'Spinach', unit: 'kg', required_qty: 10 }], engine.skuMap()).rows;
  const tonight = await engine.createIndent(ADMIN, { rows: rows(), city: 'Pune' });
  const closesBefore = tonight.items[0].closes_at;
  assert.equal((await upload('sku_code,category,benchmark_rate\nR-A,Leafy,40\n')).status, 200);
  const line = engine.store.get('indents', tonight.id).items[0];
  assert.equal(line.category, 'Leafy', 'tonight shows the new category');
  assert.equal(line.closes_at, closesBefore, 'cut-off not moved mid-night');
  const next = await engine.createIndent(ADMIN, { rows: rows(), city: 'Pune', replace: true });
  assert.notEqual(next.items[0].closes_at, closesBefore, 'next upload: Leafy rule (04:00) applies');
  assert.match(next.items[0].closes_at, /T22:30:00/, '04:00 IST = 22:30 UTC');
  assert.equal(next.items[0].target_rate, 40, 'benchmark rate is the default target rate');
});

test('FR-51 AC1/AC2 (QA T-030): "SKU Code" / "Benchmark Rate" headers work, blank rows are skipped, and only plain numbers are rates', async (t) => {
  const { engine, upload } = await boot(t);
  const r = await upload('SKU Code,Category,Benchmark Rate\nR-A,Leafy,40\n,,\n,,\n');
  assert.deepEqual(r.json, { rows: 1, updated: 1, unchanged: 0 });
  assert.equal(engine.store.get('skus', 'R-A').benchmark_rate, 40, 'the rate column is not silently ignored');
  const bad = await upload('sku_code,benchmark_rate\nR-A,0x10\n,\nR-B,1e2\n');
  assert.equal(bad.status, 400);
  assert.ok(bad.json.error.includes('Line 2: benchmark_rate "0x10"') && bad.json.error.includes('Line 4: benchmark_rate "1e2"'), bad.json.error);
});

test('FR-51 AC3 (QA T-030): a merged line keeps the category an upload would give it (its first SKU code)', async (t) => {
  const { engine, upload } = await boot(t);
  await engine.importSkus(ADMIN, [{ sku_code: 'R-A2', item_name: 'Spinach', unit: 'kg' }]);
  await upload('sku_code,category\nR-A,Veg\nR-A2,Fruit\n');
  const file = ['R-A', 'R-A2'].map((sku_code) => ({ sku_code, item_name: 'Spinach', unit: 'kg', required_qty: 10 }));
  await engine.updateSettings(ADMIN, { cities: [{ name: 'Pune', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: 'h', rules: [] }] });
  const indent = await engine.createIndent(ADMIN, { rows: validateIndentRows(file, engine.skuMap()).rows, city: 'Pune' });
  const line = () => engine.store.get('indents', indent.id).items[0];
  assert.equal(line().components.length, 2);
  assert.equal(line().category, 'Veg');
  await upload('sku_code,benchmark_rate\nR-A2,30\n');
  assert.equal(line().category, 'Veg', 'a rate-only change on the second code leaves the category');
  await upload('sku_code,category\nR-A,Leafy\n');
  assert.equal(line().category, 'Leafy');
});
