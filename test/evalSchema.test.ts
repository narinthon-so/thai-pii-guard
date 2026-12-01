import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THRESHOLDS,
  countCase,
  evaluateGate,
  formatMarkdownReport,
  percentile,
  scoreCases,
  toScore,
  type EvalCase,
  type EvalReport,
} from '../eval/metrics.js';
import { ENTITY_TYPES } from '../src/types.js';

const cases = JSON.parse(
  readFileSync(fileURLToPath(new URL('../eval/cases.json', import.meta.url)), 'utf8'),
) as EvalCase[];

function thaiIdChecksumOk(digits: string): boolean {
  if (!/^\d{13}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(digits[12]);
}

describe('eval/cases.json', () => {
  it('has at least 80 cases with unique ids', () => {
    expect(cases.length).toBeGreaterThanOrEqual(80);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it('has at least 20 hard negatives', () => {
    expect(cases.filter((c) => c.expected.length === 0).length).toBeGreaterThanOrEqual(20);
  });

  it('covers every entity type', () => {
    const seen = new Set(cases.flatMap((c) => c.expected.map((e) => e.type)));
    for (const t of ENTITY_TYPES) expect(seen.has(t), t).toBe(true);
  });

  it('uses the declared schema', () => {
    for (const c of cases) {
      expect(typeof c.id).toBe('string');
      expect(typeof c.category).toBe('string');
      expect(typeof c.description).toBe('string');
      expect(c.input.length).toBeGreaterThan(0);
      for (const e of c.expected) expect(ENTITY_TYPES).toContain(e.type);
    }
  });

  it('every expected value is a substring of its input', () => {
    for (const c of cases) {
      for (const e of c.expected) expect(c.input.includes(e.value), `${c.id}: ${e.value}`).toBe(true);
    }
  });

  it('every positive THAI_ID has a valid Mod-11 checksum and first digit 1-8', () => {
    const ids = cases.flatMap((c) => c.expected.filter((e) => e.type === 'THAI_ID').map((e) => ({ c, e })));
    expect(ids.length).toBeGreaterThanOrEqual(10);
    for (const { c, e } of ids) {
      const digits = e.value.replace(/\D/g, '');
      expect(digits, c.id).toMatch(/^[1-8]\d{12}$/);
      expect(thaiIdChecksumOk(digits), `${c.id}: ${e.value}`).toBe(true);
    }
  });

  it('hard-negative ID-looking numbers fail Mod-11 (every 13-digit window)', () => {
    const negatives = cases.filter((c) => c.expected.length === 0);
    let checked = 0;
    for (const c of negatives) {
      const runs = [...(c.input.match(/\d{13,}/g) ?? []), ...(c.input.replace(/[- ]/g, '').match(/\d{13}/g) ?? [])];
      for (const run of runs) {
        for (let i = 0; i + 13 <= run.length; i++) {
          const w = run.slice(i, i + 13);
          expect(/^[1-8]/.test(w) && thaiIdChecksumOk(w), `${c.id}: ${w}`).toBe(false);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(8);
  });
});

describe('metrics: scoring', () => {
  it('computes precision / recall / F1', () => {
    const s = toScore({ tp: 8, fp: 2, fn: 8 });
    expect(s.precision).toBeCloseTo(0.8);
    expect(s.recall).toBeCloseTo(0.5);
    expect(s.f1).toBeCloseTo((2 * 0.8 * 0.5) / 1.3);
  });

  it('handles empty denominators', () => {
    expect(toScore({ tp: 0, fp: 0, fn: 0 })).toMatchObject({ precision: 1, recall: 1, f1: 1 });
    expect(toScore({ tp: 0, fp: 0, fn: 3 })).toMatchObject({ precision: 1, recall: 0, f1: 0 });
    expect(toScore({ tp: 0, fp: 2, fn: 0 })).toMatchObject({ precision: 0, recall: 1, f1: 0 });
  });

  it('counts per entity type with exact type+value matching', () => {
    const c = countCase(
      [
        { type: 'PHONE', value: '0812345678' },
        { type: 'EMAIL', value: 'a@example.com' },
        { type: 'BANK_ACCT', value: '1234567890' },
      ],
      [
        { type: 'PHONE', value: '0812345678' },
        { type: 'EMAIL', value: 'b@example.com' },
        { type: 'THAI_ID', value: '1101700230451' },
      ],
    );
    expect(c.PHONE).toEqual({ tp: 1, fp: 0, fn: 0 });
    expect(c.EMAIL).toEqual({ tp: 0, fp: 1, fn: 1 });
    expect(c.BANK_ACCT).toEqual({ tp: 0, fp: 1, fn: 0 });
    expect(c.THAI_ID).toEqual({ tp: 0, fp: 0, fn: 1 });
  });

  it('requires the same type, not just the same value', () => {
    const c = countCase([{ type: 'BANK_ACCT', value: '1234567890' }], [{ type: 'PHONE', value: '1234567890' }]);
    expect(c.BANK_ACCT.fp).toBe(1);
    expect(c.PHONE.fn).toBe(1);
  });

  it('scores duplicate values as a multiset', () => {
    const exp = [
      { type: 'PHONE' as const, value: '090-111-2233' },
      { type: 'PHONE' as const, value: '090-111-2233' },
    ];
    expect(countCase([{ type: 'PHONE', value: '090-111-2233' }], exp).PHONE).toEqual({ tp: 1, fp: 0, fn: 1 });
    expect(countCase([...exp, ...exp], exp).PHONE).toEqual({ tp: 2, fp: 2, fn: 0 });
    expect(countCase(exp, [exp[0]!]).PHONE).toEqual({ tp: 1, fp: 1, fn: 0 });
  });

  it('aggregates overall across cases and types', () => {
    const r = scoreCases([
      { predicted: [{ type: 'PHONE', value: '1' }], expected: [{ type: 'PHONE', value: '1' }] },
      { predicted: [{ type: 'EMAIL', value: 'x@example.com' }], expected: [] },
      { predicted: [], expected: [{ type: 'THAI_ID', value: '2' }] },
    ]);
    expect(r.overall).toMatchObject({ tp: 1, fp: 1, fn: 1 });
    expect(r.overall.precision).toBeCloseTo(0.5);
    expect(r.overall.recall).toBeCloseTo(0.5);
    expect(r.perEntity.PHONE.f1).toBe(1);
    expect(Object.keys(r.perEntity)).toEqual([...ENTITY_TYPES]);
  });
});

describe('metrics: percentile', () => {
  it('computes nearest-rank p50 / p95', () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(v, 50)).toBe(50);
    expect(percentile(v, 95)).toBe(95);
    expect(percentile([4, 1, 3, 2], 50)).toBe(2);
    expect(percentile([5], 95)).toBe(5);
  });

  it('does not mutate input and handles edges', () => {
    const v = [3, 1, 2];
    percentile(v, 95);
    expect(v).toEqual([3, 1, 2]);
    expect(percentile([], 95)).toBe(0);
    expect(percentile([1, 2, 3], 0)).toBe(1);
    expect(percentile([1, 2, 3], 100)).toBe(3);
  });
});

describe('metrics: gate + markdown', () => {
  const scores = scoreCases([
    { predicted: [{ type: 'PHONE', value: '1' }], expected: [{ type: 'PHONE', value: '1' }] },
  ]);
  const base = {
    scores,
    leak: { available: true, leaked: 0, total: 5, restoreFailures: 0, restoreTotal: 5 },
    latency: { p50Ms: 0.05, p95Ms: 0.2, iterations: 1000 },
  };

  it('passes when thresholds hold and fails on each breach', () => {
    expect(evaluateGate(base, DEFAULT_THRESHOLDS).passed).toBe(true);
    expect(evaluateGate({ ...base, leak: { ...base.leak, leaked: 1 } }).passed).toBe(false);
    expect(evaluateGate({ ...base, leak: { ...base.leak, available: false } }).passed).toBe(false);
    expect(evaluateGate({ ...base, latency: { ...base.latency, p95Ms: 10.5 } }).passed).toBe(false);
    const low = scoreCases([{ predicted: [], expected: [{ type: 'PHONE', value: '1' }] }]);
    expect(evaluateGate({ ...base, scores: low }).passed).toBe(false);
  });

  it('renders a GitHub markdown report', () => {
    const report: EvalReport = {
      totalCases: 85,
      hardNegativeCases: 27,
      ...base,
      gate: evaluateGate(base),
    };
    const md = formatMarkdownReport(report);
    expect(md).toContain('| Entity | Precision | Recall | F1 | TP | FP | FN |');
    for (const t of ENTITY_TYPES) expect(md).toContain(`| ${t} |`);
    expect(md).toContain('| **Overall** |');
    expect(md).toContain('0 / 5');
    expect(md).toContain('raw PII values leaked');
    expect(md).toContain('| p50 ms | p95 ms | iterations |');
    expect(md).toContain('| 0.050 | 0.200 | 1000 |');
    expect(md).toContain('Regression gate: PASS');
  });

  it('reports unavailable end-to-end route', () => {
    const md = formatMarkdownReport({
      totalCases: 1,
      hardNegativeCases: 0,
      ...base,
      leak: { ...base.leak, available: false, note: 'not wired' },
    });
    expect(md).toContain('unavailable');
    expect(md).toContain('not wired');
  });
});
