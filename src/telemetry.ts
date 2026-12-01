import pino, { type Logger, type LoggerOptions } from 'pino';
import type { FastifyBaseLogger } from 'fastify';
import type { GuardTelemetryEvent } from './types.js';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.body',
  'res.body',
  'messages',
  'content',
  'raw',
  'prompt',
  '*.authorization',
];

export function buildLoggerOptions(level = 'info', pretty = false): LoggerOptions {
  return {
    level,
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    ...(pretty ? { transport: { target: 'pino-pretty' } } : {}),
  };
}

export function createLogger(
  level = 'info',
  pretty = false,
  destination?: pino.DestinationStream,
): Logger {
  const opts = buildLoggerOptions(level, pretty);
  return destination ? pino(opts, destination) : pino(opts);
}

export function logGuardTelemetry(
  logger: FastifyBaseLogger | Logger,
  event: GuardTelemetryEvent,
): void {
  logger.info({ guard: event }, 'pii_guard_request');
}
