import type { ElementId } from '../../../core/model/index.ts';
import type { SyntaxKey } from '../shared/syntax.ts';
import type { SourceFile } from '../types.ts';
import { resolveModule } from './module-resolution.ts';
import type { ModuleTarget, TsModuleAliases } from './module-resolution.ts';

/** Everything pass 1 learns about one file; pass 2 re-parses the file and resolves references against these */
export interface DeclaredFile {
  file: SourceFile;
  fileId: ElementId;
  /** top-level names declared in this file */
  locals: Map<string, ElementId>;
  /** exported name ('default' for the default export) → declared element */
  exports: Map<string, ElementId>;
  /** `export { name as exported } from 'specifier'` */
  reExports: Map<string, { specifier: string; name: string }>;
  /** `export * from 'specifier'` */
  starReExports: string[];
  /** `export * as name from 'specifier'` */
  namespaceReExports: Map<string, string>;
  /** interfaces declared here: their members have no bodies */
  interfaces: Set<ElementId>;
  /** class → member name → member element */
  members: Map<ElementId, Map<string, ElementId>>;
  /** member element → its class */
  classOfMember: Map<ElementId, ElementId>;
  /** each declaration's syntax node → the element it declares; references inside are attributed to it */
  owners: Map<SyntaxKey, ElementId>;
}

export type Binding =
  | { kind: 'element'; id: ElementId }
  | { kind: 'namespace'; target: DeclaredFile };

/** All declared files, by path, plus cross-file lookups */
export interface ProjectIndex {
  filesByPath: ReadonlyMap<string, DeclaredFile>;
  membersOf(classId: ElementId): ReadonlyMap<string, ElementId> | undefined;
  /** The declaration behind an exported name, following re-exports through barrel files */
  exportOf(file: DeclaredFile, name: string): ElementId | undefined;
  /** Every name the file publishes, to the declaration behind it: its own exports and everything it re-exports */
  exportsOf(file: DeclaredFile): ReadonlyMap<string, ElementId>;
  /** The module re-exported under a name by `export * as name from '...'` */
  namespaceExportOf(file: DeclaredFile, name: string): DeclaredFile | undefined;
  /** Resolves a specifier written in `fromPath`, honoring tsconfig/jsconfig path aliases */
  resolveModule(fromPath: string, specifier: string): ModuleTarget;
  /** True for a function, class or member declared in the repo, as opposed to a package's */
  isDeclared(id: ElementId): boolean;
  isInterface(id: ElementId): boolean;
}

export function createProjectIndex(files: readonly DeclaredFile[], aliases?: TsModuleAliases): ProjectIndex {
  const filesByPath = new Map(files.map((declared) => [declared.file.path, declared]));
  const knownPaths = new Set(filesByPath.keys());
  const members = new Map(files.flatMap((declared) => [...declared.members]));
  const declaredIds = new Set(files.flatMap((declared) => [...declared.owners.values()]));
  const interfaces = new Set(files.flatMap((declared) => [...declared.interfaces]));
  const resolve = (fromPath: string, specifier: string) => resolveModule(fromPath, specifier, knownPaths, aliases);

  const fileAt = (from: DeclaredFile, specifier: string): DeclaredFile | undefined => {
    const target = resolve(from.file.path, specifier);
    return target.kind === 'file' ? filesByPath.get(target.path) : undefined;
  };

  /** `visited` stops re-export loops between barrels */
  const exportOf = (file: DeclaredFile, name: string, visited = new Set<DeclaredFile>()): ElementId | undefined => {
    if (visited.has(file)) return undefined;
    visited.add(file);
    const direct = file.exports.get(name);
    if (direct) return direct;
    const reExport = file.reExports.get(name);
    if (reExport) {
      const source = fileAt(file, reExport.specifier);
      return source && (exportOf(source, reExport.name, visited) ?? source.fileId);
    }
    for (const specifier of file.starReExports) {
      const source = fileAt(file, specifier);
      const found = source && exportOf(source, name, visited);
      if (found) return found;
    }
    return undefined;
  };

  /**
   * Every name a file offers other files. `export * from './x'` publishes each of x's own names, which is how a
   * package barrel usually works, so resolving only the names written down here would miss most of what a module
   * puts on its surface. `visited` stops loops between barrels, as above.
   */
  const exportsOf = (file: DeclaredFile, visited = new Set<DeclaredFile>()): Map<string, ElementId> => {
    const found = new Map<string, ElementId>();
    if (visited.has(file)) return found;
    visited.add(file);
    // Anything the file says itself shadows a name arriving through a star, so the stars are collected first.
    for (const specifier of file.starReExports) {
      const source = fileAt(file, specifier);
      if (source) for (const [name, id] of exportsOf(source, visited)) found.set(name, id);
    }
    for (const [name, reExport] of file.reExports) {
      const source = fileAt(file, reExport.specifier);
      const id = source && (exportOf(source, reExport.name) ?? source.fileId);
      if (id) found.set(name, id);
    }
    for (const [name, id] of file.exports) found.set(name, id);
    return found;
  };

  const namespaceExportOf = (file: DeclaredFile, name: string): DeclaredFile | undefined => {
    const specifier = file.namespaceReExports.get(name);
    return specifier === undefined ? undefined : fileAt(file, specifier);
  };

  return {
    filesByPath,
    membersOf: (classId) => members.get(classId),
    exportOf: (file, name) => exportOf(file, name),
    exportsOf: (file) => exportsOf(file),
    namespaceExportOf,
    resolveModule: resolve,
    isDeclared: (id) => declaredIds.has(id),
    isInterface: (id) => interfaces.has(id),
  };
}
