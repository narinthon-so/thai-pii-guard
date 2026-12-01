import type { OutputCheckResult } from './types.js';

export function checkOutput(
  _text: string,
  _issuedPlaceholders: ReadonlySet<string>,
): OutputCheckResult {
  return {
    passed: true,
    leakedSpans: [],
    phantomTokens: [],
    status: 'pass',
  };
}
