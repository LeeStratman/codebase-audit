import { posix } from 'node:path';
import { declaredEntryPaths } from '../adapters/analyzers/ts/module-resolution.ts';
import type { WorkspacePackage } from '../adapters/analyzers/ts/module-resolution.ts';
import type { ManifestFile } from '../adapters/manifests/manifest-reader.ts';
import { compareStrings } from '../core/model/index.ts';

const MANIFEST = 'package.json';
const ENTRY_FIELDS = ['main', 'module', 'browser', 'source', 'types'] as const;
/** The conditions a bundler would pick from an `exports` entry, source-first */
const CONDITIONS = ['source', 'development', 'import', 'module', 'require', 'default', 'node', 'browser'];

/**
 * The repository's own packages, by the name each package.json gives itself, so that an import of
 * `@acme/db` from another package resolves to the file it names rather than to an outside dependency.
 * Pure over the manifests already read for the run; a manifest that will not parse is simply left out,
 * since the manifest reader reports that separately.
 */
export function readWorkspacePackages(manifestFiles: readonly ManifestFile[]): WorkspacePackage[] {
  const packages: WorkspacePackage[] = [];
  for (const file of manifestFiles) {
    if (posix.basename(file.path) !== MANIFEST) continue;
    const json = parse(file.content);
    if (!json || typeof json.name !== 'string' || !json.name) continue;
    const subpaths = subpathsOf(json.exports);
    packages.push({ name: json.name, dir: posix.dirname(file.path), entries: entriesOf(json), ...(subpaths.length > 0 && { subpaths }) });
  }
  return packages.sort((a, b) => compareStrings(a.name, b.name));
}

/**
 * The files a package declares as ways in: its root entry and each subpath its `exports` offers. A subpath in the
 * manifest is as much a declared boundary as the package's own name — `@acme/api/types` is published, so code
 * importing it is not reaching past anything — and the module surface needs the source files, not the built
 * output a manifest names. Each is resolved the way an importing file would resolve it, so the surface agrees with
 * the dependency graph by construction. A pattern (`./dist/*`) names no one file and is left out.
 */
export function declaredEntryFiles(manifestFiles: readonly ManifestFile[], knownPaths: ReadonlySet<string>): string[] {
  return declaredEntryPaths(readWorkspacePackages(manifestFiles), knownPaths);
}

function subpathsOf(value: unknown): string[] {
  if (!isRecord(value)) return [];
  return Object.keys(value).filter((key) => key.startsWith('./') && !key.includes('*'));
}

function entriesOf(json: Record<string, unknown>): string[] {
  const found = ENTRY_FIELDS.flatMap((field) => (typeof json[field] === 'string' ? [json[field] as string] : []));
  return [...new Set([...found, ...exportTargets(json.exports)])].map((entry) => entry.replace(/^\.\//, ''));
}

/** `exports` as a string, as a map of conditions, or as a map of subpaths each holding either */
function exportTargets(value: unknown, depth = 0): string[] {
  if (typeof value === 'string') return [value];
  if (!isRecord(value) || depth > 2) return [];
  const root = value['.'] ?? value;
  const picked = CONDITIONS.flatMap((condition) => exportTargets((root as Record<string, unknown>)[condition], depth + 1));
  return picked.length > 0 ? picked : (typeof root === 'string' ? [root] : []);
}

function parse(content: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(content);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
