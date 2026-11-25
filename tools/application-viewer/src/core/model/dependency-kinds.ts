import type { RelationshipKind } from './types.ts';

/** Drawn on the diagram but not dependencies: code firing an event does not depend on whoever listens for it */
const NOT_DEPENDENCIES: ReadonlySet<RelationshipKind> = new Set(['triggers']);

/** Whether a relationship of this kind makes its source depend on its target (for cycles, rules and fan metrics) */
export function isDependency(kind: RelationshipKind): boolean {
  return !NOT_DEPENDENCIES.has(kind);
}
