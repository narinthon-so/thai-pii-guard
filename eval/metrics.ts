import { ENTITY_TYPES, type DetectedSpan, type EntityType } from '../src/types.js';

export interface EvalExpectedEntity {
  type: EntityType;
  value: string;
}

export interface EvalCase {
  id: string;
  category: string;
  description: string;
  input: string;
  expected: EvalExpectedEntity[];
}

export type PredictedEntity = Pick<DetectedSpan, 'type' | 'value'>;

export interface Counts {
  tp: number;
  fp: number;
  fn: number;
}

export interface Score extends Counts {
  precision: number;
  recall: number;
  f1: number;
}

export interface ScoreReport {
  perEntity: Record<EntityType, Score>;
  overall: Score;
}

export interface LeakSummary {
  /** false when the end-to-end route could not be exercised (e.g. not wired yet). */
  available: boolean;
  /** number of raw PII values found in captured upstream request bodies */
  leaked: number;
  /** total raw PII values sent through the proxy */
  total: number;
  /** responses whose restored content is missing an original PII value */
  restoreFailures: number;
  restoreTotal: number;
  note?: string;
}

export interface LatencySummary {
  p50Ms: number;
  p95Ms: number;
  iterations: number;
}

export interface GateCheck {
  name: string;
  actual: string;
  threshold: string;
  passed: boolean;
}

export interface EvalReport {
  totalCases: number;
  hardNegativeCases: number;
  scores: ScoreReport;
  leak: LeakSummary;
  latency: LatencySummary;
  gate?: { passed: boolean; checks: GateCheck[] };
}

export interface Thresholds {
  minPrecision: number;
  minRecall: number;
  maxLeaks: number;
  maxP95Ms: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  minPrecision: 0.95,
  minRecall: 0.95,
  maxLeaks: 0,
  maxP95Ms: 10,
};

const key = (e: PredictedEntity): string => `${e.type}\u0000${e.value}`;

function emptyCounts(): Counts {
  return { tp: 0, fp: 0, fn: 0 };
}

function emptyPerEntity(): Record<EntityType, Counts> {
  return Object.fromEntries(ENTITY_TYPES.map((t) => [t, emptyCounts()])) as Record<
    EntityType,
    Counts
  >;
}

/**
 * Multiset match of predicted vs expected (type + exact value).
 * Duplicates are counted individually: two expected "X" need two predicted "X".
 */
export function countCase(
  predicted: readonly PredictedEntity[],
  expected: readonly PredictedEntity[],
): Record<EntityType, Counts> {
  const out = emptyPerEntity();
  const remaining = new Map<string, number>();
  for (const e of expected) remaining.set(key(e), (remaining.get(key(e)) ?? 0) + 1);

  for (const p of predicted) {
    const k = key(p);
    const left = remaining.get(k) ?? 0;
    if (left > 0) {
      remaining.set(k, left - 1);
      out[p.type].tp += 1;
    } else {
      out[p.type].fp += 1;
    }
  }
  for (const e of expected) {
    const k = key(e);
    const left = remaining.get(k) ?? 0;
    if (left > 0) {
      remaining.set(k, left - 1);
      out[e.type].fn += 1;
    }
  }
  return out;
}

export function toScore({ tp, fp, fn }: Counts): Score {
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { tp, fp, fn, precision, recall, f1 };
}

export function scoreCases(
  items: ReadonlyArray<{
    predicted: readonly PredictedEntity[];
    expected: readonly PredictedEntity[];
  }>,
): ScoreReport {
  const totals = emptyPerEntity();
  for (const item of items) {
    const c = countCase(item.predicted, item.expected);
    for (const t of ENTITY_TYPES) {
      totals[t].tp += c[t].tp;
      totals[t].fp += c[t].fp;
      totals[t].fn += c[t].fn;
    }
  }
  const overall = emptyCounts();
  for (const t of ENTITY_TYPES) {
    overall.tp += totals[t].tp;
    overall.fp += totals[t].fp;
    overall.fn += totals[t].fn;
  }
  return {
    perEntity: Object.fromEntries(ENTITY_TYPES.map((t) => [t, toScore(totals[t])])) as Record<
      EntityType,
      Score
    >,
    overall: toScore(overall),
  };
}

/** Nearest-rank percentile, p in [0, 100]. Returns 0 for an empty sample. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const clamped = Math.min(100, Math.max(0, p));
  const rank = Math.max(1, Math.ceil((clamped / 100) * sorted.length));
  return sorted[rank - 1] as number;
}

export function evaluateGate(
  report: Pick<EvalReport, 'scores' | 'leak' | 'latency'>,
  thresholds: Thresholds = DEFAULT_THRESHOLDS,
): { passed: boolean; checks: GateCheck[] } {
  const { scores, leak, latency } = report;
  const checks: GateCheck[] = [
    {
      name: 'Overall precision',
      actual: scores.overall.precision.toFixed(4),
      threshold: `>= ${thresholds.minPrecision}`,
      passed: scores.overall.precision >= thresholds.minPrecision,
    },
    {
      name: 'Overall recall',
      actual: scores.overall.recall.toFixed(4),
      threshold: `>= ${thresholds.minRecall}`,
      passed: scores.overall.recall >= thresholds.minRecall,
    },
    {
      name: 'Upstream PII leaks',
      actual: leak.available ? String(leak.leaked) : 'n/a (e2e unavailable)',
      threshold: `=== ${thresholds.maxLeaks}`,
      passed: leak.available && leak.leaked <= thresholds.maxLeaks,
    },
    {
      name: 'Restore failures',
      actual: leak.available ? String(leak.restoreFailures) : 'n/a (e2e unavailable)',
      threshold: '=== 0',
      passed: leak.available && leak.restoreFailures === 0,
    },
    {
      name: 'Masking p95 latency',
      actual: `${latency.p95Ms.toFixed(3)} ms`,
      threshold: `<= ${thresholds.maxP95Ms} ms`,
      passed: latency.p95Ms <= thresholds.maxP95Ms,
    },
  ];
  return { passed: checks.every((c) => c.passed), checks };
}

const pct = (n: number): string => n.toFixed(3);

function row(label: string, s: Score): string {
  return `| ${label} | ${pct(s.precision)} | ${pct(s.recall)} | ${pct(s.f1)} | ${s.tp} | ${s.fp} | ${s.fn} |`;
}

export function formatMarkdownReport(report: EvalReport): string {
  const { scores, leak, latency } = report;
  const lines: string[] = [];
  lines.push('# thai-pii-guard eval report', '');
  lines.push(
    `Cases: **${report.totalCases}** (${report.hardNegativeCases} hard negatives)`,
    '',
  );

  lines.push('## Detector accuracy', '');
  lines.push('| Entity | Precision | Recall | F1 | TP | FP | FN |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const t of ENTITY_TYPES) lines.push(row(t, scores.perEntity[t]));
  lines.push(row('**Overall**', scores.overall), '');

  lines.push('## End-to-end zero-leak (echo mock upstream)', '');
  if (leak.available) {
    lines.push(`- Upstream leak rate: **${leak.leaked} / ${leak.total}** raw PII values leaked`);
    lines.push(
      `- Restore check: ${leak.restoreTotal - leak.restoreFailures} / ${leak.restoreTotal} responses fully restored`,
    );
  } else {
    lines.push(`- Upstream leak rate: **n/a / ${leak.total}** (end-to-end route unavailable)`);
  }
  if (leak.note) lines.push(`- Note: ${leak.note}`);
  lines.push('');

  lines.push('## Masking latency overhead', '');
  lines.push('| p50 ms | p95 ms | iterations |');
  lines.push('| ---: | ---: | ---: |');
  lines.push(`| ${latency.p50Ms.toFixed(3)} | ${latency.p95Ms.toFixed(3)} | ${latency.iterations} |`);
  lines.push('');

  if (report.gate) {
    lines.push(`## Regression gate: ${report.gate.passed ? 'PASS' : 'FAIL'}`, '');
    lines.push('| Check | Actual | Threshold | Result |');
    lines.push('| --- | ---: | ---: | :---: |');
    for (const c of report.gate.checks) {
      lines.push(`| ${c.name} | ${c.actual} | ${c.threshold} | ${c.passed ? 'pass' : 'FAIL'} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
