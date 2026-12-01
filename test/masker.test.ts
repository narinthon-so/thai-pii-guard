import { describe, expect, it } from 'vitest';
import { createMaskSession } from '../src/masker.js';

describe('createMaskSession', () => {
  it('masks all 5 PII entity types and performs lossless round-trip restore', () => {
    const session = createMaskSession();
    const input =
      'เลขบัตร 1-1007-01234-56-1 หลังบัตร ME0-1234567-89 โทร 089-123-4567 บัญชี กสิกร 123-4-56789-0 อีเมล somchai@example.co.th';

    const { masked, spans } = session.mask(input);

    expect(spans).toHaveLength(5);
    expect(masked).toBe(
      'เลขบัตร <THAI_ID_1> หลังบัตร <THAI_LASER_CODE_1> โทร <PHONE_1> บัญชี กสิกร <BANK_ACCT_1> อีเมล <EMAIL_1>',
    );
    expect(session.issuedPlaceholders()).toEqual(
      new Set([
        '<THAI_ID_1>',
        '<THAI_LASER_CODE_1>',
        '<PHONE_1>',
        '<BANK_ACCT_1>',
        '<EMAIL_1>',
      ]),
    );
    expect(session.entityCounts).toEqual({
      THAI_ID: 1,
      THAI_LASER_CODE: 1,
      PHONE: 1,
      BANK_ACCT: 1,
      EMAIL: 1,
    });

    const restored = session.restore(
      'รับทราบข้อมูล <THAI_ID_1>, <THAI_LASER_CODE_1>, <PHONE_1>, <BANK_ACCT_1>, <EMAIL_1>',
    );
    expect(restored).toBe(
      'รับทราบข้อมูล 1-1007-01234-56-1, ME0-1234567-89, 089-123-4567, 123-4-56789-0, somchai@example.co.th',
    );
  });

  it('reuses placeholders idempotently across messages and increments entityCounts per occurrence', () => {
    const session = createMaskSession();

    const first = session.mask('โทร 089-123-4567 หรือสำรอง 081-234-5678');
    expect(first.masked).toBe('โทร <PHONE_1> หรือสำรอง <PHONE_2>');

    const second = session.mask('ย้ำอีกครั้ง 089-123-4567 และ somchai@example.com');
    expect(second.masked).toBe('ย้ำอีกครั้ง <PHONE_1> และ <EMAIL_1>');

    expect(session.entityCounts.PHONE).toBe(3);
    expect(session.entityCounts.EMAIL).toBe(1);
    expect(session.placeholderToRaw.size).toBe(3);
    expect(session.restore('ติดต่อ <PHONE_1> / <PHONE_2> / <EMAIL_1>')).toBe(
      'ติดต่อ 089-123-4567 / 081-234-5678 / somchai@example.com',
    );
  });

  it('keeps distinct placeholders when identical digits represent different entity types', () => {
    const session = createMaskSession();

    const phoneMask = session.mask('โทร 0891234567');
    const acctMask = session.mask('โอนเข้าบัญชี กสิกร 0891234567');

    expect(phoneMask.masked).toBe('โทร <PHONE_1>');
    expect(acctMask.masked).toBe('โอนเข้าบัญชี กสิกร <BANK_ACCT_1>');
    expect(session.rawToPlaceholder.get('PHONE:0891234567')).toBe('<PHONE_1>');
    expect(session.rawToPlaceholder.get('BANK_ACCT:0891234567')).toBe('<BANK_ACCT_1>');
  });

  it('restores in a single pass and leaves unissued tokens intact', () => {
    const session = createMaskSession();
    session.mask('บัตร 1100701234561');
    const m = session.mask('อีเมล tag+1@example.com และ 1100701234561');
    expect(m.masked).toBe('อีเมล <EMAIL_1> และ <THAI_ID_1>');
    expect(session.restore('<EMAIL_1> / <THAI_ID_1> / <PHONE_99>')).toBe(
      'tag+1@example.com / 1100701234561 / <PHONE_99>',
    );
  });

  it('leaves text untouched when no PII is present', () => {
    const session = createMaskSession();
    const res = session.mask('สวัสดีครับ ขอสอบถามข้อมูลทั่วไป');
    expect(res).toEqual({ masked: 'สวัสดีครับ ขอสอบถามข้อมูลทั่วไป', spans: [] });
    expect(session.issuedPlaceholders().size).toBe(0);
  });
});
