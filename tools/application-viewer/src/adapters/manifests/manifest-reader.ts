import { posix } from 'node:path';
import type { AutoloadRoot, ManifestFact } from '../../core/conventions/index.ts';
import { compareStrings } from '../../core/model/index.ts';
import type { ParseDiagnostic, SourceLocation } from '../../core/model/index.ts';
import type { SourceFile } from '../analyzers/types.ts';

/** Files read for Context/Container facts, wherever they sit under the analysis root */
export const MANIFEST_FILE_NAMES: readonly string[] = Object.freeze(['block.json', 'package.json', 'composer.json', 'composer.lock', 'style.css']);

export interface ManifestFile { path: string; content: string; }

/** WordPress reads plugin and theme headers from the first 8 KB of a file */
const HEADER_BYTES = 8192;
const BLOCK_SCRIPT_FIELDS = ['editorScript', 'script', 'viewScript', 'viewScriptModule'] as const;

type Json = Record<string, unknown>;

/**
 * Pure over its inputs: plugin headers from PHP sources, theme headers from style.css, and JSON manifests.
 * A malformed manifest becomes a warning and is skipped; facts come back sorted by path.
 */
export function readManifests(manifestFiles: readonly ManifestFile[], phpFiles: readonly SourceFile[]): { facts: ManifestFact[]; diagnostics: ParseDiagnostic[] } {
  const facts: ManifestFact[] = [];
  const diagnostics: ParseDiagnostic[] = [];
  const locks = new Map(manifestFiles.filter((file) => posix.basename(file.path) === 'composer.lock').map((file) => [posix.dirname(file.path), file]));

  for (const file of phpFiles) {
    const name = headerField(file.content, 'Plugin Name');
    if (name) facts.push({ kind: 'wp-plugin', path: file.path, name: name.value, location: lineLocation(file.path, name.line) });
  }
  for (const file of manifestFiles) {
    const kind = posix.basename(file.path);
    if (kind === 'style.css') {
      const name = headerField(file.content, 'Theme Name');
      if (name) facts.push({ kind: 'wp-theme', path: file.path, name: name.value, location: lineLocation(file.path, name.line) });
      continue;
    }
    if (kind === 'composer.lock') continue;
    const json = parseJson(file, diagnostics);
    if (!json) continue;
    if (kind === 'block.json') facts.push(blockFact(file, json));
    else if (kind === 'package.json') facts.push(npmFact(file, json));
    else if (kind === 'composer.json') facts.push(composerFact(file, json, locks.get(posix.dirname(file.path)), diagnostics));
  }
  return { facts: facts.sort((a, b) => compareStrings(a.path, b.path) || compareStrings(a.kind, b.kind)), diagnostics };
}

/** `Plugin Name: Acme` in the file's opening comment block */
function headerField(content: string, field: string): { value: string; line: number } | undefined {
  const head = content.slice(0, HEADER_BYTES);
  const match = new RegExp(`^[ \\t/*#@]*${field}:(.*)$`, 'mi').exec(head);
  const value = match?.[1]?.replace(/\s*(?:\*\/|\?>).*$/, '').trim();
  if (!match || !value) return undefined;
  return { value, line: head.slice(0, match.index).split('\n').length };
}

function blockFact(file: ManifestFile, json: Json): ManifestFact {
  const scripts = BLOCK_SCRIPT_FIELDS.flatMap((field) => stringsOf(json[field]).map((ref) => ({ field, ref })));
  const render = typeof json.render === 'string' ? json.render : undefined;
  return {
    kind: 'block', path: file.path, name: typeof json.name === 'string' ? json.name : posix.dirname(file.path),
    scripts, ...(render !== undefined && { render }), location: wholeFile(file),
  };
}

function npmFact(file: ManifestFile, json: Json): ManifestFact {
  const dependencies = [...keysOf(json.dependencies), ...keysOf(json.devDependencies)].sort(compareStrings);
  const entries = ['main', 'module', 'browser'].flatMap((field) => stringsOf(json[field]));
  return {
    kind: 'npm-package', path: file.path, name: typeof json.name === 'string' ? json.name : '',
    dependencies, entries, workspaces: workspacesOf(json.workspaces), location: wholeFile(file),
  };
}

/** `"workspaces": ["packages/*"]`, or yarn's `{ "packages": [...] }` */
function workspacesOf(value: unknown): string[] {
  const globs = Array.isArray(value) ? stringsOf(value) : stringsOf((value as Json | undefined)?.packages);
  return globs.sort(compareStrings);
}

/** Each installed package and the namespaces it autoloads, from the composer.lock beside composer.json */
function composerFact(file: ManifestFile, json: Json, lock: ManifestFile | undefined, diagnostics: ParseDiagnostic[]): ManifestFact {
  const lockJson = lock ? parseJson(lock, diagnostics) : undefined;
  const packages = [...arrayOf(lockJson?.packages), ...arrayOf(lockJson?.['packages-dev'])];
  const locked = packages.flatMap((entry) => {
    const pkg = entry as Json;
    if (typeof pkg.name !== 'string') return [];
    const autoload = (pkg.autoload ?? {}) as Json;
    return [{ name: pkg.name, namespaces: [...keysOf(autoload['psr-4']), ...keysOf(autoload['psr-0'])].filter(Boolean).sort(compareStrings) }];
  }).sort((a, b) => compareStrings(a.name, b.name));
  return {
    kind: 'composer-package', path: file.path, name: typeof json.name === 'string' ? json.name : '',
    requires: [...keysOf(json.require), ...keysOf(json['require-dev'])].sort(compareStrings),
    autoload: autoloadRoots(json), locked, location: wholeFile(file),
  };
}

/** The package's own `autoload` and `autoload-dev` roots, longest prefix first so the most specific one wins. */
function autoloadRoots(json: Json): AutoloadRoot[] {
  const roots: AutoloadRoot[] = [];
  for (const section of ['autoload', 'autoload-dev']) {
    const autoload = (json[section] ?? {}) as Json;
    for (const standard of ['psr-4', 'psr-0'] as const) {
      const entries = (autoload[standard] ?? {}) as Json;
      for (const [prefix, paths] of Object.entries(entries)) {
        if (prefix) roots.push({ standard, prefix, paths: stringsOf(paths).sort(compareStrings) });
      }
    }
  }
  return roots.sort((a, b) => b.prefix.length - a.prefix.length || compareStrings(a.prefix, b.prefix));
}

function parseJson(file: ManifestFile, diagnostics: ParseDiagnostic[]): Json | undefined {
  try {
    const value: unknown = JSON.parse(file.content);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Json;
  } catch { /* reported below */ }
  diagnostics.push({ path: file.path, message: 'Not a valid JSON object; it was left out of the container analysis' });
  return undefined;
}

function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function keysOf(value: unknown): string[] {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function lineLocation(path: string, line: number): SourceLocation {
  return { path, startLine: line, endLine: line };
}

function wholeFile(file: ManifestFile): SourceLocation {
  return { path: file.path, startLine: 1, endLine: Math.max(1, file.content.split('\n').length) };
}
