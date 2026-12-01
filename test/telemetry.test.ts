import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  REDACT_PATHS,
  createLogger,
  logGuardTelemetry,
  sanitizeTelemetryEvent,
} from '../src/telemetry.js';
import type { GuardTelemetryEvent } from '../src/types.js';

function memoryStream() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(...chunk.toString().split('\n').filter(Boolean));
      cb();
    },
  });
  return { stream, lines, parsed: () => lines.map((l) => JSON.parse(l) as Record<string, any>) };
}

const PII = '0812345678';

const event: GuardTelemetryEvent = {
  reqId: 'req-1',
  modelRequested: 'openai/gpt-4o-mini',
  modelUsed: 'openai/gpt-4o-mini',
  fallbackUsed: true,
  fallbackReason: 'http_503',
  entities: { PHONE: 2, EMAIL: 1 },
  totalEntitiesMasked: 3,
  maskMs: 0.42,
  upstreamMs: 120.5,
  totalMs: 125.1,
  tokens: { prompt: 10, completion: 5, total: 15 },
  outputCheck: 'pass',
  leakedCount: 0,
  phantomTokenCount: 0,
};

describe('REDACT_PATHS', () => {
  it('censors sensitive fields at the top level and nested', () => {
    const { stream, lines, parsed } = memoryStream();
    const logger = createLogger('info', false, stream);
    logger.info(
      {
        req: { headers: { authorization: `Bearer ${PII}`, cookie: PII, 'x-api-key': PII }, body: { a: PII } },
        res: { body: PII },
        authorization: PII,
        messages: [{ role: 'user', content: PII }],
        content: PII,
        raw: PII,
        prompt: PII,
        nested: { headers: { authorization: PII }, body: PII, messages: [PII], deeper: { content: PII, raw: PII }, prompt: PII },
      },
      'test',
    );

    expect(lines.join('\n')).not.toContain(PII);
    const [line] = parsed();
    expect(line?.req.headers.authorization).toBe('[REDACTED]');
    expect(line?.req.headers['x-api-key']).toBe('[REDACTED]');
    expect(line?.req.body).toBe('[REDACTED]');
    expect(line?.messages).toBe('[REDACTED]');
    expect(line?.raw).toBe('[REDACTED]');
    expect(line?.nested.messages).toBe('[REDACTED]');
    expect(line?.nested.deeper.content).toBe('[REDACTED]');
  });

  it('exports the legacy paths', () => {
    expect(REDACT_PATHS).toEqual(
      expect.arrayContaining(['req.headers.authorization', 'req.body', 'res.body', 'messages', 'content', 'raw', 'prompt']),
    );
  });
});

describe('logGuardTelemetry', () => {
  it('emits structured metadata fields', () => {
    const { stream, parsed } = memoryStream();
    logGuardTelemetry(createLogger('info', false, stream), event);
    const [line] = parsed();
    expect(line?.msg).toBe('pii_guard_request');
    expect(line?.guard).toEqual(event);
  });

  it('never logs fields outside the allow-list', () => {
    const { stream, lines } = memoryStream();
    const dirty = {
      ...event,
      reqId: 'req 1\n{"x":1}',
      fallbackReason: 'bad reason "quoted"',
      messages: [{ role: 'user', content: PII }],
      raw: PII,
      entities: { PHONE: 1, [PII]: 1 },
    } as unknown as GuardTelemetryEvent;
    logGuardTelemetry(createLogger('info', false, stream), dirty);
    const out = lines.join('\n');
    expect(out).not.toContain(PII);
    expect(out).not.toContain('"messages"');
    expect(out).not.toContain('"raw"');
    const guard = JSON.parse(out).guard as GuardTelemetryEvent;
    expect(guard.reqId).toBe('req_1___x_:1_');
    expect(guard.fallbackReason).toBe('bad_reason__quoted_');
    expect(guard.entities).toEqual({ PHONE: 1 });
  });
});

describe('sanitizeTelemetryEvent', () => {
  it('returns an equal event for clean input and omits optional fields when absent', () => {
    const { tokens: _t, fallbackReason: _f, ...minimal } = event;
    const sanitized = sanitizeTelemetryEvent(minimal);
    expect(sanitized).toEqual(minimal);
    expect('tokens' in sanitized).toBe(false);
    expect('fallbackReason' in sanitized).toBe(false);
  });

  it('coerces invalid numbers and drops zero/unknown entities', () => {
    const sanitized = sanitizeTelemetryEvent({
      ...event,
      maskMs: Number.NaN,
      entities: { PHONE: 0, EMAIL: 2 },
    });
    expect(sanitized.maskMs).toBe(0);
    expect(sanitized.entities).toEqual({ EMAIL: 2 });
  });
});
