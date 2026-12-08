import { basename, dirname, matchesGlob } from 'node:path/posix';
import { compareStrings, isCodeFile } from '../model/index.ts';
import { filePathsByElement, moduleResolver } from './module-of.ts';
import type { ArchitectureFacts, CodeModel, Element, ElementId, RelationshipKind } from '../model/index.ts';
import type { StructureUnit } from '../structure/types.ts';
import type { CandidateModule, ModuleSurface, SurfaceEntry, SurfaceReason } from './types.ts';

const TYPE_KINDS = new Set(['class', 'interface', 'trait']);
const SUPERTYPE_KINDS = new Set<RelationshipKind>(['extends', 'implements', 'uses-trait']);
const BARREL = /^index\.(?:[cm]?[jt]sx?)$/;

/**
 * What each module offers the rest of the repository: the part Myers' second criterion is about, the functionality
 * another module is meant to call.
 *
 * A language says this outright where it can — a TS `export`, a name a barrel re-exports — and PHP cannot, so the
 * convention stands in: a type at the module's root is its face, and the subfolders beneath are the implementation.
 * Where the language has no file-level privacy an `interface` is a published contract wherever it sits, which is
 * read of PHP and not of TS, whose unexported `interface Props` no other file can name. A repository that declares
 * its own interface globs is taken at its word. Entry points the framework calls in (a hook callback, a route
 * handler, a bundler entry) are on the surface too: outside code reaches them whether or not the module meant to
 * publish them.
 */
export function resolveSurfaces(
  model: CodeModel,
  candidates: readonly CandidateModule[],
  architecture: ArchitectureFacts,
  declared: readonly StructureUnit[],
  declaredEntryFiles: readonly string[] = [],
): readonly ModuleSurface[] {
  const pathOf = filePathsByElement(model);
  const entries = entryPoints(model, architecture, declaredEntryFiles);
  const interfaceGlobs = new Map(declared.map((unit) => [unit.name, unit.interface ?? []]));
  const published = publishedByModule(model, candidates);
  const barrels = rootBarrels(model);
  const bases = baseTypes(model);
  return candidates.map((candidate) => surfaceOf(
    model, candidate, pathOf, entries, interfaceGlobs.get(candidate.name) ?? [], published.get(candidate.id) ?? [],
    barrels.get(candidate.root), bases,
  ));
}

function surfaceOf(
  model: CodeModel,
  candidate: CandidateModule,
  pathOf: ReadonlyMap<ElementId, string>,
  entries: ReadonlyMap<ElementId, SurfaceReason>,
  interfaceGlobs: readonly string[],
  published: readonly ElementId[],
  barrel: Element | undefined,
  bases: ReadonlyMap<ElementId, readonly ElementId[]>,
): ModuleSurface {
  const members = new Set(candidate.memberIds);
  const found = new Map<ElementId, SurfaceEntry>();
  const onSurface = new Set<ElementId>();
  let surfaceLines = 0;
  let internalLines = 0;

  for (const id of candidate.memberIds) {
    const element = model.get(id);
    if (!element) continue;
    const path = pathOf.get(id) ?? element.location?.path ?? '';
    const reason = unitReason(model, element, path, candidate, entries, interfaceGlobs);
    if (reason === undefined) {
      internalLines += element.metrics.lines;
      continue;
    }
    surfaceLines += element.metrics.lines;
    onSurface.add(id);
    found.set(id, { elementId: id, reason, location: element.location ?? { path, startLine: 1, endLine: 1 } });
    // A surface type publishes its public members; what it keeps private stays behind the boundary.
    for (const member of publicMembers(model, id, bases, members)) {
      found.set(member.id, { elementId: member.id, reason: 'public-member', location: member.location! });
    }
  }
  // The module's root barrel, when it declares a type of its own and so is not a unit the loop above reached. The
  // names it re-exports that this model holds no element for — a type alias, a `const` bound to a call — arrive as
  // the file itself, and the file is the most public thing the module has.
  if (barrel && !found.has(barrel.id) && barrel.location) {
    found.set(barrel.id, { elementId: barrel.id, reason: 'export', location: barrel.location });
  }
  // A declaration a barrel republishes is reached by name from outside however deep it sits, so it is on the
  // surface whether or not its own file is a unit of this module.
  for (const id of published) {
    if (found.has(id)) continue;
    const element = model.get(id);
    if (!element?.location) continue;
    found.set(id, { elementId: id, reason: 'export', location: element.location });
    for (const member of publicMembers(model, id, bases, members)) {
      found.set(member.id, { elementId: member.id, reason: 'public-member', location: member.location! });
    }
  }
  // An entry point inside the module is reachable from outside even when its own type is not on the surface.
  for (const [id, reason] of entries) {
    if (found.has(id) || !belongsTo(model, id, onSurface, candidate)) continue;
    const element = model.get(id);
    if (element?.location) found.set(id, { elementId: id, reason, location: element.location });
  }

  return {
    moduleId: candidate.id,
    entries: [...found.values()].sort((a, b) => compareStrings(a.elementId, b.elementId)),
    surfaceLines,
    internalLines,
  };
}

/** Why this unit is on its module's surface, or undefined when it is implementation. */
function unitReason(
  model: CodeModel,
  element: Element,
  path: string,
  candidate: CandidateModule,
  entries: ReadonlyMap<ElementId, SurfaceReason>,
  interfaceGlobs: readonly string[],
): SurfaceReason | undefined {
  if (interfaceGlobs.some((glob) => matchesGlob(path, glob))) return 'declared-interface';
  if (entries.has(element.id)) return entries.get(element.id);
  // A module that declares its interface has said what its face is, so where a type sits no longer stands in for it.
  // The framework's entry points above still count: outside code reaches them whatever the declaration says.
  if (interfaceGlobs.length > 0) return undefined;
  if (element.exportedAs !== undefined && (atRoot(path, candidate) || BARREL.test(basename(path)))) return 'export';
  // A file is the unit when it declares no type of its own, so a barrel publishing what it declares — a module
  // whose interface is exported functions — puts the file itself on the surface.
  if (publishes(model, element)) return 'export';
  // The module's own barrel is its face: it exists to be imported from outside, and a name it offers that this
  // model holds no element for (a `const` bound to a call) is reached as the barrel file itself. A barrel deeper
  // down is that folder's face, not the module's, and reaches the surface only if the root barrel republishes it.
  if (BARREL.test(basename(path)) && atRoot(path, candidate)) return 'export';
  // An interface is a published contract wherever it sits only where the language cannot say otherwise: PHP has no
  // file-level privacy, so every interface in a namespace is reachable by its qualified name and hiding one means
  // moving it. TS and JS mark what leaves a file, and the export rules above have already read that mark, so
  // inferring it a second time here would put a file-private `interface Props` on the surface — a prop type no
  // other file can name, let alone another module. Placement is still a signal in both: a type at the module's
  // root was put there to be its face.
  if (element.kind === 'interface' && !marksItsExports(element)) return 'public-type';
  if (TYPE_KINDS.has(element.kind) && atRoot(path, candidate)) return 'public-type';
  return undefined;
}

/** Whether the language marks what leaves a file, so what is public is read rather than inferred from convention. */
function marksItsExports(element: Element): boolean {
  return element.language === 'ts';
}

/** Whether a barrel republishes this element, or anything it declares. */
function publishes(model: CodeModel, element: Element): boolean {
  return element.published === true || model.children(element.id).some((child) => child.published === true);
}

/**
 * The public members a surface type offers, its own and the ones it inherits. A call on a published class reaches
 * whichever class up the chain declares the method, so counting only its own members reads an inherited call as a
 * reference past the boundary. Only bases inside the module are walked: a base elsewhere belongs to that module's
 * surface, which is the set the reference is checked against.
 */
function publicMembers(
  model: CodeModel,
  typeId: ElementId,
  bases: ReadonlyMap<ElementId, readonly ElementId[]>,
  members: ReadonlySet<ElementId>,
  seen = new Set<ElementId>(),
): Element[] {
  if (seen.has(typeId)) return [];
  seen.add(typeId);
  const own = model.children(typeId).filter((member) => member.visibility === 'public' && member.location);
  const inherited = (bases.get(typeId) ?? [])
    .filter((base) => members.has(base))
    .flatMap((base) => publicMembers(model, base, bases, members, seen));
  return [...own, ...inherited];
}

/** Each type to the types it inherits from. */
function baseTypes(model: CodeModel): Map<ElementId, ElementId[]> {
  const bases = new Map<ElementId, ElementId[]>();
  for (const relationship of model.relationships) {
    if (!SUPERTYPE_KINDS.has(relationship.kind)) continue;
    bases.set(relationship.from, [...(bases.get(relationship.from) ?? []), relationship.to]);
  }
  return bases;
}

/** Each folder's barrel file, so a module can be asked for the one at its root. */
function rootBarrels(model: CodeModel): Map<string, Element> {
  const found = new Map<string, Element>();
  for (const file of model.elements.filter(isCodeFile)) {
    const path = file.location!.path;
    if (BARREL.test(basename(path))) found.set(dirname(path), file);
  }
  return found;
}

/** Every published declaration, grouped by the module holding it. */
function publishedByModule(model: CodeModel, candidates: readonly CandidateModule[]): Map<string, ElementId[]> {
  const moduleOf = moduleResolver(model, candidates);
  const byModule = new Map<string, ElementId[]>();
  for (const element of model.elements) {
    if (element.published !== true) continue;
    const moduleId = moduleOf(element.id);
    if (moduleId !== undefined) byModule.set(moduleId, [...(byModule.get(moduleId) ?? []), element.id]);
  }
  return byModule;
}

function atRoot(path: string, candidate: CandidateModule): boolean {
  return dirname(path) === candidate.root;
}

/** A member of a surface type, or a unit of this module. */
function belongsTo(model: CodeModel, id: ElementId, onSurface: ReadonlySet<ElementId>, candidate: CandidateModule): boolean {
  const members = new Set(candidate.memberIds);
  let current: ElementId | undefined = id;
  while (current !== undefined) {
    if (members.has(current) || onSurface.has(current)) return true;
    current = model.get(current)?.parentId;
  }
  return false;
}

/**
 * Elements outside code reaches without being offered them by a module: a hook listener, a route's handler, a
 * container's entry file, and a file a package's manifest declares as a way in — its root entry or an `exports`
 * subpath, each as published as the package's own name.
 */
function entryPoints(
  model: CodeModel, architecture: ArchitectureFacts, declaredEntryFiles: readonly string[],
): Map<ElementId, SurfaceReason> {
  const entries = new Map<ElementId, SurfaceReason>();
  for (const heard of architecture.heardEvents) entries.set(heard.listenerId, 'hook-callback');
  for (const endpoint of architecture.endpoints) {
    if (endpoint.handlerId) entries.set(endpoint.handlerId, 'route-handler');
  }
  const entryFiles = new Set([...architecture.containers.flatMap((container) => container.entryFiles), ...declaredEntryFiles]);
  for (const file of model.elements.filter(isCodeFile)) {
    if (entryFiles.has(file.location!.path)) entries.set(file.id, 'entry-file');
  }
  return entries;
}
