import { architectureLinks } from './architecture-links.ts';
import type { Links } from './architecture-links.ts';
import { planContainers, sharedCodeContainer } from './container-assignment.ts';
import { compareStrings, containerElementId, externalSystemId, SYSTEM_ID } from './ids.ts';
import { homeOf } from './library-assignment.ts';
import type { ExternalHome } from './library-assignment.ts';
import { canonicalNamespaces, moduleForFile, sharedNamespacePrefix } from './module-assignment.ts';
import type {
  ContainerFact, ElementId, ElementInput, ExternalGroup, FreezeOptions, Language, ModuleConfig, RelationshipInput, SystemConfig,
} from './types.ts';

const DEFAULT_SYSTEM_NAME = 'System';

export interface Architecture { elements: Map<ElementId, ElementInput>; relationships: RelationshipInput[]; }

/**
 * Adds the levels above the code: the system, its containers, their modules and libraries, the endpoints the
 * system exposes, and the people and external systems around it — plus the relationships between them.
 * Files are parented to modules, externals to libraries or external systems.
 */
export function withArchitecture(
  elements: ReadonlyMap<ElementId, ElementInput>,
  relationships: readonly RelationshipInput[],
  modules: ModuleConfig,
  options: FreezeOptions,
): Architecture {
  const result = new Map(elements);
  const fileOf = fileLookup(elements);
  const files = [...elements.values()].filter((element) => element.kind === 'file');
  const plan = planContainers(files, { facts: options.architecture, system: options.system, importsOf: importGraph(relationships, fileOf) });
  const containers = new Map(plan.containers.map((container) => [container.key, container]));
  const containerOf = (id: ElementId) => {
    const fileId = fileOf(id);
    return fileId === undefined ? undefined : plan.containerOf(elements.get(fileId)!);
  };
  const lines = new LineTotals();

  const namespaceOf = canonicalNamespaces(files.flatMap((file) => (file.namespace === undefined ? [] : [file.namespace])));
  const namespacePrefixes = namespacePrefixByContainer(files, plan.containerOf, namespaceOf);
  for (const file of files) {
    const containerKey = plan.containerOf(file);
    const namespace = file.namespace === undefined ? undefined : namespaceOf.get(file.namespace);
    const module = moduleForFile({ path: file.location!.path, ...(namespace !== undefined && { namespace }) }, modules, containerKey, namespacePrefixes.get(containerKey));
    result.set(file.id, { ...file, parentId: module.id });
    result.set(module.id, { id: module.id, kind: 'module', name: module.name, qualifiedName: module.name, parentId: containerElementId(containerKey), metrics: { lines: 0 } });
    lines.add(module.id, file.metrics.lines);
  }

  const externalSystemName = configuredSystemName(options.system);
  const groups = [...options.architecture?.externalGroups ?? [], ...configuredGroups(options.system)];
  const users = containerUsers(relationships, elements, containerOf);
  const homes = new Map<ElementId, { home: ExternalHome; users: Set<string> }>();
  for (const external of elements.values()) {
    if (external.kind !== 'external') continue;
    const home = renamed(homeOf(external, groups), externalSystemName);
    result.set(external.id, { ...external, parentId: home.id });
    const entry = homes.get(home.id) ?? { home, users: new Set<string>() };
    for (const user of users.get(external.id) ?? []) entry.users.add(user);
    homes.set(home.id, entry);
  }
  for (const { home, users: homeUsers } of homes.values()) {
    result.set(home.id, homeElement(home, home.kind === 'library' ? libraryContainer(home.language, homeUsers, containers, plan.redirect) : undefined));
  }

  const links: Links = options.architecture
    ? architectureLinks({ facts: options.architecture, system: options.system, plan, fileOf, externalSystemName })
    : { elements: [], relationships: [] };
  for (const element of links.elements) addOrMerge(result, element);
  describeConfiguredSystems(result, options.system);

  for (const container of containers.values()) result.set(containerElementId(container.key), containerElement(container));
  result.set(SYSTEM_ID, systemElement(options.system, options.architecture?.systemName));
  lines.applyTo(result);
  return { elements: result, relationships: [...relationships, ...links.relationships] };
}

/** Per container, the namespace all of its namespaced files share, so namespace modules are named below it */
function namespacePrefixByContainer(
  files: readonly ElementInput[], containerOf: (file: ElementInput) => string, namespaceOf: ReadonlyMap<string, string>,
): Map<string, string> {
  const namespaces = new Map<string, string[]>();
  for (const file of files) {
    if (file.namespace === undefined) continue;
    const key = containerOf(file);
    namespaces.set(key, [...namespaces.get(key) ?? [], namespaceOf.get(file.namespace)!]);
  }
  const prefixes = new Map<string, string>();
  for (const [key, list] of namespaces) {
    const prefix = sharedNamespacePrefix(list);
    if (prefix !== undefined) prefixes.set(key, prefix);
  }
  return prefixes;
}

/** A library sits in the one container that uses any of its names; used from several, it is shared code */
function libraryContainer(language: Language, users: ReadonlySet<string>, containers: Map<string, ContainerFact>, redirect: (key: string) => string): string {
  if (users.size === 1) return [...users][0]!;
  const shared = sharedCodeContainer(language);
  const key = redirect(shared.key);
  if (!containers.has(key)) containers.set(key, shared);
  return key;
}

/** For each external, the containers of the code that uses it */
function containerUsers(
  relationships: readonly RelationshipInput[],
  elements: ReadonlyMap<ElementId, ElementInput>,
  containerOf: (id: ElementId) => string | undefined,
): Map<ElementId, Set<string>> {
  const users = new Map<ElementId, Set<string>>();
  for (const { from, to } of relationships) {
    if (elements.get(to)?.kind !== 'external') continue;
    const container = containerOf(from);
    if (container === undefined) continue;
    let set = users.get(to);
    if (!set) users.set(to, set = new Set());
    set.add(container);
  }
  return users;
}

/** File → the files it imports; an import of an exported symbol counts as an import of its file */
function importGraph(relationships: readonly RelationshipInput[], fileOf: (id: ElementId) => ElementId | undefined): (fileId: ElementId) => readonly ElementId[] {
  const graph = new Map<ElementId, Set<ElementId>>();
  for (const relationship of relationships) {
    if (relationship.kind !== 'imports') continue;
    const from = fileOf(relationship.from);
    const to = fileOf(relationship.to);
    if (from === undefined || to === undefined || from === to) continue;
    let targets = graph.get(from);
    if (!targets) graph.set(from, targets = new Set());
    targets.add(to);
  }
  return (fileId) => [...graph.get(fileId) ?? []].sort(compareStrings);
}

/** The file an element is declared in; undefined for elements outside any file */
function fileLookup(elements: ReadonlyMap<ElementId, ElementInput>): (id: ElementId) => ElementId | undefined {
  const cache = new Map<ElementId, ElementId | undefined>();
  const lookup = (id: ElementId): ElementId | undefined => {
    if (cache.has(id)) return cache.get(id);
    const element = elements.get(id);
    const fileId = element?.kind === 'file' ? id : element?.parentId === undefined ? undefined : lookup(element.parentId);
    cache.set(id, fileId);
    return fileId;
  };
  return lookup;
}

/** Config names an external system by its own name, a name it replaces, or a host it serves */
function configuredSystemName(system: SystemConfig | undefined): (derived: string) => string {
  return (derived) => system?.externalSystems?.find((config) =>
    config.name === derived || config.replaces?.includes(derived) || config.hosts?.includes(derived))?.name ?? derived;
}

/** `packages` in the config: npm package names, or PHP namespaces (containing a backslash) */
function configuredGroups(system: SystemConfig | undefined): ExternalGroup[] {
  return (system?.externalSystems ?? []).flatMap((config) => (config.packages ?? []).map((prefix): ExternalGroup => ({
    language: prefix.includes('\\') ? 'php' : 'ts', prefix, as: { system: config.name },
  })));
}

function renamed(home: ExternalHome, externalSystemName: (derived: string) => string): ExternalHome {
  if (home.kind !== 'external-system') return home;
  const name = externalSystemName(home.name);
  return { ...home, name, id: externalSystemId(name) };
}

function describeConfiguredSystems(elements: Map<ElementId, ElementInput>, system: SystemConfig | undefined): void {
  for (const config of system?.externalSystems ?? []) {
    const element = elements.get(externalSystemId(config.name));
    if (!element) continue;
    elements.set(element.id, { ...element, provenance: element.provenance === 'configured' ? 'configured' : 'derived+configured', ...(config.description !== undefined && { description: config.description }) });
  }
}

/** The same external system can come from a package group and from calls to its host */
function addOrMerge(elements: Map<ElementId, ElementInput>, element: ElementInput): void {
  const existing = elements.get(element.id);
  if (!existing) {
    elements.set(element.id, element);
    return;
  }
  const evidence = [...existing.evidence ?? [], ...element.evidence ?? []];
  const provenance = existing.provenance === element.provenance ? existing.provenance : 'derived+configured';
  elements.set(element.id, { ...existing, ...(evidence.length > 0 && { evidence }), ...(provenance !== undefined && { provenance }) });
}

function homeElement(home: ExternalHome, containerKey: string | undefined): ElementInput {
  return {
    id: home.id, kind: home.kind, name: home.name, qualifiedName: home.name, language: home.language,
    provenance: 'derived', metrics: { lines: 0 },
    ...(home.technology !== '' && { technology: home.technology }),
    ...(containerKey !== undefined && { parentId: containerElementId(containerKey) }),
  };
}

function containerElement(container: ContainerFact): ElementInput {
  return {
    id: containerElementId(container.key), kind: 'container', name: container.name, qualifiedName: container.name,
    parentId: SYSTEM_ID, technology: container.technology, containerType: container.type, provenance: container.provenance ?? 'derived',
    metrics: { lines: 0 },
    ...(container.description !== undefined && { description: container.description }),
    ...(container.evidence.length > 0 && { evidence: [...container.evidence] }),
  };
}

function systemElement(system: SystemConfig | undefined, derivedName: string | undefined): ElementInput {
  const name = system?.name ?? derivedName ?? DEFAULT_SYSTEM_NAME;
  return {
    id: SYSTEM_ID, kind: 'system', name, qualifiedName: name,
    provenance: system?.name === undefined ? 'derived' : derivedName === undefined ? 'configured' : 'derived+configured', metrics: { lines: 0 },
    ...(system?.description !== undefined && { description: system.description }),
  };
}

/** Module lines are the sum of their files; containers and the system sum what they contain */
class LineTotals {
  private readonly totals = new Map<ElementId, number>();

  add(id: ElementId, lines: number): void {
    this.totals.set(id, (this.totals.get(id) ?? 0) + lines);
  }

  applyTo(elements: Map<ElementId, ElementInput>): void {
    for (const [moduleId, lines] of this.totals) {
      for (let id: ElementId | undefined = moduleId; id !== undefined; id = elements.get(id)?.parentId) {
        const element = elements.get(id)!;
        elements.set(id, { ...element, metrics: { ...element.metrics, lines: (id === moduleId ? 0 : element.metrics.lines) + lines } });
      }
    }
  }
}
