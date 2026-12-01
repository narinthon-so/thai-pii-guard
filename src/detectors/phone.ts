import type { DetectedSpan } from '../types.js';

const PHONE_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  confidence: DetectedSpan['confidence'];
  reason: string;
}> = [
  {
    // International +66 (formatted or bare) and 66 with separators
    pattern:
      /(?<!\d[.,])(?<!\d)(?:\+66[- ]?(?:[689]\d(?:[- ]?\d{3}[- ]?\d{4}|[- ]?\d{7})|2(?:[- ]?\d{3}[- ]?\d{4}|[- ]?\d{7})|[3457]\d(?:[- ]?\d{3}[- ]?\d{3}|[- ]?\d{6}))|66[- ](?:[689]\d(?:[- ]\d{3}[- ]\d{4}|[- ]\d{7})|2(?:[- ]\d{3}[- ]\d{4}|[- ]\d{7})|[3457]\d(?:[- ]\d{3}[- ]\d{3}|[- ]\d{6})))(?!\d)(?![.,]\d)/g,
    confidence: 'high',
    reason: 'thai_international_phone',
  },
  {
    // Domestic mobile (06x, 08x, 09x -> 10 digits)
    pattern:
      /(?<!\d[.,])(?<!\d)(?:0[689]\d[- ]\d{3}[- ]\d{4}|0[689][- ]\d{4}[- ]\d{4}|0[689]\d[- ]\d{7}|0[689]\d{8})(?!\d)(?![.,]\d)/g,
    confidence: 'high',
    reason: 'thai_mobile_phone',
  },
  {
    // Domestic Bangkok (02 -> 9 digits) & regional (03x/04x/05x/07x -> 9 digits)
    pattern:
      /(?<!\d[.,])(?<!\d)(?:02[- ]\d{3}[- ]\d{4}|02[- ]\d{7}|02\d{7}|0[3457]\d[- ]\d{3}[- ]\d{3}|0[3457]\d[- ]\d{6}|0[3457]\d{7})(?!\d)(?![.,]\d)/g,
    confidence: 'high',
    reason: 'thai_landline_phone',
  },
];

export function detectPhone(text: string): DetectedSpan[] {
  const spans: DetectedSpan[] = [];

  for (const { pattern, confidence, reason } of PHONE_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const value = match[0];
      const start = match.index;
      spans.push({
        type: 'PHONE',
        value,
        start,
        end: start + value.length,
        confidence,
        reason,
      });
    }
  }

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  return spans;
}
