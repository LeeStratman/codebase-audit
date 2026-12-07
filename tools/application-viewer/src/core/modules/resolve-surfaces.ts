import { basename, dirname, matchesGlob } from 'node:path/posix';
import { compareStrings, isCodeFile } from '../model/index.ts';
import { filePathsByElement } from './module-of.ts';
import type { ArchitectureFacts, CodeModel, Element, ElementId } from '../model/index.ts';
import type { StructureUnit } from '../structure/types.ts';
import type { CandidateModule, ModuleSurface, SurfaceEntry, SurfaceReason } from './types.ts';

const TYPE_KINDS = new Set(['class', 'interface', 'trait']);
const BARREL = /^index\.(?:[cm]?[jt]sx?)$/;

/**
 * What each module offers the rest of the repository: the part Myers' second criterion is about, the functionality
 * another module is meant to call.
 *
 * A language says this outright where it can — a TS `export`, a name a barrel re-exports — and PHP cannot, so the
 * convention stands in: a type at the module's root is its face, an `interface` is a published contract wherever it
 * sits, and the subfolders beneath are the implementation. A repository that declares its own interface globs is
 * taken at its word. Entry points the framework calls in (a hook callback, a route handler, a bundler entry) are on
 * the surface too: outside code reaches them whether or not the module meant to publish them.
 */
export function resolveSurfaces(
  model: CodeModel,
  candidates: readonly CandidateModule[],
  architecture: ArchitectureFacts,
  declared: readonly StructureUnit[],
): readonly ModuleSurface[] {
  const pathOf = filePathsByElement(model);
  const entries = entryPoints(model, architecture);
  const interfaceGlobs = new Map(declared.map((unit) => [unit.name, unit.interface ?? []]));
  return candidates.map((candidate) => surfaceOf(model, candidate, pathOf, entries, interfaceGlobs.get(candidate.name) ?? []));
}

function surfaceOf(
  model: CodeModel,
  candidate: CandidateModule,
  pathOf: ReadonlyMap<ElementId, string>,
  entries: ReadonlyMap<ElementId, SurfaceReason>,
  interfaceGlobs: readonly string[],
): ModuleSurface {
  const found = new Map<ElementId, SurfaceEntry>();
  const onSurface = new Set<ElementId>();
  let surfaceLines = 0;
  let internalLines = 0;

  for (const id of candidate.memberIds) {
    const element = model.get(id);
    if (!element) continue;
    const path = pathOf.get(id) ?? element.location?.path ?? '';
    const reason = unitReason(element, path, candidate, entries, interfaceGlobs);
    if (reason === undefined) {
      internalLines += element.metrics.lines;
      continue;
    }
    surfaceLines += element.metrics.lines;
    onSurface.add(id);
    found.set(id, { elementId: id, reason, location: element.location ?? { path, startLine: 1, endLine: 1 } });
    // A surface type publishes its public members; what it keeps private stays behind the boundary.
    for (const member of model.children(id)) {
      if (member.visibility === 'public') found.set(member.id, { elementId: member.id, reason: 'public-member', location: member.location! });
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
  element: Element,
  path: string,
  candidate: CandidateModule,
  entries: ReadonlyMap<ElementId, SurfaceReason>,
  interfaceGlobs: readonly string[],
): SurfaceReason | undefined {
  if (interfaceGlobs.some((glob) => matchesGlob(path, glob))) return 'declared-interface';
  if (entries.has(element.id)) return entries.get(element.id);
  if (element.exportedAs !== undefined && (atRoot(path, candidate) || BARREL.test(basename(path)))) return 'export';
  if (element.kind === 'interface') return 'public-type';
  if (TYPE_KINDS.has(element.kind) && atRoot(path, candidate)) return 'public-type';
  return undefined;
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

/** Elements the framework calls in: a hook listener, a route's handler, a container's entry file. */
function entryPoints(model: CodeModel, architecture: ArchitectureFacts): Map<ElementId, SurfaceReason> {
  const entries = new Map<ElementId, SurfaceReason>();
  for (const heard of architecture.heardEvents) entries.set(heard.listenerId, 'hook-callback');
  for (const endpoint of architecture.endpoints) {
    if (endpoint.handlerId) entries.set(endpoint.handlerId, 'route-handler');
  }
  const entryFiles = new Set(architecture.containers.flatMap((container) => container.entryFiles));
  for (const file of model.elements.filter(isCodeFile)) {
    if (entryFiles.has(file.location!.path)) entries.set(file.id, 'entry-file');
  }
  return entries;
}
