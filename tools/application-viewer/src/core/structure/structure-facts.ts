import { matchesGlob } from 'node:path/posix';
import { compareStrings, isCodeFile, isDependency } from '../model/index.ts';
import type { CodeModel, DependencyRollup, Element, ElementId, Relationship } from '../model/index.ts';
import { dependencyRollups } from '../detectors/dependencies.ts';
import { cyclicComponents } from '../detectors/graph.ts';
import type { Graph } from '../detectors/graph.ts';
import { compositionRootIds } from '../detectors/named-elements.ts';
import type { BoundaryFact, CycleGroup, GroupFact, MmiDescription, PatternUnit, StructureFacts, StructureUnit, UnitFact } from './types.ts';

const TYPE_KINDS = new Set(['class', 'interface', 'trait']);
const WORST_PAIRS = 20;
const OUTSIDE = '(outside)';

interface Reference { from: UnitFact; to: UnitFact; relationship: Relationship }

/**
 * Measures the code against its MMI description: which domain module, layer and pattern each unit belongs to,
 * how many references cross each boundary and how many break it, and which files and modules sit in cycles.
 * A composition root's references are left out, as in the cycle and boundary detectors: wiring is its job.
 */
export function structureFacts(model: CodeModel, description: MmiDescription, compositionRoots: readonly string[]): StructureFacts {
  const units = codeUnits(model, description);
  const unitById = new Map(units.map((unit) => [unit.id, unit]));
  const rootIds = compositionRootIds(model, compositionRoots);
  const references = referencesBetween(model, unitById, rootIds);
  const layering = description.layering ?? 'relaxed';
  return {
    units,
    totalLines: sum(units.map((unit) => unit.lines)),
    packages: groupsOf(units, (unit) => unit.package, [...new Set(units.map((unit) => unit.package))].sort(compareStrings)),
    domainModules: groupsOf(units, (unit) => unit.domainModule, description.domainModules.map((unit) => unit.name)),
    layers: groupsOf(units, (unit) => unit.layer, description.layers.map((unit) => unit.name)),
    patterns: groupsOf(units, (unit) => unit.pattern, description.patterns.map((unit) => unit.name)),
    boundaries: {
      interface: interfaceBoundary(references, description),
      layering: orderBoundary(references, (unit) => unit.layer, description.layers.map((unit) => unit.name), layering),
      domainLayering: orderBoundary(references, (unit) => unit.domainModule, description.domainModules.map((unit) => unit.name), description.domainLayering ?? layering),
      patterns: orderBoundary(references, (unit) => unit.pattern, description.patterns.map((unit) => unit.name), 'relaxed'),
    },
    cycles: {
      file: cycleGroups(model, dependencyRollups(model, model.fileRollups, compositionRoots), (element) => element.location?.path ?? element.qualifiedName),
      package: cycleGroups(model, dependencyRollups(model, model.moduleRollups, compositionRoots), (element) => element.name),
    },
    fileCount: model.elements.filter(isCodeFile).length,
  };
}

/** Classes, interfaces and traits; a file that declares none of them is a unit itself. */
function codeUnits(model: CodeModel, description: MmiDescription): UnitFact[] {
  const units: UnitFact[] = [];
  for (const file of model.elements.filter(isCodeFile)) {
    const types = model.children(file.id).filter((child) => TYPE_KINDS.has(child.kind));
    for (const element of types.length > 0 ? types : [file]) units.push(unitFact(model, element, file.location!.path, description));
  }
  return units.sort((a, b) => compareStrings(a.id, b.id));
}

function unitFact(model: CodeModel, element: Element, path: string, description: MmiDescription): UnitFact {
  const domainModule = firstMatching(description.domainModules, path);
  const layer = firstMatching(description.layers, path);
  const pattern = description.patterns.find((candidate) => matchesPattern(model, element, path, candidate))?.name;
  return {
    id: element.id,
    path,
    kind: element.kind as UnitFact['kind'],
    lines: element.metrics.lines,
    package: model.get(model.moduleOf(element.id))?.name ?? OUTSIDE,
    ...(domainModule && { domainModule }),
    ...(layer && { layer }),
    ...(pattern && { pattern }),
  };
}

function firstMatching(units: readonly StructureUnit[], path: string): string | undefined {
  return units.find((unit) => unit.include.some((glob) => matchesGlob(path, glob)))?.name;
}

function matchesPattern(model: CodeModel, element: Element, path: string, pattern: PatternUnit): boolean {
  const { nameSuffix = [], extends: parents = [], implements: contracts = [], include = [] } = pattern.match;
  if (include.some((glob) => matchesGlob(path, glob))) return true;
  if (element.kind === 'file') return false;
  if (nameSuffix.some((suffix) => element.name.endsWith(suffix))) return true;
  const ancestors = ancestorsOf(model, element);
  return parents.some((name) => ancestors.extends.some((found) => sameName(found, name)))
    || contracts.some((name) => ancestors.implements.some((found) => sameName(found, name)));
}

/** Every class it extends, directly or further up, and every interface any of those implements. */
function ancestorsOf(model: CodeModel, element: Element): { extends: Element[]; implements: Element[] } {
  const found = { extends: [] as Element[], implements: [] as Element[] };
  const seen = new Set<ElementId>([element.id]);
  const pending = [element.id];
  while (pending.length > 0) {
    for (const relationship of model.outgoing(pending.pop()!)) {
      if (relationship.kind !== 'extends' && relationship.kind !== 'implements') continue;
      const target = model.get(relationship.to);
      if (!target || seen.has(target.id)) continue;
      seen.add(target.id);
      found[relationship.kind].push(target);
      pending.push(target.id);
    }
  }
  return found;
}

/** `Controller` matches `App\Http\Controller`; PHP names ignore case. */
function sameName(element: Element, name: string): boolean {
  const fold = element.language === 'php' ? (text: string) => text.toLowerCase() : (text: string) => text;
  const qualified = fold(element.qualifiedName);
  const wanted = fold(name.replace(/^\\/, ''));
  return qualified === wanted || qualified.endsWith(`\\${wanted}`) || qualified.endsWith(`.${wanted}`) || fold(element.name) === wanted;
}

function referencesBetween(model: CodeModel, unitById: ReadonlyMap<ElementId, UnitFact>, rootIds: ReadonlySet<ElementId>): Reference[] {
  const unitOf = enclosingUnit(model, unitById);
  return model.relationships.flatMap((relationship) => {
    if (!isDependency(relationship.kind) || rootIds.has(relationship.from)) return [];
    const from = unitOf(relationship.from);
    const to = unitOf(relationship.to);
    return from && to && from !== to ? [{ from, to, relationship }] : [];
  });
}

function enclosingUnit(model: CodeModel, unitById: ReadonlyMap<ElementId, UnitFact>): (id: ElementId) => UnitFact | undefined {
  const cache = new Map<ElementId, UnitFact | undefined>();
  return (id) => {
    if (cache.has(id)) return cache.get(id);
    let current: ElementId | undefined = id;
    while (current !== undefined && !unitById.has(current) && model.get(current)?.kind !== 'file') current = model.get(current)?.parentId;
    const unit = current === undefined ? undefined : unitById.get(current) ?? soleTypeIn(model, unitById, current);
    cache.set(id, unit);
    return unit;
  };
}

/**
 * A file's own references (PHP `use` imports, a TS import of the file) belong to the one class it declares.
 * A file declaring several has no single owner, so its file-level references are left out.
 */
function soleTypeIn(model: CodeModel, unitById: ReadonlyMap<ElementId, UnitFact>, fileId: ElementId): UnitFact | undefined {
  const types = model.children(fileId).filter((child) => unitById.has(child.id));
  return types.length === 1 ? unitById.get(types[0]!.id) : undefined;
}

/**
 * A reference into a domain module from outside it must land on that module's declared interface;
 * a module that declares none has none, so every such reference misses it. A layer is held to this
 * only when it declares an interface: layers are usually entered anywhere from above, and which
 * direction they may be entered from is the layering check's question, not this one.
 */
function interfaceBoundary(references: readonly Reference[], description: MmiDescription): BoundaryFact {
  const tally = new Tally();
  const checks: [readonly StructureUnit[], (unit: UnitFact) => string | undefined, boolean][] = [
    [description.domainModules, (unit) => unit.domainModule, false],
    [description.layers, (unit) => unit.layer, true],
  ];
  for (const [declared, groupOf, onlyWithInterface] of checks) {
    const interfaces = new Map(declared.map((unit) => [unit.name, unit.interface]));
    for (const reference of references) {
      const target = groupOf(reference.to);
      const source = groupOf(reference.from);
      if (target === undefined || target === source) continue;
      const globs = interfaces.get(target);
      if (onlyWithInterface && globs === undefined) continue;
      const onInterface = globs !== undefined && globs.some((glob) => matchesGlob(reference.to.path, glob));
      tally.add(source ?? OUTSIDE, target, onInterface ? undefined : reference.relationship);
    }
  }
  return tally.fact();
}

/** Units are ordered top to bottom; a reference may only go down (only one step down, when strict; never, between peers). */
function orderBoundary(
  references: readonly Reference[], groupOf: (unit: UnitFact) => string | undefined, order: readonly string[], mode: 'strict' | 'relaxed' | 'peers',
): BoundaryFact {
  const rank = new Map(order.map((name, position) => [name, position]));
  const tally = new Tally();
  for (const reference of references) {
    const source = groupOf(reference.from);
    const target = groupOf(reference.to);
    if (source === undefined || target === undefined || source === target) continue;
    const step = rank.get(target)! - rank.get(source)!;
    const allowed = mode === 'peers' ? false : mode === 'strict' ? step === 1 : step > 0;
    tally.add(source, target, allowed ? undefined : reference.relationship);
  }
  return tally.fact();
}

class Tally {
  private crossing = 0;
  private readonly pairs = new Map<string, BoundaryFact['worst'][number]>();

  /** One crossing reference; `violation` set when it breaks the boundary. */
  add(from: string, to: string, violation: Relationship | undefined): void {
    this.crossing++;
    if (!violation) return;
    const key = `${from}\n${to}`;
    const pair = this.pairs.get(key);
    if (pair) pair.count++;
    else this.pairs.set(key, { from, to, count: 1, location: violation.location });
  }

  fact(): BoundaryFact {
    const pairs = [...this.pairs.values()];
    return {
      crossing: this.crossing,
      violating: sum(pairs.map((pair) => pair.count)),
      worst: pairs.sort((a, b) => b.count - a.count || compareStrings(a.from, b.from) || compareStrings(a.to, b.to)).slice(0, WORST_PAIRS),
    };
  }
}

function cycleGroups(model: CodeModel, rollups: readonly DependencyRollup[], label: (element: Element) => string): CycleGroup[] {
  const graph = new Map<ElementId, ElementId[]>();
  for (const { from, to } of rollups) graph.set(from, [...(graph.get(from) ?? []), to]);
  for (const neighbors of graph.values()) neighbors.sort(compareStrings);
  return cyclicComponents(graph as Graph<ElementId>).map((component) => ({
    members: component.map((id) => { const element = model.get(id); return element ? label(element) : id; }),
  }));
}

function groupsOf(units: readonly UnitFact[], groupOf: (unit: UnitFact) => string | undefined, names: readonly string[]): GroupFact[] {
  return names.map((name) => {
    const members = units.filter((unit) => groupOf(unit) === name);
    return { name, lines: sum(members.map((unit) => unit.lines)), units: members.length };
  });
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
