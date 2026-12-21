// Inventory-export upload format + per-city / per-product cut-off rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/config.js';
import { createApp } from '../server/app.js';
import { readIndentFile, validateIndentRows } from '../server/domain/indentParse.js';
import { resolveTiming, cleanCities } from '../server/domain/timing.js';

const quietLog = { info() {}, warn() {}, error: console.error, log() {} };
const CSV = `"sku_code","sku_name","buy_uom","total_quantity_buy_uom","qty_inv_uom"
"R-10031","Barcode Lable 50*50","piece",0,0
"R-111011183AA","Coriander","kg",19.61,19.61
"R-111011298AA","Spinach [Palak]","kg",43.18,43.18
"R-111111158AG","Cabbage","ea",35,35
"R-1102511259AA","Onion [Organic]","kg",14.38,14.38
"R-10040","Clean Wrap Roll","piece",,
"R-BAD","Broken row","kg",abc,abc
`;

test('inventory export: maps sku_name/buy_uom/total_quantity_buy_uom, skips 0 and empty rows', () => {
  const raw = readIndentFile(Buffer.from(CSV), 'indent_inventory_import_2026-12-01_mumbai.csv');
  const out = validateIndentRows(raw, new Map());
  assert.equal(out.skipped_zero, 2);
  assert.equal(out.errors.length, 1, 'non-numeric quantity is an error, not silently skipped');
  // Preview rows are sent back on publish; their null target must stay null (not become ₹0).
  const again = validateIndentRows(out.rows, new Map());
  assert.ok(again.rows.every((r) => r.target_rate === null));
  assert.deepEqual(
    out.rows.map((r) => [r.sku_code, r.item_name, r.unit, r.required_qty, r.target_rate]),
    [
      ['R-111011183AA', 'Coriander', 'kg', 19.61, null],
      ['R-111011298AA', 'Spinach [Palak]', 'kg', 43.18, null],
      ['R-111111158AG', 'Cabbage', 'ea', 35, null],
      ['R-1102511259AA', 'Onion [Organic]', 'kg', 14.38, null],
    ],
  );
});

test('timing rules: SKU > longest prefix > category > city default > global', () => {
  const settings = {
    close_time_ist: '05:00',
    arrival_cutoff_ist: '08:30',
    cities: cleanCities([
      {
        name: 'Mumbai',
        close_time_ist: '05:00',
        arrival_cutoff_ist: '08:30',
        rules: [
          { match_type: 'category', match: 'Leafy', close_time_ist: '04:00' },
          { match_type: 'sku_prefix', match: 'r-1110', close_time_ist: '04:15', arrival_cutoff_ist: '07:30' },
          { match_type: 'sku_prefix', match: 'R-11101', close_time_ist: '04:20' },
          { match_type: 'sku', match: 'R-111011183AA', close_time_ist: '03:45' },
        ],
      },
      { name: 'Pune', close_time_ist: '05:30', arrival_cutoff_ist: '09:00', rules: [] },
    ]),
  };
  const t = (city, sku_code, category = 'Uncategorised') => resolveTiming(settings, city, { sku_code, category }).close_time_ist;
  assert.equal(t('Mumbai', 'R-111011183AA'), '03:45');
  assert.equal(t('Mumbai', 'R-111011298AA'), '04:20');
  assert.equal(t('Mumbai', 'R-111099'), '04:15');
  assert.equal(resolveTiming(settings, 'Mumbai', { sku_code: 'R-111099' }).arrival_cutoff_ist, '07:30');
  assert.equal(t('Mumbai', 'R-9', 'Leafy'), '04:00');
  assert.equal(t('Mumbai', 'R-9'), '05:00');
  assert.equal(t('Pune', 'R-111011183AA'), '05:30');
  assert.equal(t('Delhi', 'X'), '05:00');
  assert.throws(() => cleanCities([{ name: 'A', close_time_ist: '25:00', arrival_cutoff_ist: '08:00' }]), /HH:MM/);
});

test('lines lock at their own cut-off; vendors only see their city', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluckk-'));
  const cfg = { ...config, dataFile: path.join(dir, 'db.json'), mongoUri: '', demoMode: false, otpDevEcho: true, otpResendSeconds: 0, smtp: { url: '' } };
  let now = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST
  const ctx = await createApp(cfg, { clock: () => now, log: quietLog });
  t.after(() => ctx.close().catch(() => {}));
  const { engine } = ctx;
  const admin = { id: 'a', email: 'om.mahindroo@pluckk.co.in', role: 'ADMIN', name: 'Om' };

  await engine.updateSettings(admin, {
    cities: [
      { name: 'Mumbai', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: 'Turbhe', rules: [{ match_type: 'sku_prefix', match: 'R-1110', close_time_ist: '04:00', arrival_cutoff_ist: '07:00' }] },
      { name: 'Pune', close_time_ist: '05:30', arrival_cutoff_ist: '09:00', delivery_hub: 'Gultekdi', rules: [] },
    ],
  });
  const { rows } = validateIndentRows(readIndentFile(Buffer.from(CSV)).filter((r) => r.sku_code !== 'R-BAD'), engine.skuMap());
  const mumbaiV = await engine.onboardVendor(admin, { name: 'M', email: 'm@x.test', cities: ['mumbai'] });
  const puneV = await engine.onboardVendor(admin, { name: 'P', email: 'p@x.test', cities: ['Pune'] });
  const indent = await engine.createIndent(admin, { rows, city: 'Mumbai' });
  assert.equal(indent.new_skus.length, 4, 'unknown SKUs added to the master');
  assert.ok(engine.store.get('skus', 'R-111011183AA'));
  await engine.setCatalog(admin, mumbaiV.id, ['R-111011183AA', 'R-111111158AG']);
  await engine.setCatalog(admin, puneV.id, ['R-111011183AA', 'R-111111158AG']);

  const { vendorBoard } = await import('../server/services/views.js');
  assert.equal(vendorBoard(engine, { role: 'VENDOR', vendor_id: mumbaiV.id }).items.length, 2);
  assert.equal(vendorBoard(engine, { role: 'VENDOR', vendor_id: puneV.id }).items.length, 0, 'Pune-only supplier does not see the Mumbai indent');

  const coriander = engine.activeIndent().items.find((i) => i.sku_code === 'R-111011183AA');
  assert.equal(coriander.closes_at, '2026-11-30T22:30:00.000Z'); // 04:00 IST
  assert.equal(coriander.arrival_cutoff_ist, '07:00');
  const mumbai = { ...mumbaiV, vendor_id: mumbaiV.id, role: 'VENDOR' };
  await engine.submitQuote(mumbai, { sku_code: 'R-111011183AA', rate: 40, qty: 19.61 });
  await engine.submitQuote(mumbai, { sku_code: 'R-111111158AG', rate: 22, qty: 30 });

  now = Date.parse('2026-11-30T22:31:00Z'); // 04:01 IST — only the R-1110… lines are due
  await engine.tick();
  let ind = engine.activeIndent();
  assert.equal(ind.window.status, 'PARTLY_LOCKED');
  assert.ok(ind.items.find((i) => i.sku_code === 'R-111011183AA').locked_at);
  assert.equal(ind.items.find((i) => i.sku_code === 'R-111111158AG').locked_at, null);
  await assert.rejects(engine.submitQuote(mumbai, { sku_code: 'R-111011183AA', rate: 39, qty: 10 }), /closed/);
  await engine.submitQuote(mumbai, { sku_code: 'R-111111158AG', rate: 21, qty: 35 }); // still open

  now = Date.parse('2026-11-30T23:30:00Z'); // 05:00 IST
  await engine.tick();
  ind = engine.activeIndent();
  assert.equal(ind.window.status, 'LOCKED');
  assert.equal(ind.items.find((i) => i.sku_code === 'R-111111158AG').awards[0].qty, 35);
  assert.equal(ind.lock_snapshot.lines_locked, 4);
});

test('FR-06 (D-015): indent rows whose SKU is switched off in the SKU Master are left out, counted and named', () => {
  const master = new Map([
    ['R-POT', { sku_code: 'R-POT', item_name: 'Potato', unit: 'kg', active: true }],
    ['R-JUICE', { sku_code: 'R-JUICE', item_name: 'Cold Pressed Orange Juice', unit: 'ea', active: false }],
    ['R-CHIPS', { sku_code: 'R-CHIPS', item_name: 'Pita Chips', unit: 'pack', active: false }],
  ]);
  const v = validateIndentRows(
    [
      { sku_code: 'R-POT', sku_name: 'Potato', buy_uom: 'kg', total_quantity_buy_uom: 50 },
      { sku_code: 'R-JUICE', sku_name: 'Cold Pressed Orange Juice', buy_uom: 'ea', total_quantity_buy_uom: 12 },
      { sku_code: 'R-CHIPS', sku_name: 'Pita Chips', buy_uom: 'pack', total_quantity_buy_uom: 'three', target_rate: 'n/a' }, // bad values: still just left out
      { sku_code: 'R-NEW', sku_name: 'Kohlrabi', buy_uom: 'kg', total_quantity_buy_uom: 4 },
    ],
    master,
  );
  assert.deepEqual(v.rows.flatMap((r) => r.components.map((c) => c.sku_code)).sort(), ['R-NEW', 'R-POT'], 'switched-off SKUs are not indent lines');
  assert.equal(v.skipped_inactive, 2);
  assert.ok(v.warnings.some((w) => /2 row\(s\) for switched-off SKUs left out: Cold Pressed Orange Juice, Pita Chips/.test(w)), v.warnings.join(' | '));
  assert.equal(v.errors.length, 0);
});
