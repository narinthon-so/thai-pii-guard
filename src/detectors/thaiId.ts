import type { DetectedSpan } from '../types.js';

const THAI_ID_PATTERN =
  /(?<!\d[-.])(?<!\d)(?:[1-8]-\d{4}-\d{5}-\d{2}-\d|[1-8] \d{4} \d{5} \d{2} \d|[1-8]\d{12})(?!\d)(?![.-]\d)/g;

/**
 * Validate a 13-digit Thai national ID against DOPA Mod-11 checksum and leading digit rules.
 */
export function isValidThaiIdChecksum(digits: string): boolean {
  if (!/^[1-8]\d{12}$/.test(digits)) {
    return false;
  }

  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(digits[i]) * (13 - i);
  }
  const check = (11 - (sum % 11)) % 10;
  return check === Number(digits[12]);
}

export function detectThaiId(text: string): DetectedSpan[] {
  const spans: DetectedSpan[] = [];

  for (const match of text.matchAll(THAI_ID_PATTERN)) {
    const value = match[0];
    const start = match.index;
    const digits = value.replace(/[- ]/g, '');

    if (!isValidThaiIdChecksum(digits)) {
      continue;
    }

    spans.push({
      type: 'THAI_ID',
      value,
      start,
      end: start + value.length,
      confidence: 'high',
      reason:
        value.length === 13
          ? 'bare_13_digit_mod11_checksum'
          : 'formatted_13_digit_mod11_checksum',
    });
  }

  return spans;
}
