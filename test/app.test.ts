import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, type BuildAppOptions } from '../src/app.js';
import {
  ENTITY_TYPES,
  type DetectedSpan,
  type EntityType,
  type MaskSession,
  type OutputCheckResult,
} from '../src/types.js';
import { createMockUpstreamFetch, type MockUpstreamOptions } from './helpers/mockUpstream.js';

const PHONE = '0812345678';
const EMAIL = 'somchai@example.com';
const THAI_ID = '1101700230673';
const RAW_VALUES = [PHONE, EMAIL, THAI_ID];

const PATTERNS: Array<{ type: EntityType; re: RegExp }> = [
  { type: 'EMAIL', re: /[\w.+-]+@[\w-]+\.[\w.]+/g },
  { type: 'THAI_ID', re: /\b\d{13}\b/g },
  { type: 'PHONE', re: /\b0\d{9}\b/g },
];
const PLACEHOLDER_RE = /<[A-Z_]+_\d+>/g;

/** Minimal regex-based stand-in for the real masker (owned by another branch). */
function createFakeMaskSession(): MaskSession {
  const placeholderToRaw = new Map<string, string>();
  const rawToPlaceholder = new Map<string, string>();
  const entityCounts = Object.fromEntries(ENTITY_TYPES.map((t) => [t, 0])) as Record<EntityType, number>;
  return {
    placeholderToRaw,
    rawToPlaceholder,
    entityCounts,
    mask(text) {
      const spans: DetectedSpan[] = [];
      let masked = text;
      for (const { type, re } of PATTERNS) {
        masked = masked.replace(re, (value, offset: number) => {
          let ph = rawToPlaceholder.get(value);
          if (!ph) {
            entityCounts[type] += 1;
            ph = `<${type}_${entityCounts[type]}>`;
            rawToPlaceholder.set(value, ph);
            placeholderToRaw.set(ph, value);
          }
          spans.push({ type, value, start: offset, end: offset + value.length, confidence: 'high', reason: 'fake' });
          return ph;
        });
      }
      return { masked, spans };
    },
    restore(text) {
      return text.replace(PLACEHOLDER_RE, (ph) => placeholderToRaw.get(ph) ?? ph);
    },
    issuedPlaceholders: () => new Set(placeholderToRaw.keys()),
  };
}

function fakeCheckOutput(text: string, issued: ReadonlySet<string>): OutputCheckResult {
  const leakedSpans: DetectedSpan[] = [];
  for (const { type, re } of PATTERNS) {
    for (const m of text.matchAll(new RegExp(re.source, 'g'))) {
      leakedSpans.push({ type, value: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, confidence: 'high', reason: 'fake' });
    }
  }
  const phantomTokens = (text.match(PLACEHOLDER_RE) ?? []).filter((t) => !issued.has(t));
  const status =
    leakedSpans.length && phantomTokens.length
      ? 'both'
      : leakedSpans.length
        ? 'leaked_pii'
        : phantomTokens.length
          ? 'phantom_token'
          : 'pass';
  return { passed: status === 'pass', leakedSpans, phantomTokens, status };
}

function memoryLog() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(...chunk.toString().split('\n').filter(Boolean));
      cb();
    },
  });
  return { stream, lines, parsed: () => lines.map((l) => JSON.parse(l) as Record<string, any>) };
}

const apps: FastifyInstance[] = [];

function setup(mock: MockUpstreamOptions = {}, config: BuildAppOptions['config'] = {}) {
  const upstream = createMockUpstreamFetch(mock);
  const log = memoryLog();
  const app = buildApp({
    config: {
      upstreamBaseUrl: 'https://upstream.test/v1',
      upstreamApiKey: 'sk-secret-key',
      primaryModel: 'primary-model',
      fallbackModel: 'fallback-model',
      upstreamTimeoutMs: 1000,
      outputGuardMode: 'flag',
      logLevel: 'info',
      ...config,
    },
    fetchImpl: upstream.fetchImpl,
    logDestination: log.stream,
    createMaskSession: createFakeMaskSession,
    checkOutput: fakeCheckOutput,
  });
  apps.push(app);
  return { app, upstream, log };
}

const piiBody = {
  messages: [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: `Call ${PHONE} or mail ${EMAIL}, ID ${THAI_ID}.` },
  ],
};

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

describe('GET /health', () => {
  it('returns ok + version', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', version: '0.1.0' });
  });
});

describe('POST /v1/chat/completions validation', () => {
  it('rejects stream:true with 400', async () => {
    const { app, upstream } = setup();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { ...piiBody, stream: true },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: {
        message: 'Streaming (stream: true) is not supported by thai-pii-guard',
        type: 'invalid_request_error',
        code: 'streaming_not_supported',
      },
    });
    expect(upstream.capturedBodies).toHaveLength(0);
  });

  it('rejects empty messages with 400', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: { messages: [] } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.type).toBe('invalid_request_error');
  });

  it('rejects an invalid role with 400', async () => {
    const { app } = setup();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { messages: [{ role: 'robot', content: 'hi' }] },
    });
    expect(res.statusCode).toBe(400);
  });

  it('does not log raw body fragments for malformed JSON', async () => {
    const { app, log } = setup();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'content-type': 'application/json' },
      payload: `{"messages":[{"role":"user","content":"${PHONE}"`,
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain(PHONE);
    expect(log.lines.join('\n')).not.toContain(PHONE);
  });
});

describe('POST /v1/chat/completions mask → upstream → restore', () => {
  it('never sends raw PII upstream, restores the reply, and logs zero PII', async () => {
    const { app, upstream, log } = setup();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer client-token-xyz' },
      payload: { ...piiBody, temperature: 0.2, user: 'end-user-1' },
    });

    expect(res.statusCode).toBe(200);

    // Upstream saw only placeholders.
    expect(upstream.capturedBodies).toHaveLength(1);
    for (const raw of RAW_VALUES) expect(upstream.capturedRawBodies[0]).not.toContain(raw);
    expect(upstream.capturedRawBodies[0]).toContain('<PHONE_1>');
    expect(upstream.capturedBodies[0]?.temperature).toBe(0.2);
    expect(upstream.capturedBodies[0]?.['user']).toBe('end-user-1');
    expect(upstream.capturedBodies[0]?.model).toBe('primary-model');
    expect(upstream.capturedRequests[0]?.url).toBe('https://upstream.test/v1/chat/completions');
    expect(upstream.capturedRequests[0]?.headers['authorization']).toBe('Bearer sk-secret-key');

    // Client reply is restored.
    const content = res.json().choices[0].message.content as string;
    expect(content).toBe(`Echo: Call ${PHONE} or mail ${EMAIL}, ID ${THAI_ID}.`);
    expect(res.headers['x-pii-guard-entities']).toBe('3');
    expect(res.headers['x-pii-guard-fallback']).toBe('false');
    expect(res.headers['x-pii-guard-output-check']).toBe('pass');

    // Logs: structured telemetry, zero raw PII or credentials.
    const logs = log.lines.join('\n');
    for (const raw of RAW_VALUES) expect(logs).not.toContain(raw);
    expect(logs).not.toContain('sk-secret-key');
    expect(logs).not.toContain('client-token-xyz');
    const telemetry = log.parsed().filter((l) => l.msg === 'pii_guard_request');
    expect(telemetry).toHaveLength(1);
    expect(telemetry[0]?.guard).toMatchObject({
      modelRequested: 'primary-model',
      modelUsed: 'primary-model',
      fallbackUsed: false,
      entities: { PHONE: 1, EMAIL: 1, THAI_ID: 1 },
      totalEntitiesMasked: 3,
      outputCheck: 'pass',
      leakedCount: 0,
      phantomTokenCount: 0,
      tokens: { prompt: 10, completion: 5, total: 15 },
    });
    expect(typeof telemetry[0]?.guard.maskMs).toBe('number');
    expect(typeof telemetry[0]?.guard.reqId).toBe('string');
  });

  it('passes through messages with null content untouched', async () => {
    const { app, upstream } = setup();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        messages: [
          { role: 'assistant', content: null },
          { role: 'user', content: 'hi' },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(upstream.capturedBodies[0]?.messages[0]?.content).toBeNull();
  });
});

describe('fallback', () => {
  it('uses the fallback model and reports it in header + telemetry', async () => {
    const { app, upstream, log } = setup({ script: [{ status: 503 }] });
    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: piiBody });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-pii-guard-fallback']).toBe('true');
    expect(res.json().model).toBe('fallback-model');
    expect(upstream.capturedBodies.map((b) => b.model)).toEqual(['primary-model', 'fallback-model']);
    for (const body of upstream.capturedRawBodies) {
      for (const raw of RAW_VALUES) expect(body).not.toContain(raw);
    }

    const telemetry = log.parsed().find((l) => l.msg === 'pii_guard_request');
    expect(telemetry?.guard).toMatchObject({
      fallbackUsed: true,
      fallbackReason: 'http_503',
      modelRequested: 'primary-model',
      modelUsed: 'fallback-model',
    });
    for (const raw of RAW_VALUES) expect(log.lines.join('\n')).not.toContain(raw);
  });
});

describe('upstream errors', () => {
  it('maps timeout to 504', async () => {
    const { app } = setup({ script: [{ fail: 'timeout' }, { fail: 'timeout' }] });
    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: piiBody });
    expect(res.statusCode).toBe(504);
    expect(res.json().error.code).toBe('upstream_timeout');
  });

  it('maps upstream 5xx / network failure to 502 without leaking PII', async () => {
    const { app, log } = setup({ script: [{ status: 500 }, { fail: 'network' }] });
    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: piiBody });
    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe('upstream_network_error');
    for (const raw of RAW_VALUES) {
      expect(res.body).not.toContain(raw);
      expect(log.lines.join('\n')).not.toContain(raw);
    }
  });

  it('passes through upstream 4xx without fallback', async () => {
    const { app, upstream } = setup({ script: [{ status: 401 }] });
    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: piiBody });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.type).toBe('upstream_error');
    expect(upstream.capturedBodies).toHaveLength(1);
  });
});

describe('output guard', () => {
  const phantomReply = 'Result for <THAI_ID_99>';

  it('flag mode: returns 200 with phantom_token status', async () => {
    const { app, log } = setup({ reply: phantomReply }, { outputGuardMode: 'flag' });
    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: piiBody });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-pii-guard-output-check']).toBe('phantom_token');
    expect(res.json().choices[0].message.content).toBe(phantomReply);
    const telemetry = log.parsed().find((l) => l.msg === 'pii_guard_request');
    expect(telemetry?.guard).toMatchObject({ outputCheck: 'phantom_token', phantomTokenCount: 1, leakedCount: 0 });
  });

  it('block mode: returns 502 on phantom token', async () => {
    const { app, log } = setup({ reply: phantomReply }, { outputGuardMode: 'block' });
    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: piiBody });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: {
        message: 'Upstream response failed PII output guard',
        type: 'output_guard_error',
        code: 'phantom_token',
      },
    });
    expect(res.body).not.toContain('THAI_ID_99');
    const telemetry = log.parsed().find((l) => l.msg === 'pii_guard_request');
    expect(telemetry?.guard).toMatchObject({ outputCheck: 'phantom_token', phantomTokenCount: 1 });
  });

  it('block mode: returns 502 on raw PII leaked by upstream without echoing it', async () => {
    const leaked = '0899999999';
    const { app, log } = setup({ reply: `Contact ${leaked}` }, { outputGuardMode: 'block' });
    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: piiBody });
    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe('leaked_pii');
    expect(res.body).not.toContain(leaked);
    expect(log.lines.join('\n')).not.toContain(leaked);
    const telemetry = log.parsed().find((l) => l.msg === 'pii_guard_request');
    expect(telemetry?.guard).toMatchObject({ outputCheck: 'leaked_pii', leakedCount: 1 });
  });

  it('block mode: clean replies still pass', async () => {
    const { app } = setup({}, { outputGuardMode: 'block' });
    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: piiBody });
    expect(res.statusCode).toBe(200);
  });
});
