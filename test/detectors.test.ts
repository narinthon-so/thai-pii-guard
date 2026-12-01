import { describe, expect, it } from 'vitest';
import {
  detectBankAccount,
  detectEmail,
  detectLaserCode,
  detectPhone,
  detectPii,
  detectThaiId,
  isValidThaiIdChecksum,
} from '../src/detectors/index.js';

describe('detectThaiId & isValidThaiIdChecksum', () => {
  it('validates Mod-11 checksums and rejects leading 0 or 9', () => {
    expect(isValidThaiIdChecksum('1100701234561')).toBe(true);
    expect(isValidThaiIdChecksum('3100100000014')).toBe(true);
    expect(isValidThaiIdChecksum('8000000000090')).toBe(true);

    // Invalid checksum
    expect(isValidThaiIdChecksum('1100701234562')).toBe(false);
    // Leading 0 and 9 even with mathematically matching Mod-11 check digit
    expect(isValidThaiIdChecksum('0100701234562')).toBe(false);
    expect(isValidThaiIdChecksum('9100701234566')).toBe(false);
    // Non-13 digits
    expect(isValidThaiIdChecksum('110070123456')).toBe(false);
    expect(isValidThaiIdChecksum('11007012345619')).toBe(false);
  });

  it('detects bare, hyphenated, and space-separated Thai IDs', () => {
    const text =
      'บัตร 1-1007-01234-56-1 และ 3 1001 00000 01 4 และแบบติดกัน 8000000000090';
    const spans = detectThaiId(text);
    expect(spans).toHaveLength(3);
    expect(spans.map((s) => s.value)).toEqual([
      '1-1007-01234-56-1',
      '3 1001 00000 01 4',
      '8000000000090',
    ]);
    expect(spans.every((s) => s.type === 'THAI_ID' && s.confidence === 'high')).toBe(true);
  });

  it('does not match 13-digit order IDs with bad checksum, leading 0/9, or 14+ digit numbers', () => {
    const text =
      'Order 1234567890123, bad 1100701234562, zero 0100701234562, nine 9100701234566, fourteen 11007012345619, prefix 91100701234561';
    expect(detectThaiId(text)).toEqual([]);
  });
});

describe('detectLaserCode', () => {
  it('detects hyphenated laser codes with high confidence', () => {
    const spans = detectLaserCode('Laser: ME0-1234567-89 and JT1-0001234-56.');
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({
      type: 'THAI_LASER_CODE',
      value: 'ME0-1234567-89',
      confidence: 'high',
    });
    expect(spans[1]).toMatchObject({
      type: 'THAI_LASER_CODE',
      value: 'JT1-0001234-56',
      confidence: 'high',
    });
  });

  it('detects unhyphenated laser codes only with nearby context keywords', () => {
    expect(detectLaserCode('รหัสหลังบัตร ME0123456789 ครับ')).toMatchObject([
      {
        type: 'THAI_LASER_CODE',
        value: 'ME0123456789',
        confidence: 'medium',
      },
    ]);

    expect(detectLaserCode('JT1000123456 (Laser ID)')).toMatchObject([
      {
        type: 'THAI_LASER_CODE',
        value: 'JT1000123456',
        confidence: 'medium',
      },
    ]);

    expect(detectLaserCode('เลเซอร์ ME0123456789')).toHaveLength(1);
    expect(detectLaserCode('รหัสอ้างอิง ME0123456789 ไม่มีบริบท')).toEqual([]);
  });

  it('respects alphanumeric boundaries so longer codes do not partially match', () => {
    expect(detectLaserCode('หลังบัตร AME0-1234567-89 and ME0-1234567-890')).toEqual([]);
    expect(detectLaserCode('laser code XME0123456789 and ME01234567891')).toEqual([]);
  });
});

describe('detectPhone', () => {
  it('detects Thai mobile, Bangkok/regional landlines, and +66/66 numbers', () => {
    const text =
      'มือถือ 089-123-4567, 0612345678, 095 111 2222, บ้าน 02-123-4567, เชียงใหม่ 053-123-456, ตปท +66 89 123 4567, +66-81-234-5678, 66 2 123 4567';
    const spans = detectPhone(text);
    expect(spans.map((s) => s.value)).toEqual([
      '089-123-4567',
      '0612345678',
      '095 111 2222',
      '02-123-4567',
      '053-123-456',
      '+66 89 123 4567',
      '+66-81-234-5678',
      '66 2 123 4567',
    ]);
    expect(spans.every((s) => s.type === 'PHONE')).toBe(true);
  });

  it('does not match dates, amounts, bare non-phone numbers, or 11+ digit numbers', () => {
    const text =
      'วันที่ 02/12/2026 ยอด 0891234567.50 เลข 1234567890 และ 6623456789 และ 08912345678';
    expect(detectPhone(text)).toEqual([]);
  });
});

describe('detectBankAccount', () => {
  it('detects formatted and bare 10-12 digit accounts with Thai or English bank context', () => {
    const samples = [
      'โอนเข้าบัญชี กสิกร 123-4-56789-0',
      'SCB account: 123-456-7890',
      'เลขที่บัญชี กรุงไทย 1234567890',
      'Transfer to KBank 123456789012',
      '123-4-56789-0 (บัญชี ออมสิน)',
      'PromptPay 089-1-23456-7',
    ];
    for (const sample of samples) {
      const spans = detectBankAccount(sample);
      expect(spans, `expected bank account in "${sample}"`).toHaveLength(1);
      expect(spans[0]?.type).toBe('BANK_ACCT');
    }
  });

  it('rejects bare numbers without bank context', () => {
    expect(detectBankAccount('รหัสสินค้า 1234567890 และ 123-4-56789-0')).toEqual([]);
    // "bay" inside "maybe" must not count as bank keyword
    expect(detectBankAccount('maybe 1234567890 tomorrow')).toEqual([]);
  });

  it('rejects numbers prefixed by +66, Thai IDs, or closer phone keywords', () => {
    expect(detectBankAccount('โอนเข้าบัญชี +66 89 1234 5678')).toEqual([]);
    expect(detectBankAccount('บัญชี บัตรประชาชน 1100701234561')).toEqual([]);

    const mixed = 'โทร 089-123-4567 โอนเข้าบัญชี กสิกร 123-4-56789-0';
    const bankSpans = detectBankAccount(mixed);
    expect(bankSpans.map((s) => s.value)).toEqual(['123-4-56789-0']);
  });
});

describe('detectEmail', () => {
  it('detects standard emails, +tags, subdomains, and .co.th TLDs', () => {
    const text =
      'ติดต่อ somchai.k+vip_1@mail.company.co.th. หรือ support@juzmatch.com, (ops-team@sub.example.org)';
    const spans = detectEmail(text);
    expect(spans.map((s) => s.value)).toEqual([
      'somchai.k+vip_1@mail.company.co.th',
      'support@juzmatch.com',
      'ops-team@sub.example.org',
    ]);
    expect(spans.every((s) => s.type === 'EMAIL' && s.confidence === 'high')).toBe(true);
  });
});

describe('detectPii overlap resolution', () => {
  it('handles bank account starting with 089 vs phone+bank in the same sentence', () => {
    const bankLikeMobile = detectPii('โอนเข้าบัญชี กสิกร 089-1-23456-7');
    expect(bankLikeMobile).toHaveLength(1);
    expect(bankLikeMobile[0]).toMatchObject({
      type: 'BANK_ACCT',
      value: '089-1-23456-7',
    });

    const bareBankWithContext = detectPii('โอนเข้าบัญชี กสิกร 0891234567');
    expect(bareBankWithContext).toHaveLength(1);
    expect(bareBankWithContext[0]).toMatchObject({
      type: 'BANK_ACCT',
      value: '0891234567',
    });

    const phoneAndBank = detectPii('โทร 089-123-4567 โอนเข้าบัญชี กสิกร 123-4-56789-0');
    expect(phoneAndBank.map((s) => [s.type, s.value])).toEqual([
      ['PHONE', '089-123-4567'],
      ['BANK_ACCT', '123-4-56789-0'],
    ]);
  });

  it('prefers EMAIL over PHONE and THAI_ID over BANK_ACCT, sorted ascending by start', () => {
    const text =
      'email 0891234567@example.co.th บัญชี 1100701234561 หลังบัตร ME0-1234567-89 โทร 089-123-4567';
    const spans = detectPii(text);
    expect(spans.map((s) => [s.type, s.value])).toEqual([
      ['EMAIL', '0891234567@example.co.th'],
      ['THAI_ID', '1100701234561'],
      ['THAI_LASER_CODE', 'ME0-1234567-89'],
      ['PHONE', '089-123-4567'],
    ]);
    for (let i = 1; i < spans.length; i += 1) {
      expect(spans[i]!.start).toBeGreaterThanOrEqual(spans[i - 1]!.end);
    }
  });

  it('guards against ReDoS on long email-like input and ignores extended hyphenated IDs', () => {
    const t0 = performance.now();
    const evil = `${'a.'.repeat(25_000)}!`;
    expect(detectPii(evil)).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(100);

    expect(detectPii('serial 1-1007-01234-56-1-99')).toEqual([]);
  });
});
