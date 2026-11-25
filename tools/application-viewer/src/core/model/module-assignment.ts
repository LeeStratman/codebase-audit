import { dirname, matchesGlob } from 'node:path/posix';
import { compareStrings, moduleElementId, ROOT_MODULE_NAME, rootModuleId } from './ids.ts';
import type { ElementId, ModuleConfig, ParseDiagnostic } from './types.ts';

export interface ModuleRef { id: ElementId; name: string; }

const NAMESPACE_SEPARATOR = '\\';

/**
 * Named groups win in config order; then, with `by: 'namespace'`, a file's namespace below `namespacePrefix` cut to
 * the depth (the first `depths` glob matching its path, else `depth`); otherwise the folder path at that depth. Whatever lies above the cut goes to (root). Modules
 * are per container, so one folder holding PHP and editor scripts becomes two modules of one name.
 */
export function moduleForFile(file: { path: string; namespace?: string }, modules: ModuleConfig, containerKey: string, namespacePrefix?: string): ModuleRef {
  const group = groupOf(file.path, modules);
  if (group) return named(containerKey, group.name);
  const depth = depthFor(file.path, modules);
  if (modules.by === 'namespace' && file.namespace !== undefined) {
    return named(containerKey, segmentsBelow(file.namespace, namespacePrefix).slice(0, depth).join(NAMESPACE_SEPARATOR));
  }
  return named(containerKey, file.path.split('/').slice(0, -1).slice(0, depth).join('/'));
}

/**
 * A group that takes some of a folder's files but not all leaves the rest to the depth rule, so one folder ends up
 * split across modules — usually a group glob written too narrowly. One warning per group and folder, sorted.
 */
export function strandedSiblings(paths: readonly string[], modules: ModuleConfig): ParseDiagnostic[] {
  const filesByFolder = new Map<string, string[]>();
  for (const path of [...paths].sort(compareStrings)) filesByFolder.set(dirname(path), [...filesByFolder.get(dirname(path)) ?? [], path]);
  const warnings: ParseDiagnostic[] = [];
  for (const [folder, files] of [...filesByFolder].sort(([a], [b]) => compareStrings(a, b))) {
    const left = files.filter((path) => !groupOf(path, modules));
    if (left.length === 0) continue;
    for (const group of modules.groups) {
      const taken = files.filter((path) => groupOf(path, modules) === group);
      if (taken.length === 0) continue;
      warnings.push({
        path: folder,
        message: `Module group "${group.name}" takes ${taken.length} of ${files.length} files in ${folder}/; ${left.map(baseName).join(', ')} fall to the depth rule. Widen the group's include or add a group for them.`,
      });
    }
  }
  return warnings;
}

function groupOf(path: string, modules: ModuleConfig): ModuleConfig['groups'][number] | undefined {
  return modules.groups.find((candidate) => candidate.include.some((pattern) => matchesGlob(path, pattern)));
}

function depthFor(path: string, modules: ModuleConfig): number {
  const match = Object.entries(modules.depths ?? {}).find(([pattern]) => matchesGlob(path, pattern));
  return match ? match[1] : modules.depth;
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * PHP namespaces ignore case, so `shop\Admin` and `Shop\Admin` are one namespace. Maps each spelling to one chosen
 * spelling (the lowest in code-unit order, so the choice never depends on file order).
 */
export function canonicalNamespaces(namespaces: readonly string[]): Map<string, string> {
  const chosen = new Map<string, string>();
  for (const namespace of namespaces) {
    const key = namespace.toLowerCase();
    const current = chosen.get(key);
    if (current === undefined || compareStrings(namespace, current) < 0) chosen.set(key, namespace);
  }
  return new Map(namespaces.map((namespace) => [namespace, chosen.get(namespace.toLowerCase())!]));
}

/** The longest run of whole leading segments every namespace shares, ignoring case as PHP does; undefined when there are none */
export function sharedNamespacePrefix(namespaces: readonly string[]): string | undefined {
  const [first, ...rest] = namespaces.map((namespace) => namespace.split(NAMESPACE_SEPARATOR));
  if (!first) return undefined;
  const leading = (segments: readonly string[], length: number) => segments.slice(0, length).join(NAMESPACE_SEPARATOR).toLowerCase();
  let length = first.length;
  for (const segments of rest) {
    while (length > 0 && leading(segments, length) !== leading(first, length)) length--;
  }
  return length === 0 ? undefined : first.slice(0, length).join(NAMESPACE_SEPARATOR);
}

function segmentsBelow(namespace: string, prefix: string | undefined): string[] {
  const segments = namespace.split(NAMESPACE_SEPARATOR);
  const skipped = prefix === undefined ? 0 : prefix.split(NAMESPACE_SEPARATOR).length;
  return segments.slice(skipped);
}

function named(containerKey: string, name: string): ModuleRef {
  return name === '' ? { id: rootModuleId(containerKey), name: ROOT_MODULE_NAME } : { id: moduleElementId(containerKey, name), name };
}
