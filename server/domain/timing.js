// Per-city, per-product cut-off rules.
//
// settings.cities = [{ name, close_time_ist, arrival_cutoff_ist, delivery_hub,
//                      rules: [{ id, match_type: 'sku'|'sku_prefix'|'category', match, close_time_ist, arrival_cutoff_ist? }] }]
//
// Precedence for one item: exact SKU > longest SKU-code prefix > category > city default > global default.
import { parseHHMM } from './time.js';

export const MATCH_TYPES = ['sku', 'sku_prefix', 'category'];

export function findCity(settings, name) {
  const n = String(name || '').trim().toLowerCase();
  return (settings.cities || []).find((c) => c.name.toLowerCase() === n) || null;
}

/** Which rule (if any) applies to an item in a city. */
export function matchRule(city, item) {
  if (!city?.rules?.length) return null;
  const code = item.sku_code.toUpperCase();
  const cat = String(item.category || '').toLowerCase();
  const sku = city.rules.find((r) => r.match_type === 'sku' && r.match.toUpperCase() === code);
  if (sku) return sku;
  const prefixes = city.rules.filter((r) => r.match_type === 'sku_prefix' && code.startsWith(r.match.toUpperCase()));
  if (prefixes.length) return prefixes.sort((a, b) => b.match.length - a.match.length)[0];
  return city.rules.find((r) => r.match_type === 'category' && r.match.toLowerCase() === cat) || null;
}

const RULE_LABEL = { sku: 'SKU', sku_prefix: 'SKU prefix', category: 'Category' };

/** Effective times for one item: { close_time_ist, arrival_cutoff_ist, source } */
export function resolveTiming(settings, cityName, item) {
  const city = findCity(settings, cityName);
  const rule = matchRule(city, item);
  const close = rule?.close_time_ist || city?.close_time_ist || settings.close_time_ist;
  const arrival = rule?.arrival_cutoff_ist || city?.arrival_cutoff_ist || settings.arrival_cutoff_ist;
  const source = rule ? `${city.name} · ${RULE_LABEL[rule.match_type]} ${rule.match}` : city ? `${city.name} default` : 'Global default';
  return { close_time_ist: close, arrival_cutoff_ist: arrival, source };
}

/** FR-45 AC3 (D-021): what still has to be filled in before this city can publish an indent (cleanCities enforces the rest). */
export const cityGap = (c) => (c && !c.delivery_hub?.trim() ? `${c.name} has no delivery hub. Fill it in under Settings first.` : undefined);

/** Validate + normalise the cities array from the Settings form. Throws Error(message). */
export function cleanCities(input) {
  if (!Array.isArray(input)) throw new Error('cities must be a list');
  const seen = new Set();
  return input.map((c, i) => {
    const name = String(c?.name || '').trim().slice(0, 60);
    if (!name) throw new Error(`City #${i + 1} needs a name`);
    if (seen.has(name.toLowerCase())) throw new Error(`City "${name}" is listed twice`);
    seen.add(name.toLowerCase());
    const t = (v, label, optional) => {
      if (optional && (v === '' || v === null || v === undefined)) return null;
      if (!parseHHMM(v)) throw new Error(`${name}: ${label} must be HH:MM`);
      return v;
    };
    const ruleKeys = new Set();
    const rules = (c.rules || []).map((r, j) => {
      if (!MATCH_TYPES.includes(r?.match_type)) throw new Error(`${name} rule #${j + 1}: choose SKU, SKU prefix or category`);
      const match = String(r.match || '').trim().slice(0, 60);
      if (!match) throw new Error(`${name} rule #${j + 1}: enter what it applies to`);
      const key = `${r.match_type}:${match.toLowerCase()}`;
      if (ruleKeys.has(key)) throw new Error(`${name}: duplicate rule for ${match}`);
      ruleKeys.add(key);
      return {
        id: r.id || `rule_${i}_${j}_${Math.random().toString(36).slice(2, 7)}`,
        match_type: r.match_type,
        match: r.match_type === 'category' ? match : match.toUpperCase(),
        close_time_ist: t(r.close_time_ist, `rule "${match}" bidding cut-off`),
        arrival_cutoff_ist: t(r.arrival_cutoff_ist, `rule "${match}" arrival time`, true),
      };
    });
    return {
      name,
      close_time_ist: t(c.close_time_ist, 'bidding cut-off'),
      arrival_cutoff_ist: t(c.arrival_cutoff_ist, 'arrival cut-off'),
      delivery_hub: String(c.delivery_hub || '').trim().slice(0, 200),
      rules,
    };
  });
}
