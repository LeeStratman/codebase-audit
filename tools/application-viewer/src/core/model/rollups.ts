import { compareStrings } from './ids.ts';
import type { Hierarchy } from './hierarchy.ts';
import type { DependencyRollup, ElementId, ElementKind, Relationship, RelationshipId } from './types.ts';

/** What each roll-up level totals between: the closest enclosing element of one of these kinds */
export const ROLLUP_LEVELS = {
  file: new Set<ElementKind>(['file']),
  /** components: modules, plus the libraries and external systems they use */
  module: new Set<ElementKind>(['module', 'library', 'external-system']),
  container: new Set<ElementKind>(['container', 'person', 'external-system']),
  context: new Set<ElementKind>(['system', 'person', 'external-system']),
} as const satisfies Record<string, ReadonlySet<ElementKind>>;

/** Totals element-level relationships into dependencies between the enclosing elements of one level */
export function rollUp(
  relationships: readonly Relationship[],
  hierarchy: Hierarchy,
  level: ReadonlySet<ElementKind>,
): DependencyRollup[] {
  const rollupsByKey = new Map<string, DependencyRollup>();

  for (const relationship of relationships) {
    const from = hierarchy.enclosingOfKind(relationship.from, level);
    const to = hierarchy.enclosingOfKind(relationship.to, level);
    if (from === undefined || to === undefined || from === to) continue;
    rollupFor(rollupsByKey, from, to).relationshipIds.push(relationship.id);
  }

  return [...rollupsByKey.values()]
    .map((rollup) => Object.freeze({ ...rollup, count: rollup.relationshipIds.length, relationshipIds: Object.freeze(rollup.relationshipIds) as RelationshipId[] }))
    .sort((a, b) => compareStrings(a.from, b.from) || compareStrings(a.to, b.to));
}

function rollupFor(rollupsByKey: Map<string, DependencyRollup>, from: ElementId, to: ElementId): DependencyRollup {
  const key = `${from}\n${to}`;
  let rollup = rollupsByKey.get(key);
  if (!rollup) rollupsByKey.set(key, rollup = { from, to, count: 0, relationshipIds: [] });
  return rollup;
}
