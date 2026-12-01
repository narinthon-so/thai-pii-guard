import pino, { type Logger, type LoggerOptions } from 'pino';
import type { FastifyBaseLogger } from 'fastify';
import { ENTITY_TYPES, type EntityType, type GuardTelemetryEvent } from './types.js';

/** Keys that may carry request/response content or credentials. */
const SENSITIVE_KEYS = [
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'apiKey',
  'api_key',
  'upstreamApiKey',
  'body',
  'messages',
  'content',
  'raw',
  'prompt',
  'text',
  'value',
] as const;

const MAX_WILDCARD_DEPTH = 3;
/**
 * `guard.tokens.prompt` is a token *count* (frozen GuardTelemetryEvent contract),
 * so the bare `prompt` key is only censored at depth <= 1.
 */
const MAX_DEPTH_OVERRIDES: Record<string, number> = { prompt: 1 };

function pathsFor(key: string): string[] {
  const accessor = /^[A-Za-z_$][\w$]*$/.test(key) ? key : `["${key}"]`;
  const out: string[] = [];
  const maxDepth = MAX_DEPTH_OVERRIDES[key] ?? MAX_WILDCARD_DEPTH;
  for (let depth = 0; depth <= maxDepth; depth++) {
    const prefix = '*.'.repeat(depth);
    // pino/fast-redact: bracket keys cannot directly follow a dot.
    out.push(accessor.startsWith('[') ? `${prefix.replace(/\.$/, '')}${accessor}` : `${prefix}${accessor}`);
  }
  return out;
}

export const REDACT_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.body',
  'res.body',
  'res.headers["set-cookie"]',
  ...SENSITIVE_KEYS.flatMap(pathsFor),
];

export const REDACT_CENSOR = '[REDACTED]';

export function buildLoggerOptions(level = 'info', pretty = false): LoggerOptions {
  return {
    level,
    redact: {
      paths: REDACT_PATHS,
      censor: REDACT_CENSOR,
    },
    ...(pretty ? { transport: { target: 'pino-pretty' } } : {}),
  };
}

export function createLogger(
  level = 'info',
  pretty = false,
  destination?: pino.DestinationStream,
): Logger {
  // A custom destination stream and a transport are mutually exclusive in pino.
  const opts = buildLoggerOptions(level, pretty && !destination);
  return destination ? pino(opts, destination) : pino(opts);
}

const SAFE_LABEL = /[^A-Za-z0-9_./:@-]/g;

function safeLabel(value: unknown, max = 96): string {
  return String(value ?? '').replace(SAFE_LABEL, '_').slice(0, max);
}

function safeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Defensive guard: rebuild the event from an explicit allow-list of metadata
 * fields so nothing else (even if smuggled onto the object) can reach the log.
 */
export function sanitizeTelemetryEvent(event: GuardTelemetryEvent): GuardTelemetryEvent {
  const entities: Partial<Record<EntityType, number>> = {};
  for (const type of ENTITY_TYPES) {
    const count = event.entities?.[type];
    if (typeof count === 'number' && Number.isFinite(count) && count > 0) entities[type] = count;
  }

  const sanitized: GuardTelemetryEvent = {
    reqId: safeLabel(event.reqId),
    modelRequested: safeLabel(event.modelRequested),
    modelUsed: safeLabel(event.modelUsed),
    fallbackUsed: event.fallbackUsed === true,
    entities,
    totalEntitiesMasked: safeNumber(event.totalEntitiesMasked),
    maskMs: safeNumber(event.maskMs),
    upstreamMs: safeNumber(event.upstreamMs),
    totalMs: safeNumber(event.totalMs),
    outputCheck: event.outputCheck,
    leakedCount: safeNumber(event.leakedCount),
    phantomTokenCount: safeNumber(event.phantomTokenCount),
  };
  if (event.fallbackReason !== undefined) sanitized.fallbackReason = safeLabel(event.fallbackReason, 64);
  if (event.tokens) {
    sanitized.tokens = {
      prompt: safeNumber(event.tokens.prompt),
      completion: safeNumber(event.tokens.completion),
      total: safeNumber(event.tokens.total),
    };
  }
  return sanitized;
}

export function logGuardTelemetry(
  logger: FastifyBaseLogger | Logger,
  event: GuardTelemetryEvent,
): void {
  logger.info({ guard: sanitizeTelemetryEvent(event) }, 'pii_guard_request');
}
