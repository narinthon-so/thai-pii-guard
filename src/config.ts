import type { ProxyConfig } from './types.js';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ProxyConfig {
  const mode = env.OUTPUT_GUARD_MODE === 'block' ? 'block' : 'flag';
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? '0.0.0.0',
    upstreamBaseUrl: (env.UPSTREAM_BASE_URL ?? 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
    upstreamApiKey: env.UPSTREAM_API_KEY ?? '',
    primaryModel: env.PRIMARY_MODEL ?? 'openai/gpt-4o-mini',
    fallbackModel: env.FALLBACK_MODEL || undefined,
    upstreamTimeoutMs: Number(env.UPSTREAM_TIMEOUT_MS ?? 15000),
    outputGuardMode: mode,
    logLevel: env.LOG_LEVEL ?? 'info',
    prettyLogs: env.PRETTY_LOGS === 'true',
  };
}
