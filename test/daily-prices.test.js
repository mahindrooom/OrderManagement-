// FR-52 (T-039, D-024): a city's daily price list sets the target rate of its next indent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';

const quietLog = { info() {}, warn() {}, error: console.error, log() {} };
const ADMIN_EMAIL = 'om.mahindroo@pluckk.co.in';
const ADMIN = { id: 'a', email: ADMIN_EMAIL, role: 'ADMIN', name: 'Om' };
const MUMBAI = 'mumbai.buyer@pluckk.in';

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, smtp: { url: '' }, demoLogins: [ADMIN_EMAIL, MUMBAI], sourcingEmails: [MUMBAI], port: 0 };
  let now = Date.parse('2026-11-30T08:30:00Z'); // 14:00 IST
  const ctx = await createApp(cfg, { clock: () => now, log: quietLog });
  await new Promise((r) => ctx.server.listen(0, r));
  t.after(() => ctx.close().catch(() => {}));
  const { engine } = ctx;
  const base = `http://127.0.0.1:${ctx.server.address().port}/api`;
  const login = async (email) => (await (await fetch(`${base}/auth/demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).json()).token;
  const tokens = { admin: await login(ADMIN_EMAIL), mumbai: await login(MUMBAI) };
  const buyer = engine.store.find('users', (u) => u.email === MUMBAI);
  await engine.setStaffCity(ADMIN, buyer.id, ['Mumbai']);
  const call = async (who, method, url, body) => {
    const form = body instanceof FormData;
    const res = await fetch(base + url, { method, headers: { authorization: `Bearer ${tokens[who]}`, ...(form || !body ? {} : { 'content-type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  const file = (csv, city, name = 'list.csv') => {
    const f = new FormData();
    f.append('file', new Blob([csv], { type: 'text/csv' }), name);
    f.append('city', city);
    return f;
  };
  const save = async (who, city, csv) => {
    const p = await call(who, 'POST', '/staff/prices/preview', file(csv, city));
    return p.status === 200 ? call(who, 'POST', '/staff/prices', { city, rows: p.json.rows }) : p;
  };
  const indent = async (city, csv) => (await call('admin', 'POST', '/staff/indents/preview', file(csv, city))).json;
  await engine.importSkus(ADMIN, [
    { sku_code: 'R-A', item_name: 'Spinach', unit: 'kg' },
    { sku_code: 'R-A2', item_name: 'Spinach', unit: 'kg' },
    { sku_code: 'R-B', item_name: 'Tomato', unit: 'kg' },
    { sku_code: 'R-C', item_name: 'Corn', unit: 'ea' },
    { sku_code: 'R-OFF', item_name: 'Juice', unit: 'ea' },
  ]);
  await engine.bulkUpdateSkus(ADMIN, [{ sku_code: 'R-B', benchmark_rate: '99' }, { sku_code: 'R-C', benchmark_rate: '9' }]);
  await engine.store.put('skus', { ...engine.store.get('skus', 'R-OFF'), active: false });
  return { engine, call, file, save, indent, setNow: (iso) => (now = Date.parse(iso)) };
}
const targets = (r) => Object.fromEntries(r.rows.map((x) => [x.sku_code, x.target_rate]));

test('FR-52 AC1/AC2: the list sets the target by code, then by name + unit; the indent file wins; another city is untouched; a live indent keeps its targets', async (t) => {
  const { engine, call, save, indent, setNow } = await boot(t);
  assert.equal((await save('mumbai', 'Mumbai', 'sku_code,price\nr-a,"₹1,040.50"\nR-B,25\n')).status, 200);
  setNow('2026-11-30T19:00:00Z'); // 00:30 IST the same night
  const csv = 'sku_code,required_qty,target_rate\nR-A2,10,\nR-B,20,\nR-C,5,12\n';
  const mum = await indent('Mumbai', csv);
  assert.deepEqual(targets(mum), { 'R-A2': 1040.5, 'R-B': 25, 'R-C': 12 }, 'name + unit, code before the benchmark rate, indent file first');
  assert.equal(mum.from_prices, 2);
  assert.ok(!mum.warnings.some((w) => /price list/i.test(w)), 'today and complete: no price warning');
  assert.deepEqual(targets(await indent('Pune', csv)), { 'R-A2': null, 'R-B': 99, 'R-C': 12 }, 'AC2 Pune never uses the Mumbai list');

  const pub = await call('admin', 'POST', '/staff/indents', { rows: mum.rows, city: 'Mumbai' });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  await save('admin', 'Mumbai', 'sku_code,price\nR-B,31\n');
  assert.equal(engine.activeIndent('Mumbai').items.find((i) => i.sku_code === 'R-B').target_rate, 25, 'a live indent keeps its target');
  const list = (await call('mumbai', 'GET', '/staff/prices?city=Mumbai')).json;
  assert.deepEqual(list.rows.map((r) => [r.sku_code, r.item_name, r.unit, r.price]), [['R-B', 'Tomato', 'kg', 31]], 'each upload replaces the whole list');
  assert.equal(list.uploaded_by, ADMIN_EMAIL);
  assert.equal(engine.store.recentAudit.filter((x) => x.type === 'PRICES_UPDATED').length, 2);
});

test('FR-52 AC2: Sourcing reads, previews and saves only their own city', async (t) => {
  const { engine, call, file } = await boot(t);
  const csv = 'sku_code,price\nR-B,25\n';
  assert.equal((await call('mumbai', 'GET', '/staff/prices?city=Pune')).status, 403);
  assert.equal((await call('mumbai', 'POST', '/staff/prices/preview', file(csv, 'Pune'))).status, 403);
  assert.equal((await call('mumbai', 'POST', '/staff/prices', { city: 'Pune', rows: [{ sku_code: 'R-B', price: 25 }] })).status, 403);
  assert.equal(engine.cityPrices('Pune'), null);
  const p = await call('admin', 'POST', '/staff/prices/preview', file(csv, 'Mumbai', 'prices_pune_30nov.csv'));
  assert.ok(p.json.warnings.some((w) => /file name says Pune/.test(w)), 'a file named after another city is pointed out');
});

test('FR-52 AC3: the indent preview warns about a missing list, an old list and products it does not cover', async (t) => {
  const { save, indent, setNow } = await boot(t);
  const csv = 'sku_code,required_qty\nR-A,10\nR-B,20\n';
  assert.ok((await indent('Mumbai', csv)).warnings.some((w) => /No daily price list for Mumbai/.test(w)));
  assert.ok(!(await indent('Mumbai', 'sku_code,required_qty,target_rate\nR-A,10,5\n')).warnings.some((w) => /price list/.test(w)), 'every target is in the file: nothing to warn about');
  await save('mumbai', 'Mumbai', 'sku_code,price\nR-A,40\n');
  setNow('2026-11-30T19:00:00Z');
  const fresh = await indent('Mumbai', csv);
  assert.ok(fresh.warnings.some((w) => /1 product\(s\) are not in the Mumbai price list: Tomato/.test(w)));
  assert.ok(!fresh.warnings.some((w) => /not from today/.test(w)));
  setNow('2026-12-01T08:00:00Z'); // 23.5 hours after the upload
  assert.ok(!(await indent('Mumbai', csv)).warnings.some((w) => /not from today/.test(w)));
  setNow('2026-12-01T19:00:00Z'); // the next night, no new list
  const old = await indent('Mumbai', csv);
  assert.ok(old.warnings.some((w) => /Mumbai price list is not from today \(uploaded 30 Nov/.test(w)), old.warnings.join(' | '));
  assert.equal(targets(old)['R-A'], 40, 'still used');
});

test('FR-52 AC4: bad prices are named and nothing is saved; rows without a price, unknown and switched-off SKUs are left out; another unit is not used', async (t) => {
  const { engine, call, file, save, indent } = await boot(t);
  const bad = await call('mumbai', 'POST', '/staff/prices/preview', file('sku_code,price\nR-A,abc\nR-B,-5\nR-C,10\nR-C,11\n', 'Mumbai'));
  assert.deepEqual(bad.json.errors.map((e) => e.slice(0, 6)), ['Line 2', 'Line 3', 'Line 5']);
  const refused = await call('mumbai', 'POST', '/staff/prices', { city: 'Mumbai', rows: [{ sku_code: 'R-A', price: 'abc' }, { sku_code: 'R-B', price: 5 }] });
  assert.equal(refused.status, 400);
  assert.equal(engine.cityPrices('Mumbai'), null, 'nothing saved');
  assert.equal((await call('mumbai', 'POST', '/staff/prices/preview', file('sku_code,name\nR-A,Spinach\n', 'Mumbai'))).status, 400, 'no price column');

  const ok = await call('mumbai', 'POST', '/staff/prices/preview', file('sku_code,price,unit\nR-A,40,kg\nR-B,,kg\nR-C,300,kg\nR-NEW,5,kg\nR-OFF,20,ea\n', 'Mumbai'));
  assert.deepEqual(ok.json.rows.map((r) => r.sku_code), ['R-A', 'R-C']);
  assert.ok(['1 row(s) without a price', '1 code(s) not in the SKU master', '1 switched-off'].every((s) => ok.json.warnings.some((w) => w.includes(s))), ok.json.warnings.join(' | '));
  assert.ok(ok.json.warnings.some((w) => /unit differs/.test(w) && /Corn/.test(w)));
  await save('mumbai', 'Mumbai', 'sku_code,price,unit\nR-A,40,kg\nR-C,300,kg\n');
  assert.deepEqual(targets(await indent('Mumbai', 'sku_code,required_qty\nR-A,1\nR-C,1\n')), { 'R-A': 40, 'R-C': 9 }, 'a per-kg price is not used for corn sold by the piece');
});

test('FR-52 AC1: publishing sends exactly the targets the preview showed; rows sent without a preview get the list', async (t) => {
  const { engine, call, save, indent } = await boot(t);
  const seen = await indent('Mumbai', 'sku_code,required_qty\nR-A,10\nR-B,20\n');
  assert.deepEqual(targets(seen), { 'R-A': null, 'R-B': 99 });
  await save('mumbai', 'Mumbai', 'sku_code,price\nR-A,40\nR-B,25\n'); // someone saves a list while the preview is open
  const live = () => Object.fromEntries(engine.activeIndent('Mumbai').items.map((i) => [i.sku_code, i.target_rate]));
  await call('admin', 'POST', '/staff/indents', { rows: seen.rows, city: 'Mumbai' });
  assert.deepEqual(live(), { 'R-A': null, 'R-B': 99 }, 'as previewed');
  await call('admin', 'POST', '/staff/indents', { rows: [{ sku_code: 'R-A', required_qty: 10 }, { sku_code: 'R-B', required_qty: 20 }], city: 'Mumbai', replace: true });
  assert.deepEqual(live(), { 'R-A': 40, 'R-B': 25 }, 'no preview: the list applies');
});

test('FR-52 AC4: only clearly written prices are accepted', async (t) => {
  const { call, file } = await boot(t);
  const read = async (cell) => {
    const { rows, errors } = (await call('mumbai', 'POST', '/staff/prices/preview', file(`sku_code,price\nR-A,"${cell}"\n`, 'Mumbai'))).json;
    return errors.length ? 'error' : rows[0]?.price ?? 'none';
  };
  const cells = { 40: 40, '40.5': 40.5, '₹ 1,040.50': 1040.5, 'Rs. 40': 40, '1,00,000': 100000, 0: 'none', '0.004': 'none', '40 45': 'error', '40,50': 'error', '1.040,50': 'error', '0x1F': 'error', '1e3': 'error', '40/kg': 'error', '-5': 'error' };
  for (const [cell, want] of Object.entries(cells)) assert.equal(await read(cell), want, cell);
});
