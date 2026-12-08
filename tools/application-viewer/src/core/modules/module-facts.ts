import { compareStrings, isDependency } from '../model/index.ts';
import type { CodeModel, ElementId } from '../model/index.ts';
import { compositionRootIds } from '../detectors/named-elements.ts';
import { cyclicComponents } from '../detectors/graph.ts';
import type { Graph } from '../detectors/graph.ts';
import { isContractsOnly, moduleResolver } from './module-of.ts';
import { codeUnits } from './units.ts';
import type { BoundaryBreak, CandidateModule, ModuleFact, ModuleFacts, ModuleSurface, ModuleTotals, SurfaceReason } from './types.ts';

/** Enough breaks to act on, few enough to keep the report readable. */
const MAX_BREAKS = 200;

interface Tally {
  inboundOnSurface: number;
  inboundOnInternals: number;
  outboundOnSurface: number;
  outboundOnInternals: number;
  outboundInCycle: number;
  outboundSurfaceInCycle: number;
  internal: number;
}

/**
 * How well each module's boundary holds: what reaches past its surface, what it reaches past elsewhere, and which
 * modules it cannot be separated from. Counted per reference — each call, import or type use — with the location of
 * every one that broke a boundary, so a grade can be disputed against the code.
 *
 * A composition root's references are left out, as in the cycle and boundary detectors: wiring every component
 * together is its job, not a leak.
 */
export function moduleFacts(
  model: CodeModel,
  candidates: readonly CandidateModule[],
  surfaces: readonly ModuleSurface[],
  compositionRoots: readonly string[],
): Omit<ModuleFacts, 'comparison'> {
  const moduleOf = moduleResolver(model, candidates);
  const surfaceOf = new Map(surfaces.map((surface) => [surface.moduleId, new Set(surface.entries.map((entry) => entry.elementId))]));
  const rootIds = compositionRootIds(model, compositionRoots);
  const tallies = new Map(candidates.map((candidate) => [candidate.id, emptyTally()]));
  const breaks: BoundaryBreak[] = [];
  const edges = new Map<string, Set<string>>();

  for (const relationship of model.relationships) {
    if (!isDependency(relationship.kind) || rootIds.has(relationship.from)) continue;
    const from = moduleOf(relationship.from);
    const to = moduleOf(relationship.to);
    if (to === undefined && from === undefined) continue;
    if (from !== undefined && from === to) {
      tallies.get(from)!.internal++;
      continue;
    }
    if (to !== undefined) {
      const onSurface = surfaceOf.get(to)!.has(relationship.to);
      const tally = tallies.get(to)!;
      if (onSurface) tally.inboundOnSurface++;
      else {
        tally.inboundOnInternals++;
        breaks.push({ fromModuleId: from ?? null, toModuleId: to, targetId: relationship.to, kind: relationship.kind, location: relationship.location });
      }
      if (from !== undefined) {
        const outbound = tallies.get(from)!;
        if (onSurface) outbound.outboundOnSurface++;
        else outbound.outboundOnInternals++;
        edges.set(from, (edges.get(from) ?? new Set()).add(to));
      }
    }
  }

  const cycles = moduleCycles(edges);
  countCycleEdges(model, moduleOf, rootIds, cycles, tallies, surfaceOf);
  const facts = candidates.map((candidate) => fact(model, candidate, tallies.get(candidate.id)!, surfaces, surfaceOf, cycles));
  return { modules: facts, breaks: worstFirst(breaks), totals: totals(model, candidates) };
}

function fact(
  model: CodeModel,
  candidate: CandidateModule,
  tally: Tally,
  surfaces: readonly ModuleSurface[],
  surfaceOf: ReadonlyMap<string, ReadonlySet<ElementId>>,
  cycles: ReadonlyMap<string, readonly string[]>,
): ModuleFact {
  const surface = surfaces.find((found) => found.moduleId === candidate.id)!;
  const members = new Set(candidate.memberIds);
  const surfaceUnits = [...surfaceOf.get(candidate.id)!].filter((id) => members.has(id));
  return {
    moduleId: candidate.id,
    name: candidate.name,
    evidence: candidate.evidence,
    units: candidate.units,
    lines: candidate.lines,
    unitKinds: countKinds(model, candidate.memberIds),
    contractsOnly: isContractsOnly(model, candidate),
    surface: {
      entries: surface.entries.length, units: surfaceUnits.length, lines: surface.surfaceLines,
      unitKinds: countKinds(model, surfaceUnits), reasons: countReasons(surface),
    },
    internal: { lines: surface.internalLines, references: tally.internal },
    inbound: { onSurface: tally.inboundOnSurface, onInternals: tally.inboundOnInternals },
    outbound: {
      onSurface: tally.outboundOnSurface, onInternals: tally.outboundOnInternals, inCycle: tally.outboundInCycle,
      breaking: tally.outboundOnInternals + tally.outboundSurfaceInCycle,
    },
    cycleWith: cycles.get(candidate.id) ?? [],
  };
}

function countKinds(model: CodeModel, ids: Iterable<ElementId>): ModuleFact['unitKinds'] {
  const counts: Record<string, number> = {};
  for (const id of ids) {
    const kind = model.get(id)?.kind;
    if (kind) counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

function countReasons(surface: ModuleSurface): Partial<Record<SurfaceReason, number>> {
  const counts: Partial<Record<SurfaceReason, number>> = {};
  for (const entry of surface.entries) counts[entry.reason] = (counts[entry.reason] ?? 0) + 1;
  return counts;
}

/** Each module to the others it is in a dependency cycle with. */
function moduleCycles(edges: ReadonlyMap<string, ReadonlySet<string>>): Map<string, string[]> {
  const graph = new Map([...edges].map(([from, to]) => [from, [...to].sort(compareStrings)]));
  const cycles = new Map<string, string[]>();
  for (const component of cyclicComponents(graph as Graph<string>)) {
    for (const member of component) cycles.set(member, component.filter((other) => other !== member));
  }
  return cycles;
}

/** A reference into a module this one cannot be separated from: it breaks containment however public its target. */
function countCycleEdges(
  model: CodeModel,
  moduleOf: (id: ElementId) => string | undefined,
  rootIds: ReadonlySet<ElementId>,
  cycles: ReadonlyMap<string, readonly string[]>,
  tallies: ReadonlyMap<string, Tally>,
  surfaceOf: ReadonlyMap<string, ReadonlySet<ElementId>>,
): void {
  if (cycles.size === 0) return;
  for (const relationship of model.relationships) {
    if (!isDependency(relationship.kind) || rootIds.has(relationship.from)) continue;
    const from = moduleOf(relationship.from);
    const to = moduleOf(relationship.to);
    if (from === undefined || to === undefined || from === to || !cycles.get(from)?.includes(to)) continue;
    const tally = tallies.get(from)!;
    tally.outboundInCycle++;
    // A reference on the surface of a module this one is tangled with still breaks containment, so it is counted
    // here rather than with the ones that reached an internal.
    if (surfaceOf.get(to)!.has(relationship.to)) tally.outboundSurfaceInCycle++;
  }
}

/** The heaviest module pairs first: a boundary broken a hundred times is the one to read about. */
function worstFirst(breaks: readonly BoundaryBreak[]): BoundaryBreak[] {
  const groups = new Map<string, BoundaryBreak[]>();
  for (const found of breaks) {
    const key = `${found.fromModuleId ?? ''}\n${found.toModuleId}`;
    groups.set(key, [...(groups.get(key) ?? []), found]);
  }
  return [...groups.entries()]
    .sort(([keyA, a], [keyB, b]) => b.length - a.length || compareStrings(keyA, keyB))
    .flatMap(([, group]) => group.sort((a, b) => compareStrings(a.location.path, b.location.path) || a.location.startLine - b.location.startLine))
    .slice(0, MAX_BREAKS);
}

function totals(model: CodeModel, candidates: readonly CandidateModule[]): ModuleTotals {
  const units = codeUnits(model);
  const assigned = new Set(candidates.flatMap((candidate) => [...candidate.memberIds]));
  return {
    modules: candidates.length,
    units: units.length,
    lines: units.reduce((total, unit) => total + unit.lines, 0),
    unassignedLines: units.filter((unit) => !assigned.has(unit.id)).reduce((total, unit) => total + unit.lines, 0),
  };
}

function emptyTally(): Tally {
  return {
    inboundOnSurface: 0, inboundOnInternals: 0, outboundOnSurface: 0, outboundOnInternals: 0,
    outboundInCycle: 0, outboundSurfaceInCycle: 0, internal: 0,
  };
}
