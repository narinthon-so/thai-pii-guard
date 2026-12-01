import type { DetectedSpan } from '../types.js';

const HYPHENATED_LASER_PATTERN =
  /(?<![A-Za-z0-9])[A-Z]{2}\d-\d{7}-\d{2}(?![A-Za-z0-9])/g;

const BARE_LASER_PATTERN =
  /(?<![A-Za-z0-9])[A-Z]{2}\d{10}(?![A-Za-z0-9])/g;

const LASER_CONTEXT_WINDOW = 40;

const LASER_CONTEXT_KEYWORDS = [
  'หลังบัตร',
  'เลเซอร์',
  'บัตรประชาชน',
  'laser code',
  'laser id',
  'laser',
] as const;

function hasLaserContext(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - LASER_CONTEXT_WINDOW), start);
  const after = text.slice(end, Math.min(text.length, end + LASER_CONTEXT_WINDOW));
  const combined = `${before} ${after}`.toLowerCase();

  return LASER_CONTEXT_KEYWORDS.some((kw) => combined.includes(kw));
}

export function detectLaserCode(text: string): DetectedSpan[] {
  const spans: DetectedSpan[] = [];

  for (const match of text.matchAll(HYPHENATED_LASER_PATTERN)) {
    const value = match[0];
    const start = match.index;
    spans.push({
      type: 'THAI_LASER_CODE',
      value,
      start,
      end: start + value.length,
      confidence: 'high',
      reason: 'hyphenated_laser_code',
    });
  }

  for (const match of text.matchAll(BARE_LASER_PATTERN)) {
    const value = match[0];
    const start = match.index;
    const end = start + value.length;

    if (!hasLaserContext(text, start, end)) {
      continue;
    }

    spans.push({
      type: 'THAI_LASER_CODE',
      value,
      start,
      end,
      confidence: 'medium',
      reason: 'bare_laser_code_with_context',
    });
  }

  spans.sort((a, b) => a.start - b.start);
  return spans;
}
