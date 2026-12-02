import test from 'node:test';
import assert from 'node:assert/strict';
import { allocate, compositeRating } from '../server/domain/allocation.js';
import { nextIstTime } from '../server/domain/time.js';
import { validateIndentRows } from '../server/domain/indentParse.js';

const q = (vendor_id, rate, qty, rank_time = '2026-12-01T00:00:00.000Z', status = 'ACTIVE') => ({ id: vendor_id, vendor_id, rate, qty, rank_time, status });

test('BRD worked example: need 100 kg; V1 ₹27×50, V3 ₹28×100, V2 ₹29×100 → V1 50, V3 50, V2 0', () => {
  const r = allocate(100, [q('V2', 29, 100), q('V1', 27, 50), q('V3', 28, 100)], () => 4);
  const got = Object.fromEntries(r.lines.map((l) => [l.quote.vendor_id, l.award_qty]));
  assert.deepEqual(got, { V1: 50, V3: 50, V2: 0 });
  assert.equal(r.remaining, 0);
  assert.equal(r.cost, 50 * 27 + 50 * 28);
});

test('equal rate: higher composite rating wins; then earlier quote', () => {
  const ratings = { A: 4.2, B: 4.8, C: 4.8 };
  const r = allocate(60, [q('A', 25, 50, 't1'), q('C', 25, 50, 't3'), q('B', 25, 50, 't2')], (v) => ratings[v]);
  assert.deepEqual(r.lines.map((l) => [l.quote.vendor_id, l.award_qty]), [['B', 50], ['C', 10], ['A', 0]]);
});

test('withdrawn quotes are ignored and shortfall stays open', () => {
  const r = allocate(100, [q('A', 20, 30), q('B', 19, 100, 't', 'WITHDRAWN')], () => 4);
  assert.equal(r.allocated, 30);
  assert.equal(r.remaining, 70);
});

test('fractional quantities do not drift', () => {
  const r = allocate(0.3, [q('A', 10, 0.1), q('B', 11, 0.1), q('C', 12, 0.1)], () => 4);
  assert.equal(r.remaining, 0);
  assert.equal(r.allocated, 0.3);
});

test('composite rating = simple average by default, weighted when configured', () => {
  const ratings = { quality: 5, price: 3, fill_rate: 4, delivery_time: 4 };
  assert.equal(compositeRating(ratings), 4);
  assert.equal(compositeRating(ratings, { quality: 2, price: 1, fill_rate: 1, delivery_time: 0 }), 4.25);
});

test('cut-off: upload 00:30 IST closes 05:00 same day; upload 06:00 IST closes next day', () => {
  const at0030 = Date.parse('2026-11-30T19:00:00Z'); // 00:30 IST 1 Dec
  assert.equal(new Date(nextIstTime('05:00', at0030)).toISOString(), '2026-11-30T23:30:00.000Z');
  const at0600 = Date.parse('2026-12-01T00:30:00Z'); // 06:00 IST 1 Dec
  assert.equal(new Date(nextIstTime('05:00', at0600)).toISOString(), '2026-12-01T23:30:00.000Z');
});

test('indent validation rejects bad rows, merges duplicates, flags unmatched', () => {
  const master = new Map([['PLK-A', { sku_code: 'PLK-A', item_name: 'A', unit: 'kg', category: 'Veg', benchmark_rate: 20 }]]);
  const { rows, errors, unmatched, warnings } = validateIndentRows(
    [
      { sku_code: 'plk-a', required_qty: '10' },
      { SKU: 'PLK-A', Qty: '5', rate: '21' },
      { sku_code: 'PLK-X', required_qty: '7', target_rate: '9' },
      { sku_code: 'PLK-B', required_qty: 'abc', target_rate: '1' },
      { sku_code: '', required_qty: '1' },
    ],
    master,
  );
  assert.equal(errors.length, 2);
  assert.deepEqual(rows.map((r) => [r.sku_code, r.required_qty, r.target_rate, r.matched]), [['PLK-A', 15, 20, true], ['PLK-X', 7, 9, false]]);
  assert.deepEqual(unmatched, ['PLK-X']);
  assert.ok(warnings.some((w) => w.includes('duplicate')));
});
