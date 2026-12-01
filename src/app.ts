import Fastify, { type FastifyInstance } from 'fastify';
import type { DestinationStream } from 'pino';
import type { ProxyConfig } from './types.js';
import { loadConfig } from './config.js';
import { buildLoggerOptions } from './telemetry.js';

export interface BuildAppOptions {
  config?: Partial<ProxyConfig>;
  fetchImpl?: typeof fetch;
  logDestination?: DestinationStream;
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const config: ProxyConfig = { ...loadConfig(), ...options.config };
  const loggerOpts = buildLoggerOptions(config.logLevel, config.prettyLogs);
  const app = Fastify({
    logger: options.logDestination
      ? { ...loggerOpts, stream: options.logDestination }
      : loggerOpts,
  });

  app.get('/health', async () => ({ status: 'ok' }));

  return app;
}
