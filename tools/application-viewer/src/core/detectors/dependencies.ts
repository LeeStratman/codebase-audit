import { isDependency } from '../model/index.ts';
import type { CodeModel, DependencyRollup } from '../model/index.ts';
import { compositionRootIds } from './named-elements.ts';

/**
 * Roll-ups as dependencies: relationships that are not dependencies left out, and roll-ups made only of those
 * dropped. A composition root's own relationships are left out too: wiring every component is its job, not a design
 * problem, so it closes no cycle and breaks no boundary. It still draws its arrows, and what it calls stays used.
 */
export function dependencyRollups(model: CodeModel, rollups: readonly DependencyRollup[], compositionRoots: readonly string[]): DependencyRollup[] {
  const rootIds = compositionRootIds(model, compositionRoots);
  const counts = new Map(model.relationships.map((relationship) => [relationship.id, isDependency(relationship.kind) && !rootIds.has(relationship.from)]));
  return rollups.flatMap((rollup) => {
    const relationshipIds = rollup.relationshipIds.filter((id) => counts.get(id)!);
    if (relationshipIds.length === rollup.relationshipIds.length) return [rollup];
    return relationshipIds.length === 0 ? [] : [{ ...rollup, count: relationshipIds.length, relationshipIds }];
  });
}
