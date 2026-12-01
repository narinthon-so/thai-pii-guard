import { ENTITY_TYPES, type EntityType, type MaskResult, type MaskSession } from './types.js';

export function createMaskSession(): MaskSession {
  const placeholderToRaw = new Map<string, string>();
  const rawToPlaceholder = new Map<string, string>();
  const entityCounts = Object.fromEntries(
    ENTITY_TYPES.map((t) => [t, 0]),
  ) as Record<EntityType, number>;

  return {
    placeholderToRaw,
    rawToPlaceholder,
    entityCounts,
    mask(text: string): MaskResult {
      return { masked: text, spans: [] };
    },
    restore(text: string): string {
      return text;
    },
    issuedPlaceholders(): ReadonlySet<string> {
      return new Set(placeholderToRaw.keys());
    },
  };
}
