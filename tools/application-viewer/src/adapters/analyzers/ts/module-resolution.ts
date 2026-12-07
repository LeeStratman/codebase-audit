import { posix } from 'node:path';

export type ModuleTarget =
  | { kind: 'file'; path: string }
  | { kind: 'package'; name: string }
  /** relative or absolute path not among the analyzed files, e.g. a stylesheet */
  | { kind: 'unresolved'; path: string };

export interface AliasPath { pattern: string; targets: readonly string[]; }

/**
 * Aliases a bundler applies only to the files under its config's folder, e.g. webpack's `resolve.alias`.
 * Targets are relative to the analysis root.
 */
export interface ScopedAliases { root: string; paths: readonly AliasPath[]; }

/**
 * A package this repository contains, named by its own package.json. An import of its name is an import of code in
 * the repository, not of a dependency, so it has to resolve to a file for the dependency graph to see it.
 */
export interface WorkspacePackage {
  name: string;
  /** folder holding its package.json, relative to the analysis root */
  dir: string;
  /** what its manifest points at: `main`, `module`, `browser`, `exports` */
  entries: readonly string[];
  /** the subpaths its `exports` offers besides the root one ('./types'); absent when it offers none */
  subpaths?: readonly string[];
}

/** `compilerOptions.baseUrl` and `paths` from tsconfig/jsconfig, relative to the analysis root, plus bundler aliases */
export interface TsModuleAliases {
  baseUrl?: string;
  paths: readonly AliasPath[];
  /** checked before `paths`; for a file under several roots, the deepest root is tried first */
  scoped?: readonly ScopedAliases[];
  /** checked last, after every configured alias: the repository's own packages, by name */
  packages?: readonly WorkspacePackage[];
}

const NO_ALIASES: TsModuleAliases = { paths: [] };
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** TS projects import compiled names ('./util.js') that live on disk as sources ('./util.ts') */
const COMPILED_TO_SOURCE: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'],
};

export function resolveModule(
  fromPath: string,
  specifier: string,
  knownPaths: ReadonlySet<string>,
  aliases: TsModuleAliases = NO_ALIASES,
): ModuleTarget {
  if (specifier.startsWith('/')) return { kind: 'unresolved', path: specifier };
  if (isRelative(specifier)) return findFile(posix.join(posix.dirname(fromPath), specifier), knownPaths);
  const aliased = scopedTargets(fromPath, specifier, aliases.scoped ?? []);
  if (aliased.length === 0) aliased.push(...aliasTargets(specifier, aliases));
  if (aliased.length > 0) return firstFile(aliased, knownPaths) ?? { kind: 'unresolved', path: posix.normalize(aliased[0]!) };
  const fromBaseUrl = aliases.baseUrl === undefined ? undefined : firstFile([posix.join(aliases.baseUrl, specifier)], knownPaths);
  if (fromBaseUrl) return fromBaseUrl;
  // A workspace package the repository builds itself. Tried last, so a configured alias always wins, and it falls
  // back to a package when the files are not analyzed (built output, or a folder the run excludes).
  const fromWorkspace = firstFile(workspaceTargets(specifier, aliases.packages ?? []), knownPaths);
  return fromWorkspace ?? { kind: 'package', name: packageName(specifier) };
}

/**
 * Where an import of a workspace package's name could land. A published manifest points at built output
 * (`dist/index.js`), which no analysis reads, so the same paths are tried with the build folder swapped back for
 * source, and `src/` is tried for a subpath that a package's `exports` would map there.
 */
export function workspaceTargets(specifier: string, packages: readonly WorkspacePackage[]): string[] {
  const owner = packages
    .filter((found) => specifier === found.name || specifier.startsWith(`${found.name}/`))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (!owner) return [];
  const subpath = specifier.slice(owner.name.length).replace(/^\//, '');
  const bases = subpath
    ? [subpath, `src/${subpath}`]
    : [...owner.entries, ...owner.entries.flatMap(fromBuildFolder), 'index', 'src/index'];
  return bases.map((base) => posix.join(owner.dir, base));
}

/**
 * Every file a package's manifest declares as a way in: the root entry and each `exports` subpath, resolved the way
 * an importing file would resolve it, so what the module surface treats as published is what the dependency graph
 * actually lands on. A subpath pattern (`./dist/*`) names no one file and is left out.
 */
export function declaredEntryPaths(packages: readonly WorkspacePackage[], knownPaths: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const owner of packages) {
    for (const subpath of ['.', ...(owner.subpaths ?? [])]) {
      const specifier = subpath === '.' ? owner.name : `${owner.name}/${subpath.replace(/^\.\//, '')}`;
      const target = resolveModule(owner.dir, specifier, knownPaths, { paths: [], packages });
      if (target.kind === 'file') found.add(target.path);
    }
  }
  return [...found].sort();
}

/** 'dist/index.js' → 'src/index.js', which candidatePaths then tries as '.ts' */
function fromBuildFolder(entry: string): string[] {
  const match = /^(?:\.\/)?(?:dist|build|lib|out|es|esm|cjs)\//.exec(entry);
  return match ? [`src/${entry.slice(match[0].length)}`, entry.slice(match[0].length)] : [];
}

function isRelative(specifier: string): boolean {
  return specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../');
}

/** Scopes holding the importing file, deepest first; when none matches the specifier, tsconfig `paths` are tried */
function scopedTargets(fromPath: string, specifier: string, scopes: readonly ScopedAliases[]): string[] {
  const holding = scopes
    .filter((scope) => scope.root === '' || fromPath.startsWith(`${scope.root}/`))
    .sort((a, b) => b.root.length - a.root.length);
  for (const scope of holding) {
    for (const { pattern, targets } of scope.paths) {
      const captured = matchPattern(pattern, specifier);
      if (captured !== undefined) return targets.map((target) => posix.normalize(target.replace('*', captured)));
    }
  }
  return [];
}

/** `paths` patterns with at most one '*'; targets are relative to baseUrl (or the root without one) */
function aliasTargets(specifier: string, aliases: TsModuleAliases): string[] {
  for (const { pattern, targets } of aliases.paths) {
    const captured = matchPattern(pattern, specifier);
    if (captured === undefined) continue;
    return targets.map((target) => posix.join(aliases.baseUrl ?? '.', target.replace('*', captured)));
  }
  return [];
}

function matchPattern(pattern: string, specifier: string): string | undefined {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === specifier ? '' : undefined;
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  const fits = specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix);
  return fits ? specifier.slice(prefix.length, specifier.length - suffix.length) : undefined;
}

function firstFile(bases: readonly string[], knownPaths: ReadonlySet<string>): ModuleTarget | undefined {
  for (const base of bases) {
    const found = findFile(base, knownPaths);
    if (found.kind === 'file') return found;
  }
  return undefined;
}

function findFile(unnormalized: string, knownPaths: ReadonlySet<string>): ModuleTarget {
  const base = posix.normalize(unnormalized);
  const found = candidatePaths(base).find((candidate) => knownPaths.has(candidate));
  return found === undefined ? { kind: 'unresolved', path: base } : { kind: 'file', path: found };
}

/** '@scope/pkg/sub' → '@scope/pkg'; 'lodash/map' → 'lodash'; 'node:fs' → 'node:fs' */
function packageName(specifier: string): string {
  const segments = specifier.split('/');
  return (specifier.startsWith('@') ? segments.slice(0, 2) : segments.slice(0, 1)).join('/');
}

function candidatePaths(base: string): string[] {
  const extension = posix.extname(base);
  const sourceSwaps = (COMPILED_TO_SOURCE[extension] ?? []).map((swap) => base.slice(0, -extension.length) + swap);
  return [
    base,
    ...sourceSwaps,
    ...SOURCE_EXTENSIONS.map((ext) => base + ext),
    ...SOURCE_EXTENSIONS.map((ext) => `${base}/index${ext}`),
  ];
}
