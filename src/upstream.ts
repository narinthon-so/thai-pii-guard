import type {
  ChatCompletionRequest,
  UpstreamCallOptions,
  UpstreamResult,
} from './types.js';

export async function callUpstreamWithFallback(
  _payload: ChatCompletionRequest,
  _options: UpstreamCallOptions,
): Promise<UpstreamResult> {
  throw new Error('Not implemented yet');
}
