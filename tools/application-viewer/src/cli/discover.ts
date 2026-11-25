import { glob, readFile } from 'node:fs/promises';
import path from 'node:path';
import { compareStrings } from '../core/model/index.ts';
import type { Language, ParseDiagnostic } from '../core/model/index.ts';
import type { SourceFile } from '../adapters/analyzers/types.ts';
import type { ManifestFile } from '../adapters/manifests/manifest-reader.ts';
import type { ViewerConfig } from './config.ts';

/** Extension → analyzer language; files of any other type are skipped even if a pattern includes them */
export type LanguageRouting = ReadonlyMap<string, Language>;

export interface Discovery { files: SourceFile[]; diagnostics: ParseDiagnostic[]; }

/**
 * Matching regular files under the analysis root, sorted by path so every run reads them in the same order.
 * Folders whose names look like source files (e.g. `highlight.js/`) are skipped; a file that can't be read
 * becomes a warning instead of stopping the run.
 */
export async function discoverFiles(repoRoot: string, config: ViewerConfig, routing: LanguageRouting): Promise<Discovery> {
  const analysisRoot = path.resolve(repoRoot, config.root);
  const paths = await matchingFilePaths(analysisRoot, config, routing);
  const reads = await Promise.all(paths.map((relative) => readSource(analysisRoot, relative, routing)));
  return {
    files: reads.flatMap((read) => ('file' in read ? [read.file] : [])),
    diagnostics: reads.flatMap((read) => ('diagnostic' in read ? [read.diagnostic] : [])),
  };
}

/**
 * Manifests with these names anywhere under the analysis root, outside the excluded folders. They are read whatever
 * `include` says: include patterns choose source files, and manifests describe the code around them.
 */
export async function discoverManifests(repoRoot: string, config: ViewerConfig, names: readonly string[]): Promise<{ files: ManifestFile[]; diagnostics: ParseDiagnostic[] }> {
  const analysisRoot = path.resolve(repoRoot, config.root);
  const paths: string[] = [];
  for await (const entry of glob(`**/{${names.join(',')}}`, { cwd: analysisRoot, exclude: config.exclude, withFileTypes: true })) {
    if (entry.isFile()) paths.push(path.relative(analysisRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  }
  const reads = await Promise.all(paths.sort(compareStrings).map(async (relative) => {
    try {
      return { file: { path: relative, content: await readFile(path.join(analysisRoot, relative), 'utf8') } };
    } catch (error) {
      return { diagnostic: { path: relative, message: `Could not read this file (${(error as NodeJS.ErrnoException).code ?? 'unknown error'}); it was left out of the analysis` } };
    }
  }));
  return {
    files: reads.flatMap((read) => ('file' in read ? [read.file] : [])),
    diagnostics: reads.flatMap((read) => ('diagnostic' in read ? [read.diagnostic] : [])),
  };
}

async function matchingFilePaths(analysisRoot: string, config: ViewerConfig, routing: LanguageRouting): Promise<string[]> {
  const paths = new Set<string>();
  for await (const entry of glob(config.include, { cwd: analysisRoot, exclude: config.exclude, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const relative = path.relative(analysisRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
    if (routing.has(path.posix.extname(relative))) paths.add(relative);
  }
  return [...paths].sort(compareStrings);
}

async function readSource(
  analysisRoot: string,
  relative: string,
  routing: LanguageRouting,
): Promise<{ file: SourceFile } | { diagnostic: ParseDiagnostic }> {
  try {
    const content = await readFile(path.join(analysisRoot, relative), 'utf8');
    return { file: { path: relative, language: routing.get(path.posix.extname(relative))!, content } };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown error';
    return { diagnostic: { path: relative, message: `Could not read this file (${code}); it was left out of the analysis` } };
  }
}
