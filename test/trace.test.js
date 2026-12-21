// T-023 (D-012, ROADMAP test gate 4): every requirement in the PRD is named by a test.
// A requirement with numbered ACs needs each "FR-## AC#" named (ranges like AC1-AC3 count);
// one without ACs (FR-01..FR-24) needs "FR-##". Names count in test titles, steps and assertion messages
// (any string literal in test/), never in comments. Requirements marked "Replaced by" are skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const prd = fs.readFileSync(path.join(root, '.project/specs/PRD.md'), 'utf8');

/** FR -> Set of required ACs (empty set = the FR name alone). */
export function required(text) {
  const req = new Map();
  for (const [, fr, status] of text.matchAll(/^\| (FR-\d+) \|[^|]*\|[^|]*\| ([^|]*)\|/gm)) if (!/^Replaced/.test(status.trim())) req.set(fr, new Set());
  for (const sec of text.split(/^(?=### FR-\d+)/m)) {
    const fr = /^### (FR-\d+)/.exec(sec)?.[1];
    if (!fr) continue;
    const acs = [...sec.matchAll(/^- (AC\d+):/gm)].map((m) => m[1]);
    req.set(fr, new Set([...(req.get(fr) || []), ...acs]));
  }
  return req;
}

/** FR -> Set of ACs named by tests ('' = the FR named without an AC). */
export function named(source) {
  const out = new Map();
  const literals = source.replace(/^\s*\/\/.*$/gm, '').match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`[^`]*`/g) || [];
  for (const lit of literals) {
    for (const m of lit.matchAll(/(FR-\d+)((?:[\s,/+&-]*AC\d+(?:-AC\d+)?)*)/g)) {
      const set = out.get(m[1]) || out.set(m[1], new Set()).get(m[1]);
      set.add('');
      for (const [, a, b] of m[2].matchAll(/AC(\d+)(?:-AC(\d+))?/g)) for (let i = +a; i <= +(b || a); i++) set.add(`AC${i}`);
    }
  }
  return out;
}

test('D-012 trace gate: the parser reads FR rows, AC lists and AC ranges', () => {
  const req = required('| FR-01 | A | x | Built |\n| FR-02 | A | x | Replaced by FR-46 |\n### FR-30 T\n- AC1: a\n- AC2: b\n');
  assert.deepEqual([...req].map(([k, v]) => [k, [...v]]), [['FR-01', []], ['FR-30', ['AC1', 'AC2']]]);
  const got = named("test('FR-30 AC1-AC3: x'); // FR-99 AC1 in a comment\nassert.ok(1, 'FR-01 kept');");
  assert.deepEqual([...got.get('FR-30')], ['', 'AC1', 'AC2', 'AC3']);
  assert.ok(got.has('FR-01') && !got.has('FR-99'));
});

test('D-012 trace gate: every PRD requirement (and each of its ACs) is named by a test', () => {
  const dir = path.join(root, 'test');
  const files = fs.readdirSync(dir, { recursive: true }).filter((f) => /\.(test|spec)\.js$/.test(f) && !f.endsWith('trace.test.js'));
  const have = named(files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n'));
  const req = required(prd);
  // If the PRD's format drifts, the gate must not silently check nothing (counts on 2026-12-21: 49 FRs, 79 ACs).
  assert.ok(req.size >= 49 && [...req.values()].reduce((n, a) => n + a.size, 0) >= 79, 'PRD parsed: fewer FRs or ACs than on 2026-12-21');
  const gaps = [];
  for (const [fr, acs] of req) {
    if (!acs.size) {
      if (!have.has(fr)) gaps.push(fr);
    } else for (const ac of acs) if (!have.get(fr)?.has(ac)) gaps.push(`${fr} ${ac}`);
  }
  assert.deepEqual(gaps, [], `requirements with no test named after them: ${gaps.join(', ')}`);
});
