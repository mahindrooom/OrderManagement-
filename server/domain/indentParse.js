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

/** D-001: suppliers know a product by name + unit; SKU codes sharing both are one product. */
export const groupKey = (name, unit) => `${String(name || '').trim().toLowerCase().replace(/\s+/g, ' ')}|${String(unit || '').trim().toLowerCase()}`;

export function normaliseKeys(row) {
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
  const inactive = []; // FR-06 (D-015): SKUs switched off in the master (e.g. non-F&V) are not indent lines
  // Merged rows sent back from a preview carry their codes in `components`: validate per code again.
  const flat = rawRows.flatMap((r) => (Array.isArray(r?.components) ? r.components.map((c) => ({ ...r, components: undefined, sku_code: c.sku_code, required_qty: c.required_qty, target_rate: c.target_rate ?? r.target_rate })) : [r]));

  flat.forEach((raw, i) => {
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
    const master = skuMaster.get(code);
    if (master && master.active === false) {
      inactive.push(master.item_name || code); // before the qty/rate checks: a switched-off row never blocks the upload
      return;
    }
    const qty = Number(rawQty);
    if (!Number.isFinite(qty) || qty < 0) {
      errors.push(`Line ${line} (${code}): quantity "${rawQty}" is not a positive number`);
      return;
    }
    // Missing, null (re-submitted preview rows) or 0 all mean "no target".
    let rate = r.target_rate === undefined || r.target_rate === null || r.target_rate === '' || Number(r.target_rate) === 0 ? null : Number(r.target_rate);
    if (rate !== null && (!Number.isFinite(rate) || rate < 0)) {
      errors.push(`Line ${line} (${code}): target_rate "${r.target_rate}" is not a valid number`);
      return;
    }
    if (rate === null && master?.benchmark_rate > 0) rate = master.benchmark_rate;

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

  // FR-27: one line per name + unit, quantity summed; the first code in the file represents the line.
  const byGroup = new Map();
  for (const r of bySku.values()) {
    const k = groupKey(r.item_name, r.unit);
    const g = byGroup.get(k);
    if (!g) {
      byGroup.set(k, { ...r, components: [{ sku_code: r.sku_code, required_qty: r.required_qty, target_rate: r.target_rate, matched: r.matched }] });
      continue;
    }
    g.components.push({ sku_code: r.sku_code, required_qty: r.required_qty, target_rate: r.target_rate, matched: r.matched });
    g.required_qty = round3(g.required_qty + r.required_qty);
    g.matched = g.matched && r.matched;
    const ts = g.components.map((c) => c.target_rate);
    g.target_rate = ts.includes(null) ? null : round2(g.components.reduce((n, c) => n + c.target_rate * c.required_qty, 0) / g.required_qty);
  }
  const rows = [...byGroup.values()];
  const unmatched = rows.flatMap((r) => r.components.filter((c) => !c.matched).map((c) => c.sku_code));
  if (skippedZero) warnings.unshift(`${skippedZero} row(s) with 0 or empty quantity skipped.`);
  if (inactive.length) warnings.unshift(`${inactive.length} row(s) for switched-off SKUs left out: ${inactive.slice(0, 20).join(', ')}${inactive.length > 20 ? ', …' : ''}.`);
  if (unmatched.length)
    warnings.push(`${unmatched.length} new SKU(s) will be added to the SKU Master on publish: ${unmatched.slice(0, 8).join(', ')}${unmatched.length > 8 ? '…' : ''}`);
  const noTarget = rows.filter((r) => r.target_rate === null).length;
  const merged = rows.filter((r) => r.components.length > 1).length;
  if (merged) warnings.push(`${merged} line(s) merge SKU codes with the same name and unit (suppliers see one line each).`);
  if (noTarget) warnings.push(`${noTarget} line(s) have no target rate — suppliers quote without a target.`);
  return { rows, errors, warnings, unmatched, skipped_zero: skippedZero, skipped_inactive: inactive.length };
}
