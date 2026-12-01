import Fastify, { type FastifyInstance } from 'fastify';
import type { DestinationStream } from 'pino';
import { z } from 'zod';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import {
  ENTITY_TYPES,
  type ChatCompletionRequest,
  type ChatCompletionResponse,
  type EntityType,
  type GuardTelemetryEvent,
  type MaskSession,
  type OutputCheckResult,
  type ProxyConfig,
} from './types.js';
import { loadConfig } from './config.js';
import { buildLoggerOptions, createLogger, logGuardTelemetry } from './telemetry.js';
import { callUpstreamWithFallback, UpstreamError } from './upstream.js';
import { createMaskSession } from './masker.js';
import { checkOutput } from './outputCheck.js';

export const APP_VERSION = '0.1.0';

export interface BuildAppOptions {
  config?: Partial<ProxyConfig>;
  fetchImpl?: typeof fetch;
  logDestination?: DestinationStream;
  createMaskSession?: () => MaskSession;
  checkOutput?: (text: string, issuedPlaceholders: ReadonlySet<string>) => OutputCheckResult;
}

const messageSchema = z.looseObject({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.string().nullable(),
  name: z.string().optional(),
});

const chatCompletionBodySchema = z.looseObject({
  model: z.string().optional(),
  messages: z.array(messageSchema).min(1),
  user: z.string().optional(),
  temperature: z.number().optional(),
  max_tokens: z.number().optional(),
  stream: z.boolean().optional(),
});

interface ErrorBody {
  error: { message: string; type: string; code: string };
}

function errorBody(message: string, type: string, code: string): ErrorBody {
  return { error: { message, type, code } };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function definedOnly<T extends object>(obj: T | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(obj ?? {}).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

function aggregateOutputCheck(results: OutputCheckResult[]): OutputCheckResult {
  const leakedSpans = results.flatMap((r) => r.leakedSpans);
  const phantomTokens = Array.from(new Set(results.flatMap((r) => r.phantomTokens)));
  const status: OutputCheckResult['status'] =
    leakedSpans.length > 0 && phantomTokens.length > 0
      ? 'both'
      : leakedSpans.length > 0
        ? 'leaked_pii'
        : phantomTokens.length > 0
          ? 'phantom_token'
          : 'pass';
  return {
    passed: results.every((r) => r.passed) && status === 'pass',
    leakedSpans,
    phantomTokens,
    status,
  };
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const config: ProxyConfig = { ...loadConfig(), ...definedOnly(options.config) };
  const newSession = options.createMaskSession ?? createMaskSession;
  const runOutputCheck = options.checkOutput ?? checkOutput;

  const app = Fastify(
    options.logDestination
      ? {
          loggerInstance: createLogger(config.logLevel, false, options.logDestination),
        }
      : { logger: buildLoggerOptions(config.logLevel, config.prettyLogs) },
  ) as unknown as FastifyInstance;

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Never hand the raw error to the logger: JSON parse / validation messages can echo body fragments.
  app.setErrorHandler((err: { statusCode?: number; code?: string; validation?: unknown }, request, reply) => {
    const statusCode =
      typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
    request.log.warn({ errCode: err.code, statusCode }, 'request_error');
    if (err.validation) {
      return reply
        .status(400)
        .send(errorBody('Invalid request body', 'invalid_request_error', 'invalid_request'));
    }
    if (statusCode < 500) {
      return reply
        .status(statusCode)
        .send(errorBody('Invalid request', 'invalid_request_error', 'invalid_request'));
    }
    return reply
      .status(500)
      .send(errorBody('Internal server error', 'internal_error', 'internal_error'));
  });

  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get('/health', async () => ({ status: 'ok', version: APP_VERSION }));

  typed.post(
    '/v1/chat/completions',
    { schema: { body: chatCompletionBodySchema } },
    async (request, reply) => {
      const body = request.body;
      if (body.stream === true) {
        return reply
          .status(400)
          .send(
            errorBody(
              'Streaming (stream: true) is not supported by thai-pii-guard',
              'invalid_request_error',
              'streaming_not_supported',
            ),
          );
      }

      const totalStart = performance.now();
      const session = newSession();

      const maskStart = performance.now();
      const maskedMessages = body.messages.map((m) => ({
        ...m,
        ...(typeof m.content === 'string' ? { content: session.mask(m.content).masked } : {}),
        ...(typeof m.name === 'string' ? { name: session.mask(m.name).masked } : {}),
      }));
      const maskedUser =
        typeof body.user === 'string' ? session.mask(body.user).masked : body.user;
      const maskMs = round2(performance.now() - maskStart);

      const entities: Partial<Record<EntityType, number>> = {};
      let totalEntitiesMasked = 0;
      for (const type of ENTITY_TYPES) {
        const count = session.entityCounts[type] ?? 0;
        if (count > 0) {
          entities[type] = count;
          totalEntitiesMasked += count;
        }
      }

      const modelRequested = body.model || config.primaryModel;
      const payload = {
        ...body,
        messages: maskedMessages,
        ...(maskedUser !== undefined ? { user: maskedUser } : {}),
      } as ChatCompletionRequest;

      let upstream;
      try {
        upstream = await callUpstreamWithFallback(payload, {
          baseUrl: config.upstreamBaseUrl,
          apiKey: config.upstreamApiKey,
          primaryModel: config.primaryModel,
          fallbackModel: config.fallbackModel,
          timeoutMs: config.upstreamTimeoutMs,
          fetchImpl: options.fetchImpl,
        });
      } catch (err) {
        if (err instanceof UpstreamError) {
          request.log.warn(
            { upstream: { code: err.code, status: err.status, attempts: err.attempts } },
            'pii_guard_upstream_error',
          );
          if (err.code === 'TIMEOUT') {
            return reply
              .status(504)
              .send(errorBody('Upstream request timed out', 'upstream_error', 'upstream_timeout'));
          }
          if (err.code === 'UPSTREAM_ERROR' && err.status !== undefined && err.status >= 400 && err.status < 500) {
            return reply
              .status(err.status)
              .send(errorBody(`Upstream rejected the request (HTTP ${err.status})`, 'upstream_error', 'upstream_rejected'));
          }
          return reply
            .status(502)
            .send(
              errorBody(
                'Upstream request failed',
                'upstream_error',
                err.code === 'NETWORK_ERROR' ? 'upstream_network_error' : 'upstream_error',
              ),
            );
        }
        throw err;
      }

      const response: ChatCompletionResponse = upstream.response;

      // Output guard runs on the pre-restoration reply (placeholders still in place).
      const checks: OutputCheckResult[] = [];
      for (const choice of response.choices) {
        const content = choice.message?.content;
        if (typeof content === 'string') {
          checks.push(runOutputCheck(content, session.issuedPlaceholders()));
        }
      }
      const outputCheck = aggregateOutputCheck(checks);

      const usage = response.usage;
      const event: GuardTelemetryEvent = {
        reqId: request.id,
        modelRequested,
        modelUsed: upstream.modelUsed,
        fallbackUsed: upstream.fallbackUsed,
        ...(upstream.fallbackReason !== undefined ? { fallbackReason: upstream.fallbackReason } : {}),
        entities,
        totalEntitiesMasked,
        maskMs,
        upstreamMs: round2(upstream.upstreamMs),
        totalMs: round2(performance.now() - totalStart),
        ...(usage
          ? {
              tokens: {
                prompt: usage.prompt_tokens,
                completion: usage.completion_tokens,
                total: usage.total_tokens,
              },
            }
          : {}),
        outputCheck: outputCheck.status,
        leakedCount: outputCheck.leakedSpans.length,
        phantomTokenCount: outputCheck.phantomTokens.length,
      };

      reply.header('x-pii-guard-entities', String(totalEntitiesMasked));
      reply.header('x-pii-guard-fallback', upstream.fallbackUsed ? 'true' : 'false');
      reply.header('x-pii-guard-output-check', outputCheck.status);

      if (!outputCheck.passed && config.outputGuardMode === 'block') {
        logGuardTelemetry(request.log, event);
        return reply
          .status(502)
          .send(
            errorBody(
              'Upstream response failed PII output guard',
              'output_guard_error',
              outputCheck.status,
            ),
          );
      }

      const restored: ChatCompletionResponse = {
        ...response,
        choices: response.choices.map((choice) =>
          typeof choice.message?.content === 'string'
            ? {
                ...choice,
                message: { ...choice.message, content: session.restore(choice.message.content) },
              }
            : choice,
        ),
      };

      logGuardTelemetry(request.log, event);
      return reply.status(200).send(restored);
    },
  );

  return app;
}
