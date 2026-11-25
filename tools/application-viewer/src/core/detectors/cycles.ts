import { compareStrings } from '../model/index.ts';
import type { CodeModel, DependencyRollup, ElementId, RelationshipId } from '../model/index.ts';
import { dependencyRollups } from './dependencies.ts';
import { cyclicComponents, shortestLoop } from './graph.ts';
import type { Graph } from './graph.ts';
import type { CycleIssue, IssueDetector } from './types.ts';

type CycleLevel = CycleIssue['level'];

/**
 * One issue per group of mutually dependent modules (or files): reports the shortest loop through
 * the group's lowest ID, and names the group size when the group is larger than that loop.
 */
export const cycleDetector: IssueDetector = {
  kind: 'cycle',
  detect(model, settings) {
    return [
      ...cyclesAtLevel(model, 'module', dependencyRollups(model, model.moduleRollups, settings.compositionRoots)),
      ...cyclesAtLevel(model, 'file', dependencyRollups(model, model.fileRollups, settings.compositionRoots)),
    ];
  },
};

function cyclesAtLevel(model: CodeModel, level: CycleLevel, rollups: readonly DependencyRollup[]): CycleIssue[] {
  const graph = graphOf(rollups);
  const rollupsByEdge = new Map(rollups.map((rollup) => [edgeKey(rollup.from, rollup.to), rollup]));

  return cyclicComponents(graph).map((component) => {
    const loop = shortestLoop(graph, component[0]!, new Set(component));
    return cycleIssue(model, level, loop, component.length, relationshipsAlong(loop, rollupsByEdge));
  });
}

function graphOf(rollups: readonly DependencyRollup[]): Graph<ElementId> {
  const graph = new Map<ElementId, ElementId[]>();
  for (const { from, to } of rollups) {
    const neighbors = graph.get(from) ?? [];
    neighbors.push(to);
    graph.set(from, neighbors);
  }
  for (const neighbors of graph.values()) neighbors.sort(compareStrings);
  return graph;
}

function relationshipsAlong(
  loop: readonly ElementId[],
  rollupsByEdge: ReadonlyMap<string, DependencyRollup>,
): RelationshipId[] {
  return loop.flatMap((from, position) => {
    const to = loop[(position + 1) % loop.length]!;
    return rollupsByEdge.get(edgeKey(from, to))?.relationshipIds ?? [];
  });
}

function cycleIssue(
  model: CodeModel,
  level: CycleLevel,
  loop: ElementId[],
  groupSize: number,
  relationshipIds: RelationshipId[],
): CycleIssue {
  const names = [...loop, loop[0]!].map((id) => model.get(id)?.qualifiedName ?? id);
  const groupNote = groupSize > loop.length ? ` (part of a group of ${groupSize} mutually dependent ${level}s)` : '';
  return {
    kind: 'cycle',
    id: `cycle:${level}:${loop[0]}`,
    level,
    elementIds: loop,
    relationshipIds,
    message: `Circular dependency between ${level}s: ${names.join(' → ')}${groupNote}`,
  };
}

function edgeKey(from: ElementId, to: ElementId): string {
  return `${from}\n${to}`;
}
