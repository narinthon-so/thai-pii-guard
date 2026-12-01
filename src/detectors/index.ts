import type { DetectedSpan, EntityType } from '../types.js';
import { detectBankAccount } from './bankAccount.js';
import { detectEmail } from './email.js';
import { detectLaserCode } from './laserCode.js';
import { detectPhone } from './phone.js';
import { detectThaiId } from './thaiId.js';

export { detectBankAccount } from './bankAccount.js';
export { detectEmail } from './email.js';
export { detectLaserCode } from './laserCode.js';
export { detectPhone } from './phone.js';
export { detectThaiId, isValidThaiIdChecksum } from './thaiId.js';

const TYPE_PRIORITY: Record<EntityType, number> = {
  EMAIL: 5,
  THAI_ID: 4,
  THAI_LASER_CODE: 3,
  BANK_ACCT: 2,
  PHONE: 1,
};

const CONFIDENCE_RANK: Record<DetectedSpan['confidence'], number> = {
  high: 2,
  medium: 1,
};

function compareCandidates(a: DetectedSpan, b: DetectedSpan): number {
  const confDiff = CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence];
  if (confDiff !== 0) {
    return confDiff;
  }

  const lenDiff = b.end - b.start - (a.end - a.start);
  if (lenDiff !== 0) {
    return lenDiff;
  }

  const priorityDiff = TYPE_PRIORITY[b.type] - TYPE_PRIORITY[a.type];
  if (priorityDiff !== 0) {
    return priorityDiff;
  }

  return a.start - b.start;
}

function overlaps(a: DetectedSpan, b: DetectedSpan): boolean {
  return a.start < b.end && b.start < a.end;
}

export function detectPii(text: string): DetectedSpan[] {
  const candidates: DetectedSpan[] = [
    ...detectEmail(text),
    ...detectThaiId(text),
    ...detectLaserCode(text),
    ...detectBankAccount(text),
    ...detectPhone(text),
  ];

  candidates.sort(compareCandidates);

  const accepted: DetectedSpan[] = [];
  for (const candidate of candidates) {
    if (!accepted.some((existing) => overlaps(existing, candidate))) {
      accepted.push(candidate);
    }
  }

  accepted.sort((a, b) => a.start - b.start || a.end - b.end);
  return accepted;
}
