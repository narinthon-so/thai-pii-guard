import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  UpstreamCallOptions,
  UpstreamResult,
} from './types.js';

export type UpstreamErrorCode = 'TIMEOUT' | 'UPSTREAM_ERROR' | 'NETWORK_ERROR';

export interface UpstreamAttempt {
  model: string;
  reason: string;
}

/**
 * Raised when the upstream call (including any fallback attempt) fails.
 * Messages and attempt reasons are short machine codes only — never prompt or body text.
 */
export class UpstreamError extends Error {
  readonly status?: number;
  readonly code: UpstreamErrorCode;
  readonly attempts: UpstreamAttempt[];

  constructor(init: {
    code: UpstreamErrorCode;
    status?: number;
    attempts: UpstreamAttempt[];
  }) {
    super(
      `Upstream request failed (${init.code}): ${init.attempts
        .map((a) => `${a.model}=${a.reason}`)
        .join(', ')}`,
    );
    this.name = 'UpstreamError';
    this.code = init.code;
    if (init.status !== undefined) this.status = init.status;
    this.attempts = init.attempts;
  }
}

interface AttemptFailure {
  code: UpstreamErrorCode;
  status?: number;
  reason: string;
  fallbackEligible: boolean;
}

type AttemptOutcome =
  | { ok: true; response: ChatCompletionResponse }
  | { ok: false; failure: AttemptFailure };

function isAbortLike(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const name = (err as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

function failureFromError(err: unknown): AttemptFailure {
  if (isAbortLike(err)) {
    return { code: 'TIMEOUT', reason: 'timeout', fallbackEligible: true };
  }
  return { code: 'NETWORK_ERROR', reason: 'network_error', fallbackEligible: true };
}

async function attemptModel(
  model: string,
  payload: ChatCompletionRequest,
  options: UpstreamCallOptions,
  fetchImpl: typeof fetch,
): Promise<AttemptOutcome> {
  const url = `${options.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...payload, model }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });

    if (!res.ok) {
      // Drain without reading: error bodies may echo prompt text.
      await res.body?.cancel().catch(() => undefined);
      const eligible = res.status === 429 || (res.status >= 500 && res.status <= 599);
      return {
        ok: false,
        failure: {
          code: 'UPSTREAM_ERROR',
          status: res.status,
          reason: `http_${res.status}`,
          fallbackEligible: eligible,
        },
      };
    }

    let response: ChatCompletionResponse;
    try {
      response = (await res.json()) as ChatCompletionResponse;
    } catch (err) {
      if (isAbortLike(err)) return { ok: false, failure: failureFromError(err) };
      return {
        ok: false,
        failure: {
          code: 'UPSTREAM_ERROR',
          status: 502,
          reason: 'invalid_response',
          fallbackEligible: true,
        },
      };
    }
    if (typeof response !== 'object' || response === null || !Array.isArray(response.choices)) {
      return {
        ok: false,
        failure: {
          code: 'UPSTREAM_ERROR',
          status: 502,
          reason: 'invalid_response',
          fallbackEligible: true,
        },
      };
    }
    return { ok: true, response };
  } catch (err) {
    return { ok: false, failure: failureFromError(err) };
  }
}

export async function callUpstreamWithFallback(
  payload: ChatCompletionRequest,
  options: UpstreamCallOptions,
): Promise<UpstreamResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const primary = payload.model || options.primaryModel;
  const fallback =
    options.fallbackModel && options.fallbackModel !== primary
      ? options.fallbackModel
      : undefined;
  const started = performance.now();
  const attempts: UpstreamAttempt[] = [];

  const first = await attemptModel(primary, payload, options, fetchImpl);
  if (first.ok) {
    return {
      response: first.response,
      modelUsed: primary,
      fallbackUsed: false,
      upstreamMs: performance.now() - started,
    };
  }

  attempts.push({ model: primary, reason: first.failure.reason });
  if (!fallback || !first.failure.fallbackEligible) {
    throw new UpstreamError({ ...first.failure, attempts });
  }

  const second = await attemptModel(fallback, payload, options, fetchImpl);
  if (second.ok) {
    return {
      response: second.response,
      modelUsed: fallback,
      fallbackUsed: true,
      fallbackReason: first.failure.reason,
      upstreamMs: performance.now() - started,
    };
  }

  attempts.push({ model: fallback, reason: second.failure.reason });
  throw new UpstreamError({ ...second.failure, attempts });
}
