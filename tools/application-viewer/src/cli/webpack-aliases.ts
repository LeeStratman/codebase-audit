import path from 'node:path';
import type { AliasPath, ScopedAliases } from '../adapters/analyzers/ts/module-resolution.ts';
import type { ParseDiagnostic } from '../core/model/index.ts';
import type { ViewerConfig } from './config.ts';
import { discoverManifests } from './discover.ts';

/** webpack.config.js, webpack.prod.config.js, webpack.common.mjs, … */
const WEBPACK_CONFIG_NAMES = ['webpack*.js', 'webpack*.cjs', 'webpack*.mjs'];

/** `alias: {` — the start of webpack's `resolve.alias` object */
const ALIAS_OBJECT = /\balias\s*:\s*\{/g;
/** `'@shared': path.resolve(__dirname, 'shared')`, also with path.join and several path segments */
const DIRNAME_ENTRY = /(['"]?)([@\w$.\/-]+)\1\s*:\s*path\.(?:resolve|join)\(\s*__dirname((?:\s*,\s*(['"])[^'"\n]*\4)+)\s*,?\s*\)/g;
/** `'@shared': './shared'` — a relative path, resolved from the config's folder */
const RELATIVE_ENTRY = /(['"]?)([@\w$.\/-]+)\1\s*:\s*(['"])(\.{1,2}\/[^'"\n]*)\3/g;
const SEGMENT = /(['"])([^'"\n]*)\1/g;

export interface WebpackAliasLookup { scoped: ScopedAliases[]; diagnostics: ParseDiagnostic[]; }

/**
 * `resolve.alias` from every webpack config under the analysis root, each applying to the files under its own folder,
 * so imports like `@shared/components/Button` resolve into the repo. The configs are read as text, never run: only
 * aliases written as `path.resolve(__dirname, '…')`, `path.join(__dirname, '…')` or a relative string are understood.
 * Several configs in one folder are merged; the first by file name wins for a repeated alias.
 */
export async function readWebpackAliases(repoRoot: string, config: ViewerConfig): Promise<WebpackAliasLookup> {
  const { files, diagnostics } = await discoverManifests(repoRoot, config, WEBPACK_CONFIG_NAMES);
  const byRoot = new Map<string, Map<string, string>>();
  for (const file of files) {
    const root = path.posix.dirname(file.path) === '.' ? '' : path.posix.dirname(file.path);
    const aliases = byRoot.get(root) ?? new Map<string, string>();
    for (const [key, target] of webpackAliases(file.content, root)) if (!aliases.has(key)) aliases.set(key, target);
    if (aliases.size > 0) byRoot.set(root, aliases);
  }
  const scoped = [...byRoot].map(([root, aliases]) => ({ root, paths: [...aliases].flatMap(([key, target]) => aliasPaths(key, target)) }));
  return { scoped, diagnostics };
}

/** Alias name → target path relative to the analysis root, in the order written; targets outside the root are dropped */
export function webpackAliases(content: string, configFolder: string): [string, string][] {
  const found: [string, string][] = [];
  for (const body of aliasObjects(content)) {
    const entries: { at: number; key: string; segments: string[] }[] = [];
    for (const match of body.matchAll(DIRNAME_ENTRY)) {
      entries.push({ at: match.index, key: match[2]!, segments: [...match[3]!.matchAll(SEGMENT)].map((segment) => segment[2]!) });
    }
    for (const match of body.matchAll(RELATIVE_ENTRY)) entries.push({ at: match.index, key: match[2]!, segments: [match[4]!] });
    for (const { key, segments } of entries.sort((a, b) => a.at - b.at)) {
      const target = path.posix.join(configFolder || '.', ...segments);
      if (!segments.some((segment) => segment.startsWith('/')) && target !== '..' && !target.startsWith('../')) found.push([key, target]);
    }
  }
  return found;
}

/** The text between each `alias: {` and its closing brace */
function aliasObjects(content: string): string[] {
  const bodies: string[] = [];
  for (const match of content.matchAll(ALIAS_OBJECT)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (end < content.length && depth > 0) {
      if (content[end] === '{') depth++;
      else if (content[end] === '}') depth--;
      end++;
    }
    bodies.push(content.slice(start, end - 1));
  }
  return bodies;
}

/** webpack matches `@x` and `@x/…`; a trailing `$` (`@x$`) means the exact name only */
function aliasPaths(key: string, target: string): AliasPath[] {
  if (key.endsWith('$')) return [{ pattern: key.slice(0, -1), targets: [target] }];
  return [{ pattern: key, targets: [target] }, { pattern: `${key}/*`, targets: [`${target}/*`] }];
}
