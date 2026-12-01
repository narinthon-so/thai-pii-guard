import { describe, expect, it } from 'vitest';
import { callUpstreamWithFallback, UpstreamError } from '../src/upstream.js';
import type { ChatCompletionRequest, UpstreamCallOptions } from '../src/types.js';
import { createMockUpstreamFetch, type MockUpstreamOptions } from './helpers/mockUpstream.js';

const payload: ChatCompletionRequest = {
  messages: [{ role: 'user', content: 'hello' }],
};

function setup(mock: MockUpstreamOptions, overrides: Partial<UpstreamCallOptions> = {}) {
  const upstream = createMockUpstreamFetch(mock);
  const options: UpstreamCallOptions = {
    baseUrl: 'https://upstream.test/v1/',
    apiKey: 'sk-secret',
    primaryModel: 'primary-model',
    fallbackModel: 'fallback-model',
    timeoutMs: 1000,
    fetchImpl: upstream.fetchImpl,
    ...overrides,
  };
  return { upstream, options };
}

describe('callUpstreamWithFallback', () => {
  it('returns the primary response and builds URL + headers', async () => {
    const { upstream, options } = setup({});
    const result = await callUpstreamWithFallback(payload, options);

    expect(result.fallbackUsed).toBe(false);
    expect(result.modelUsed).toBe('primary-model');
    expect(result.fallbackReason).toBeUndefined();
    expect(result.response.choices[0]?.message.content).toBe('Echo: hello');
    expect(upstream.capturedRequests).toHaveLength(1);
    expect(upstream.capturedRequests[0]?.url).toBe('https://upstream.test/v1/chat/completions');
    expect(upstream.capturedRequests[0]?.headers['authorization']).toBe('Bearer sk-secret');
    expect(upstream.capturedRequests[0]?.headers['content-type']).toBe('application/json');
    expect(upstream.capturedBodies[0]?.model).toBe('primary-model');
  });

  it('omits Authorization when apiKey is empty', async () => {
    const { upstream, options } = setup({}, { apiKey: '' });
    await callUpstreamWithFallback(payload, options);
    expect(upstream.capturedRequests[0]?.headers['authorization']).toBeUndefined();
  });

  it('prefers payload.model over the configured primary model', async () => {
    const { upstream, options } = setup({});
    const result = await callUpstreamWithFallback({ ...payload, model: 'custom' }, options);
    expect(result.modelUsed).toBe('custom');
    expect(upstream.capturedBodies[0]?.model).toBe('custom');
  });

  it('falls back on timeout', async () => {
    const { upstream, options } = setup({ script: [{ fail: 'timeout' }] });
    const result = await callUpstreamWithFallback(payload, options);
    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe('timeout');
    expect(result.modelUsed).toBe('fallback-model');
    expect(upstream.capturedBodies.map((b) => b.model)).toEqual(['primary-model', 'fallback-model']);
  });

  it('falls back on network error', async () => {
    const { options } = setup({ script: [{ fail: 'network' }] });
    const result = await callUpstreamWithFallback(payload, options);
    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe('network_error');
  });

  it('falls back on 429', async () => {
    const { options } = setup({ script: [{ status: 429 }] });
    const result = await callUpstreamWithFallback(payload, options);
    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe('http_429');
  });

  it('falls back on 503', async () => {
    const { options } = setup({ script: [{ status: 503 }] });
    const result = await callUpstreamWithFallback(payload, options);
    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe('http_503');
    expect(result.modelUsed).toBe('fallback-model');
  });

  it.each([400, 401, 403, 404])('does not fall back on %i', async (status) => {
    const { upstream, options } = setup({ script: [{ status }] });
    const err = await callUpstreamWithFallback(payload, options).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    const upstreamErr = err as UpstreamError;
    expect(upstreamErr.status).toBe(status);
    expect(upstreamErr.code).toBe('UPSTREAM_ERROR');
    expect(upstreamErr.attempts).toEqual([{ model: 'primary-model', reason: `http_${status}` }]);
    expect(upstream.capturedBodies).toHaveLength(1);
  });

  it('does not fall back when no fallback model is configured', async () => {
    const { upstream, options } = setup({ script: [{ status: 503 }] }, { fallbackModel: undefined });
    await expect(callUpstreamWithFallback(payload, options)).rejects.toBeInstanceOf(UpstreamError);
    expect(upstream.capturedBodies).toHaveLength(1);
  });

  it('does not fall back when fallback equals the primary model', async () => {
    const { upstream, options } = setup(
      { script: [{ status: 503 }] },
      { fallbackModel: 'primary-model' },
    );
    await expect(callUpstreamWithFallback(payload, options)).rejects.toBeInstanceOf(UpstreamError);
    expect(upstream.capturedBodies).toHaveLength(1);
  });

  it('throws UpstreamError with both attempt reasons when both fail', async () => {
    const { options } = setup({ script: [{ fail: 'timeout' }, { status: 502 }] });
    const err = (await callUpstreamWithFallback(payload, options).catch((e: unknown) => e)) as UpstreamError;
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.code).toBe('UPSTREAM_ERROR');
    expect(err.status).toBe(502);
    expect(err.attempts).toEqual([
      { model: 'primary-model', reason: 'timeout' },
      { model: 'fallback-model', reason: 'http_502' },
    ]);
  });

  it('reports TIMEOUT when the final attempt times out', async () => {
    const { options } = setup({ script: [{ status: 500 }, { fail: 'timeout' }] });
    const err = (await callUpstreamWithFallback(payload, options).catch((e: unknown) => e)) as UpstreamError;
    expect(err.code).toBe('TIMEOUT');
  });

  it('never includes prompt text in errors', async () => {
    const secret = 'SECRET-PROMPT-0812345678';
    const { options } = setup({ script: [{ status: 500 }, { status: 500 }] });
    const err = (await callUpstreamWithFallback(
      { messages: [{ role: 'user', content: secret }] },
      options,
    ).catch((e: unknown) => e)) as UpstreamError;
    expect(JSON.stringify({ m: err.message, a: err.attempts })).not.toContain(secret);
  });

  it('aborts a hanging upstream via the real timeout signal', async () => {
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    const err = (await callUpstreamWithFallback(payload, {
      baseUrl: 'https://upstream.test/v1',
      apiKey: '',
      primaryModel: 'p',
      timeoutMs: 20,
      fetchImpl: hanging,
    }).catch((e: unknown) => e)) as UpstreamError;
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.code).toBe('TIMEOUT');
  });
});
