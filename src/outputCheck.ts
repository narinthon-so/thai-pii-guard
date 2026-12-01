import { detectPii } from './detectors/index.js';
import { PLACEHOLDER_TOKEN_PATTERN } from './masker.js';
import type { OutputCheckResult } from './types.js';

export function checkOutput(
  text: string,
  issuedPlaceholders: ReadonlySet<string>,
): OutputCheckResult {
  const leakedSpans = detectPii(text);

  const phantomSet = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER_TOKEN_PATTERN)) {
    const token = match[0];
    if (!issuedPlaceholders.has(token)) {
      phantomSet.add(token);
    }
  }
  const phantomTokens = Array.from(phantomSet);

  const hasLeaked = leakedSpans.length > 0;
  const hasPhantom = phantomTokens.length > 0;

  let status: OutputCheckResult['status'] = 'pass';
  if (hasLeaked && hasPhantom) {
    status = 'both';
  } else if (hasLeaked) {
    status = 'leaked_pii';
  } else if (hasPhantom) {
    status = 'phantom_token';
  }

  return {
    passed: status === 'pass',
    leakedSpans,
    phantomTokens,
    status,
  };
}
