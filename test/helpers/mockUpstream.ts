import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
} from '../../src/types.js';

export type MockFailure = 'timeout' | 'network';

export interface MockStep {
  /** HTTP status to return (default 200). Non-2xx returns an error body. */
  status?: number;
  /** Throw instead of returning a response. */
  fail?: MockFailure;
  /** Reply content for a 200 response (overrides the default mode for this call). */
  reply?: string;
}

export interface MockUpstreamOptions {
  /** Default behaviour when no scripted step applies. `echo` returns the last user message. */
  mode?: 'echo';
  /** Fixed reply content for every unscripted call (e.g. a phantom token or raw PII). */
  reply?: string | ((request: ChatCompletionRequest) => string);
  /** Scripted behaviour by call index (0 = first call). */
  script?: Array<MockStep | undefined>;
}

export interface MockUpstream {
  fetchImpl: typeof fetch;
  /** Parsed JSON request bodies, one per call. */
  capturedBodies: ChatCompletionRequest[];
  /** Raw serialized request bodies — search these for leaked PII. */
  capturedRawBodies: string[];
  /** Request URL + headers per call. */
  capturedRequests: Array<{ url: string; headers: Record<string, string> }>;
}

function lastUserContent(body: ChatCompletionRequest): string {
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const m = body.messages[i];
    if (m && m.role === 'user' && typeof m.content === 'string') return m.content;
  }
  return '';
}

export function buildCompletion(model: string, content: string): ChatCompletionResponse {
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    created: 1_700_000_000,
    model,
    choices: [
      { index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function normalizeHeaders(init: HeadersInit | undefined): Record<string, string> {
  return Object.fromEntries(new Headers(init).entries());
}

export function createMockUpstreamFetch(options: MockUpstreamOptions = {}): MockUpstream {
  const capturedBodies: ChatCompletionRequest[] = [];
  const capturedRawBodies: string[] = [];
  const capturedRequests: MockUpstream['capturedRequests'] = [];
  let call = 0;

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const index = call++;
    const raw = typeof init?.body === 'string' ? init.body : '{}';
    const body = JSON.parse(raw) as ChatCompletionRequest;
    capturedRawBodies.push(raw);
    capturedBodies.push(body);
    capturedRequests.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      headers: normalizeHeaders(init?.headers),
    });

    const step = options.script?.[index];
    if (step?.fail === 'timeout') {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }
    if (step?.fail === 'network') {
      throw new TypeError('fetch failed');
    }
    if (step?.status !== undefined && (step.status < 200 || step.status > 299)) {
      return new Response(JSON.stringify({ error: { message: 'mock upstream error' } }), {
        status: step.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    let content: string;
    if (step?.reply !== undefined) content = step.reply;
    else if (typeof options.reply === 'function') content = options.reply(body);
    else if (typeof options.reply === 'string') content = options.reply;
    else content = `Echo: ${lastUserContent(body)}`;

    return new Response(JSON.stringify(buildCompletion(body.model ?? 'mock-model', content)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  return { fetchImpl, capturedBodies, capturedRawBodies, capturedRequests };
}
