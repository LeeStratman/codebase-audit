import { compareStrings, isDependency } from '../model/index.ts';
import type { CodeModel, ElementId } from '../model/index.ts';
import { compositionRootIds } from '../detectors/named-elements.ts';
import { isContractsOnly, moduleResolver } from './module-of.ts';
import type { CandidateModule, ClusterComparison, Disagreement } from './types.ts';

/** Below this, a pair of modules talking to each other says nothing: one import is not a merged module. */
const MIN_PAIR_EDGES = 10;
/**
 * How far past the rest of the repository a pair has to talk to each other before the graph is treating them as one
 * module. A bare majority was too loose once imports between workspace packages resolved: an app and its component
 * library beat it, and they are two modules that depend on each other heavily, not one module.
 */
const MIN_PAIR_RATIO = 2;
/** A part of a split module has to be big enough to be a module itself. */
const MIN_PART_UNITS = 3;
/**
 * Past this many parts the module is not two things glued together, it is a collection of leaves — a route tree, a
 * folder of independent pages — and saying its 108 groups never reference each other is noise, not a finding.
 */
const MAX_SPLIT_PARTS = 4;

/**
 * The grouping the dependency graph itself implies, against the one the repository declares.
 *
 * This is the other half of honest detection. The boundaries are read from what the code declares, never from how it
 * clusters, which keeps the grades meaningful — but it also means a repository can declare its modules at the wrong
 * depth and be graded against a shape nobody uses. So the clustering is run as well, and only the disagreement is
 * reported: two folders the graph treats as one module, or one folder holding two things that never speak. These are
 * findings about the boundary, never an input to the grades it is checked against.
 */
export function compareClusters(model: CodeModel, candidates: readonly CandidateModule[], compositionRoots: readonly string[]): ClusterComparison {
  const moduleOf = moduleResolver(model, candidates);
  const rootIds = compositionRootIds(model, compositionRoots);
  const between = new Map<string, number>();
  const outward = new Map<string, number>();
  const inside = new Map<string, Map<ElementId, Set<ElementId>>>();
  const unitOf = unitResolver(model, candidates);

  for (const relationship of model.relationships) {
    if (!isDependency(relationship.kind) || rootIds.has(relationship.from)) continue;
    const from = moduleOf(relationship.from);
    const to = moduleOf(relationship.to);
    if (from === undefined || to === undefined) continue;
    if (from === to) {
      const fromUnit = unitOf(relationship.from);
      const toUnit = unitOf(relationship.to);
      if (fromUnit !== undefined && toUnit !== undefined && fromUnit !== toUnit) link(inside, from, fromUnit, toUnit);
      continue;
    }
    between.set(pairKey(from, to), (between.get(pairKey(from, to)) ?? 0) + 1);
    outward.set(from, (outward.get(from) ?? 0) + 1);
    outward.set(to, (outward.get(to) ?? 0) + 1);
  }

  const merges = mergeCandidates(candidates, between, outward);
  const splits = candidates.flatMap((candidate) => (isContractsOnly(model, candidate) ? [] : splitOf(candidate, inside.get(candidate.id))));
  return { clusters: clustersFrom(candidates, merges), disagreements: [...merges, ...splits] };
}

/** Two modules the graph treats as one: they reference each other more than they reference everything else. */
function mergeCandidates(
  candidates: readonly CandidateModule[],
  between: ReadonlyMap<string, number>,
  outward: ReadonlyMap<string, number>,
): Disagreement[] {
  const found: Disagreement[] = [];
  for (let first = 0; first < candidates.length; first++) {
    for (let second = first + 1; second < candidates.length; second++) {
      const [a, b] = [candidates[first]!.id, candidates[second]!.id];
      const edges = between.get(pairKey(a, b)) ?? 0;
      if (edges < MIN_PAIR_EDGES) continue;
      const outside = (outward.get(a) ?? 0) + (outward.get(b) ?? 0) - 2 * edges;
      if (edges > MIN_PAIR_RATIO * outside) found.push({ kind: 'should-merge', moduleIds: [a, b], edgesBetween: edges, edgesOutside: outside });
    }
  }
  return found.sort((a, b) => b.edgesBetween - a.edgesBetween);
}

/** One module holding parts that never reference each other: as far as the graph is concerned, separate modules. */
function splitOf(candidate: CandidateModule, links: ReadonlyMap<ElementId, ReadonlySet<ElementId>> | undefined): Disagreement[] {
  const parts = connectedParts(candidate.memberIds, links ?? new Map()).filter((part) => part.length >= MIN_PART_UNITS);
  if (parts.length < 2 || parts.length > MAX_SPLIT_PARTS) return [];
  return [{ kind: 'should-split', moduleId: candidate.id, parts, edgesBetween: 0 }];
}

/** Undirected connected components over the module's own references. */
function connectedParts(memberIds: readonly ElementId[], links: ReadonlyMap<ElementId, ReadonlySet<ElementId>>): ElementId[][] {
  const members = new Set(memberIds);
  const seen = new Set<ElementId>();
  const parts: ElementId[][] = [];
  for (const start of [...memberIds].sort(compareStrings)) {
    if (seen.has(start)) continue;
    const part: ElementId[] = [];
    const pending = [start];
    seen.add(start);
    while (pending.length > 0) {
      const current = pending.pop()!;
      part.push(current);
      for (const next of links.get(current) ?? []) {
        if (members.has(next) && !seen.has(next)) {
          seen.add(next);
          pending.push(next);
        }
      }
    }
    parts.push(part.sort(compareStrings));
  }
  return parts.sort((a, b) => b.length - a.length || compareStrings(a[0]!, b[0]!));
}

/** Modules joined by a merge finding, as one cluster; everything else stands alone. */
function clustersFrom(candidates: readonly CandidateModule[], merges: readonly Disagreement[]): string[][] {
  const parent = new Map(candidates.map((candidate) => [candidate.id, candidate.id]));
  const find = (id: string): string => (parent.get(id) === id ? id : find(parent.get(id)!));
  for (const merge of merges) {
    if (merge.kind !== 'should-merge') continue;
    const [a, b] = [find(merge.moduleIds[0]!), find(merge.moduleIds[1]!)];
    if (a !== b) parent.set(a, b);
  }
  const clusters = new Map<string, string[]>();
  for (const candidate of candidates) {
    const root = find(candidate.id);
    clusters.set(root, [...(clusters.get(root) ?? []), candidate.id]);
  }
  return [...clusters.values()].map((cluster) => cluster.sort(compareStrings)).sort((a, b) => compareStrings(a[0]!, b[0]!));
}

/** Which unit (class, interface, trait or type-less file) an element sits in, for the inside-a-module graph. */
function unitResolver(model: CodeModel, candidates: readonly CandidateModule[]): (id: ElementId) => ElementId | undefined {
  const members = new Set(candidates.flatMap((candidate) => [...candidate.memberIds]));
  const cache = new Map<ElementId, ElementId | undefined>();
  return (id) => {
    if (cache.has(id)) return cache.get(id);
    let current: ElementId | undefined = id;
    while (current !== undefined && !members.has(current)) current = model.get(current)?.parentId;
    cache.set(id, current);
    return current;
  };
}

function link(inside: Map<string, Map<ElementId, Set<ElementId>>>, moduleId: string, from: ElementId, to: ElementId): void {
  const links = inside.get(moduleId) ?? new Map<ElementId, Set<ElementId>>();
  inside.set(moduleId, links);
  links.set(from, (links.get(from) ?? new Set()).add(to));
  links.set(to, (links.get(to) ?? new Set()).add(from));
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\n${b}` : `${b}\n${a}`;
}
