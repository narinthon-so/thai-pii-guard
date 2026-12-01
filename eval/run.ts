import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/app.js';
import { detectPii } from '../src/detectors/index.js';
import { createMaskSession } from '../src/masker.js';
import {
  DEFAULT_THRESHOLDS,
  evaluateGate,
  formatMarkdownReport,
  percentile,
  scoreCases,
  type EvalCase,
  type EvalReport,
  type LatencySummary,
  type LeakSummary,
  type ScoreReport,
} from './metrics.js';

const WARMUP_PASSES = 5;
const TIMED_PASSES = 30;

function loadCases(): EvalCase[] {
  const path = fileURLToPath(new URL('./cases.json', import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as EvalCase[];
}

function runAccuracy(cases: EvalCase[]): ScoreReport {
  return scoreCases(
    cases.map((c) => ({
      predicted: detectPii(c.input).map((s) => ({ type: s.type, value: s.value })),
      expected: c.expected,
    })),
  );
}

function runLatency(cases: EvalCase[]): LatencySummary {
  const maskOnce = (text: string): void => {
    createMaskSession().mask(text);
  };
  for (let i = 0; i < WARMUP_PASSES; i++) for (const c of cases) maskOnce(c.input);

  const samples: number[] = [];
  for (let i = 0; i < TIMED_PASSES; i++) {
    for (const c of cases) {
      const t0 = performance.now();
      maskOnce(c.input);
      samples.push(performance.now() - t0);
    }
  }
  return {
    p50Ms: percentile(samples, 50),
    p95Ms: percentile(samples, 95),
    iterations: samples.length,
  };
}

async function bodyToString(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<string> {
  if (typeof init?.body === 'string') return init.body;
  if (init?.body != null) return String(init.body);
  if (typeof input === 'object' && 'clone' in input) return input.clone().text();
  return '';
}

async function runZeroLeak(cases: EvalCase[]): Promise<LeakSummary> {
  const positives = cases.filter((c) => c.expected.length > 0);
  const total = positives.reduce((n, c) => n + c.expected.length, 0);
  const summary: LeakSummary = {
    available: false,
    leaked: 0,
    total,
    restoreFailures: 0,
    restoreTotal: positives.length,
  };

  let captured: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const body = await bodyToString(input, init);
    captured.push(body);
    let userContent = '';
    try {
      const parsed = JSON.parse(body) as {
        model?: string;
        messages?: Array<{ role: string; content: string | null }>;
      };
      const users = (parsed.messages ?? []).filter((m) => m.role === 'user');
      userContent = users[users.length - 1]?.content ?? '';
    } catch {
      /* echo empty on unparsable body */
    }
    return new Response(
      JSON.stringify({
        id: 'chatcmpl-echo',
        object: 'chat.completion',
        created: 0,
        model: 'echo-mock',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: userContent },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const app = buildApp({
    config: {
      upstreamBaseUrl: 'http://echo-upstream.invalid/v1',
      upstreamApiKey: 'eval-key',
      primaryModel: 'echo-mock',
      upstreamTimeoutMs: 5000,
      outputGuardMode: 'flag',
      logLevel: 'silent',
      prettyLogs: false,
    },
    fetchImpl,
  });

  let upstreamCalls = 0;
  let notWired = false;
  const failures: string[] = [];
  try {
    await app.ready();
    for (const c of positives) {
      captured = [];
      let status = 0;
      let content = '';
      try {
        const res = await app.inject({
          method: 'POST',
          url: '/v1/chat/completions',
          headers: { 'content-type': 'application/json' },
          payload: { model: 'echo-mock', messages: [{ role: 'user', content: c.input }] },
        });
        status = res.statusCode;
        if (status === 404) notWired = true;
        if (status === 200) {
          const json = res.json() as { choices?: Array<{ message?: { content?: string | null } }> };
          content = json.choices?.[0]?.message?.content ?? '';
        }
      } catch (err) {
        failures.push(`${c.id}: ${(err as Error).message}`);
      }

      upstreamCalls += captured.length;
      const upstreamBody = captured.join('\n');
      for (const e of c.expected) if (upstreamBody.includes(e.value)) summary.leaked += 1;
      if (status !== 200 || !c.expected.every((e) => content.includes(e.value))) {
        summary.restoreFailures += 1;
        if (status !== 200 && status !== 404) failures.push(`${c.id}: HTTP ${status}`);
      }
    }
  } finally {
    await app.close();
  }

  summary.available = !notWired && upstreamCalls > 0;
  if (notWired) summary.note = 'POST /v1/chat/completions is not wired yet (404).';
  else if (upstreamCalls === 0) summary.note = 'No request reached the echo upstream.';
  else if (failures.length > 0) {
    summary.note = `${failures.length} request failure(s), e.g. ${failures.slice(0, 3).join('; ')}`;
  }
  return summary;
}

function parseArgs(argv: string[]): { check: boolean; reportPath?: string } {
  const out: { check: boolean; reportPath?: string } = { check: argv.includes('--check') };
  const i = argv.indexOf('--write-report');
  if (i >= 0) {
    const next = argv[i + 1];
    out.reportPath = next && !next.startsWith('--') ? next : 'eval/REPORT.md';
  }
  return out;
}

async function main(): Promise<number> {
  const { check, reportPath } = parseArgs(process.argv.slice(2));
  const cases = loadCases();

  const scores = runAccuracy(cases);
  const latency = runLatency(cases);
  const leak = await runZeroLeak(cases);

  const partial = { scores, leak, latency };
  const gate = evaluateGate(partial, DEFAULT_THRESHOLDS);
  const report: EvalReport = {
    totalCases: cases.length,
    hardNegativeCases: cases.filter((c) => c.expected.length === 0).length,
    ...partial,
    gate,
  };

  const markdown = formatMarkdownReport(report);
  console.log(markdown);
  if (reportPath) writeFileSync(reportPath, markdown + '\n');

  const o = scores.overall;
  console.log(
    `summary: precision=${o.precision.toFixed(3)} recall=${o.recall.toFixed(3)} f1=${o.f1.toFixed(3)} ` +
      `leaks=${leak.available ? `${leak.leaked}/${leak.total}` : 'n/a'} ` +
      `p95=${latency.p95Ms.toFixed(3)}ms gate=${gate.passed ? 'PASS' : 'FAIL'}`,
  );

  if (check && !gate.passed) {
    console.error('eval:check FAILED: ' + gate.checks.filter((c) => !c.passed).map((c) => c.name).join(', '));
    return 1;
  }
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(err);
    process.exitCode = 1;
  },
);
