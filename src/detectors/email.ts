import type { DetectedSpan } from '../types.js';

// Disjoint character classes guarantee linear-time O(n) matching (no ReDoS backtracking).
const EMAIL_PATTERN =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9]+(?:[._%+-][A-Za-z0-9]+)*@(?:[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\.)+[A-Za-z]{2,}(?![A-Za-z0-9-])/g;

export function detectEmail(text: string): DetectedSpan[] {
  const spans: DetectedSpan[] = [];

  for (const match of text.matchAll(EMAIL_PATTERN)) {
    const value = match[0];
    const start = match.index;
    spans.push({
      type: 'EMAIL',
      value,
      start,
      end: start + value.length,
      confidence: 'high',
      reason: 'standard_email_format',
    });
  }

  return spans;
}
