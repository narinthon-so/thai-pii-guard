import { describe, expect, it } from 'vitest';
import { checkOutput } from '../src/outputCheck.js';

describe('checkOutput', () => {
  it('passes when output contains only issued placeholders and no raw PII', () => {
    const issued = new Set(['<THAI_ID_1>', '<PHONE_1>']);
    const result = checkOutput(
      'ยืนยันข้อมูลของท่าน <THAI_ID_1> และเบอร์ <PHONE_1> เรียบร้อยครับ',
      issued,
    );
    expect(result).toEqual({
      passed: true,
      leakedSpans: [],
      phantomTokens: [],
      status: 'pass',
    });
  });

  it('flags leaked_pii when raw PII appears in pre-restoration output', () => {
    const issued = new Set(['<PHONE_1>']);
    const result = checkOutput(
      'ติดต่อ <PHONE_1> หรืออีเมล admin@juzmatch.com โทร 089-123-4567',
      issued,
    );
    expect(result.passed).toBe(false);
    expect(result.status).toBe('leaked_pii');
    expect(result.phantomTokens).toEqual([]);
    expect(result.leakedSpans.map((s) => [s.type, s.value])).toEqual([
      ['EMAIL', 'admin@juzmatch.com'],
      ['PHONE', '089-123-4567'],
    ]);
  });

  it('flags phantom_token and deduplicates unknown placeholder tokens', () => {
    const issued = new Set(['<PHONE_1>']);
    const result = checkOutput(
      'ส่งไปยัง <PHONE_2> และ <EMAIL_1> รวมถึง <PHONE_2> อีกครั้ง',
      issued,
    );
    expect(result.passed).toBe(false);
    expect(result.status).toBe('phantom_token');
    expect(result.leakedSpans).toEqual([]);
    expect(result.phantomTokens).toEqual(['<PHONE_2>', '<EMAIL_1>']);
  });

  it('flags both when output contains leaked PII and phantom tokens', () => {
    const issued = new Set(['<THAI_ID_1>']);
    const result = checkOutput(
      'คุณ <THAI_ID_1> โอนไปที่บัญชี กสิกร 123-4-56789-0 หรือ <BANK_ACCT_2>',
      issued,
    );
    expect(result.passed).toBe(false);
    expect(result.status).toBe('both');
    expect(result.leakedSpans.map((s) => [s.type, s.value])).toEqual([
      ['BANK_ACCT', '123-4-56789-0'],
    ]);
    expect(result.phantomTokens).toEqual(['<BANK_ACCT_2>']);
  });
});
