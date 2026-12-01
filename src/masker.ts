import { detectPii } from './detectors/index.js';
import {
  ENTITY_TYPES,
  type EntityType,
  type MaskResult,
  type MaskSession,
} from './types.js';

export const PLACEHOLDER_TOKEN_PATTERN = new RegExp(
  `<(?:${ENTITY_TYPES.join('|')})_\\d+>`,
  'g',
);

export function createMaskSession(): MaskSession {
  const placeholderToRaw = new Map<string, string>();
  const rawToPlaceholder = new Map<string, string>();
  const entityCounts = Object.fromEntries(
    ENTITY_TYPES.map((t) => [t, 0]),
  ) as Record<EntityType, number>;
  const nextIndex = Object.fromEntries(
    ENTITY_TYPES.map((t) => [t, 0]),
  ) as Record<EntityType, number>;

  function getOrIssuePlaceholder(type: EntityType, rawValue: string): string {
    const key = `${type}:${rawValue}`;
    const existing = rawToPlaceholder.get(key);
    if (existing !== undefined) {
      return existing;
    }

    nextIndex[type] += 1;
    const placeholder = `<${type}_${nextIndex[type]}>`;
    rawToPlaceholder.set(key, placeholder);
    placeholderToRaw.set(placeholder, rawValue);
    return placeholder;
  }

  return {
    placeholderToRaw,
    rawToPlaceholder,
    entityCounts,
    mask(text: string): MaskResult {
      const spans = detectPii(text);
      if (spans.length === 0) {
        return { masked: text, spans: [] };
      }

      let masked = '';
      let cursor = 0;

      for (const span of spans) {
        const placeholder = getOrIssuePlaceholder(span.type, span.value);
        entityCounts[span.type] += 1;
        masked += text.slice(cursor, span.start) + placeholder;
        cursor = span.end;
      }
      masked += text.slice(cursor);

      return { masked, spans };
    },
    restore(text: string): string {
      return text.replace(
        PLACEHOLDER_TOKEN_PATTERN,
        (token) => placeholderToRaw.get(token) ?? token,
      );
    },
    issuedPlaceholders(): ReadonlySet<string> {
      return new Set(placeholderToRaw.keys());
    },
  };
}
