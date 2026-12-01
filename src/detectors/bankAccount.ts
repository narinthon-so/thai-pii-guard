import type { DetectedSpan } from '../types.js';
import { detectThaiId } from './thaiId.js';

// Candidate 10-12 digit sequences (2-4 hyphen/space-separated groups or bare 10-12 digits)
const BANK_CANDIDATE_PATTERN =
  /(?<!\d[.,-])(?<!\d)(?:\d{1,7}(?:[- ]\d{1,7}){1,3}|\d{10,12})(?!\d)(?![.,-]\d)/g;

const BEFORE_WINDOW = 60;
const AFTER_WINDOW = 25;

const THAI_BANK_KEYWORDS = [
  'เลขที่บัญชี',
  'เลขบัญชี',
  'บัญชี',
  'โอนเข้า',
  'โอนเงิน',
  'พร้อมเพย์',
  'กสิกร',
  'ไทยพาณิชย์',
  'กรุงเทพ',
  'กรุงไทย',
  'กรุงศรี',
  'ทหารไทย',
  'ทีทีบี',
  'ออมสิน',
  'ธ.ก.ส.',
  'เกียรตินาคิน',
  'ทิสโก้',
  'ซีไอเอ็มบี',
  'ยูโอบี',
] as const;

const EN_BANK_WORD_PATTERN =
  /(?<![a-z])(?:transfer to|promptpay|krungsri|kasikorn|account|kbank|cimb|acct|bank|a\/c|iban|scb|bbl|ktb|bay|ttb|gsb|uob)(?![a-z])/gi;

const THAI_PHONE_KEYWORDS = ['เบอร์', 'โทร', 'ติดต่อ'] as const;

const EN_PHONE_WORD_PATTERN =
  /(?<![a-z])(?:mobile|phone|contact|call|tel)(?![a-z])/gi;

interface KeywordMatch {
  start: number;
  end: number;
}

function findKeywordsInSlice(
  slice: string,
  thaiKeywords: readonly string[],
  enPattern: RegExp,
): KeywordMatch[] {
  const matches: KeywordMatch[] = [];
  const lower = slice.toLowerCase();

  for (const kw of thaiKeywords) {
    let idx = lower.indexOf(kw);
    while (idx !== -1) {
      matches.push({ start: idx, end: idx + kw.length });
      idx = lower.indexOf(kw, idx + kw.length);
    }
  }

  for (const m of slice.matchAll(enPattern)) {
    matches.push({ start: m.index, end: m.index + m[0].length });
  }

  return matches;
}

/**
 * Compute minimum effective distance from any matched keyword to the candidate span.
 * Preceding labels get a slight edge over trailing labels at equal character distance
 * so "โทร 089-123-4567 โอนเข้าบัญชี 123-4-56789-0" binds โทร to 089-123-4567.
 */
function minEffectiveDistance(
  text: string,
  spanStart: number,
  spanEnd: number,
  thaiKeywords: readonly string[],
  enPattern: RegExp,
): number | null {
  const beforeStart = Math.max(0, spanStart - BEFORE_WINDOW);
  let beforeSlice = text.slice(beforeStart, spanStart);
  const lastNewlineBefore = beforeSlice.lastIndexOf('\n');
  if (lastNewlineBefore !== -1) {
    // Keep same-line context; only cross a newline if the current line has no non-whitespace label before the span
    const sameLineBefore = beforeSlice.slice(lastNewlineBefore + 1);
    if (sameLineBefore.trim().length > 0) {
      beforeSlice = sameLineBefore;
    }
  }

  const afterEnd = Math.min(text.length, spanEnd + AFTER_WINDOW);
  let afterSlice = text.slice(spanEnd, afterEnd);
  const firstNewlineAfter = afterSlice.indexOf('\n');
  if (firstNewlineAfter !== -1) {
    // Never let a label on the next line steal a number from the current line
    afterSlice = afterSlice.slice(0, firstNewlineAfter);
  }

  let best: number | null = null;

  for (const m of findKeywordsInSlice(beforeSlice, thaiKeywords, enPattern)) {
    const dist = beforeSlice.length - m.end;
    if (best === null || dist < best) {
      best = dist;
    }
  }

  for (const m of findKeywordsInSlice(afterSlice, thaiKeywords, enPattern)) {
    const dist = m.start + 0.5;
    if (best === null || dist < best) {
      best = dist;
    }
  }

  return best;
}

function hasPlus66Prefix(text: string, spanStart: number): boolean {
  const prefix = text.slice(Math.max(0, spanStart - 4), spanStart);
  return /\+66[- ]?$/.test(prefix) || text[spanStart - 1] === '+';
}

export function detectBankAccount(text: string): DetectedSpan[] {
  const thaiIds = detectThaiId(text);
  const spans: DetectedSpan[] = [];

  for (const match of text.matchAll(BANK_CANDIDATE_PATTERN)) {
    const value = match[0];
    const start = match.index;
    const end = start + value.length;

    const digitCount = value.replace(/[- ]/g, '').length;
    if (digitCount < 10 || digitCount > 12) {
      continue;
    }

    if (hasPlus66Prefix(text, start)) {
      continue;
    }

    if (thaiIds.some((id) => start < id.end && id.start < end)) {
      continue;
    }

    const bankDist = minEffectiveDistance(
      text,
      start,
      end,
      THAI_BANK_KEYWORDS,
      EN_BANK_WORD_PATTERN,
    );
    if (bankDist === null) {
      continue;
    }

    const phoneDist = minEffectiveDistance(
      text,
      start,
      end,
      THAI_PHONE_KEYWORDS,
      EN_PHONE_WORD_PATTERN,
    );
    if (phoneDist !== null && phoneDist < bankDist) {
      continue;
    }

    spans.push({
      type: 'BANK_ACCT',
      value,
      start,
      end,
      confidence: 'high',
      reason: 'bank_account_with_context',
    });
  }

  return spans;
}
