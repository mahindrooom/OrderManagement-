// Indent file parsing + validation. Accepts Pluckk's inventory export
// (sku_code, sku_name, buy_uom, total_quantity_buy_uom[, qty_inv_uom]) as well as the simpler
// sku_code / item_name / unit / required_qty / target_rate format. Rows whose quantity is 0 or
// empty are skipped (the nightly export lists every SKU, most of them at 0).
import { parse as parseCsv } from 'csv-parse/sync';
import { round2, round3 } from './allocation.js';

const ALIASES = {
  sku_code: ['sku_code', 'sku', 'skucode', 'sku code', 'code', 'article_code'],
  item_name: ['sku_name', 'item_name', 'item', 'name', 'article', 'article_name', 'description'],
  category: ['category', 'cat'],
  unit: ['buy_uom', 'unit', 'uom'],
  required_qty: ['total_quantity_buy_uom', 'required_qty', 'qty', 'quantity', 'required', 'indent_qty', 'req_qty'],
  target_rate: ['target_rate', 'rate', 'target', 'target_price', 'price'],
};

function normaliseKeys(row) {
  const lower = Object.fromEntries(
    Object.entries(row).map(([k, v]) => [String(k).replace(/^﻿/, '').trim().toLowerCase(), v]),
  );
  const out = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    // first alias whose column exists (even if empty) wins, so "0" is never replaced by another column
    const key = names.find((n) => lower[n] !== undefined);
    const v = key === undefined ? undefined : lower[key];
    out[field] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

export function readIndentFile(buffer, filename = '') {
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  if (/\.json$/i.test(filename) || /^\s*[[{]/.test(text)) {
    const parsed = JSON.parse(text);
    const rows = Array.isArray(parsed) ? parsed : parsed.items;
    if (!Array.isArray(rows)) throw new Error('JSON must be an array of rows or { "items": [...] }');
    return rows;
  }
  return parseCsv(text, { columns: true, skip_empty_lines: true, trim: true, relax_column_count: true });
}

/**
 * @param rawRows rows from readIndentFile (or JSON body)
 * @param skuMaster Map sku_code -> sku
 */
export function validateIndentRows(rawRows, skuMaster) {
  const errors = [];
  const warnings = [];
  const bySku = new Map();
  let skippedZero = 0;

  rawRows.forEach((raw, i) => {
    const line = i + 2; // header is line 1
    const r = normaliseKeys(raw || {});
    const code = String(r.sku_code || '').trim().toUpperCase();
    const rawQty = r.required_qty;
    if (rawQty === undefined || rawQty === null || rawQty === '' || Number(rawQty) === 0) {
      skippedZero++;
      return;
    }
    if (!code) {
      errors.push(`Line ${line}: missing sku_code`);
      return;
    }
    const qty = Number(rawQty);
    if (!Number.isFinite(qty) || qty < 0) {
      errors.push(`Line ${line} (${code}): quantity "${rawQty}" is not a positive number`);
      return;
    }
    const master = skuMaster.get(code);
    // Missing, null (re-submitted preview rows) or 0 all mean "no target".
    let rate = r.target_rate === undefined || r.target_rate === null || r.target_rate === '' || Number(r.target_rate) === 0 ? null : Number(r.target_rate);
    if (rate !== null && (!Number.isFinite(rate) || rate < 0)) {
      errors.push(`Line ${line} (${code}): target_rate "${r.target_rate}" is not a valid number`);
      return;
    }
    if (rate === null && master?.benchmark_rate > 0) rate = master.benchmark_rate;
    if (master && master.active === false) warnings.push(`Line ${line} (${code}): SKU is marked inactive in SKU Master`);

    if (bySku.has(code)) {
      const prev = bySku.get(code);
      prev.required_qty = round3(prev.required_qty + qty);
      warnings.push(`Line ${line} (${code}): duplicate SKU, quantities merged (${prev.required_qty})`);
      return;
    }
    bySku.set(code, {
      sku_code: code,
      item_name: r.item_name || master?.item_name || code,
      category: master?.category || r.category || 'Uncategorised',
      unit: r.unit || master?.unit || 'kg',
      mandi_spec: master?.mandi_spec || '',
      required_qty: round3(qty),
      target_rate: rate === null ? null : round2(rate),
      matched: Boolean(master),
    });
  });

  const rows = [...bySku.values()];
  const unmatched = rows.filter((r) => !r.matched).map((r) => r.sku_code);
  if (skippedZero) warnings.unshift(`${skippedZero} row(s) with 0 or empty quantity skipped.`);
  if (unmatched.length)
    warnings.push(`${unmatched.length} new SKU(s) will be added to the SKU Master on publish: ${unmatched.slice(0, 8).join(', ')}${unmatched.length > 8 ? '…' : ''}`);
  const noTarget = rows.filter((r) => r.target_rate === null).length;
  if (noTarget) warnings.push(`${noTarget} line(s) have no target rate — suppliers quote without a target.`);
  return { rows, errors, warnings, unmatched, skipped_zero: skippedZero };
}
