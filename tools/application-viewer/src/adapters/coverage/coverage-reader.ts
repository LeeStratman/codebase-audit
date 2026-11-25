import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CoverageLookup, ParseDiagnostic } from '../../core/model/index.ts';
import { parseCoverage } from './coverage-formats.ts';
import type { RawCoverage } from './coverage-formats.ts';
import { indexCoverage } from './coverage-index.ts';

/** One coverage file the report was built from; `generatedAt` is an ISO date so stale numbers can be spotted */
export interface CoverageSource { path: string; generatedAt: string; }

export interface CoverageData {
  lookup: CoverageLookup | undefined;
  sources: CoverageSource[];
  diagnostics: ParseDiagnostic[];
}

/**
 * Reads the configured coverage files (paths relative to the repo root). A missing or unreadable file is a warning,
 * never a failure: the report is still useful without CRAP scores. Source files edited after their coverage was
 * recorded are reported too, since their scores describe code that has since changed.
 */
export async function readCoverage(repoRoot: string, analysisRoot: string, configured: readonly string[], analyzedPaths: ReadonlySet<string>): Promise<CoverageData> {
  const reports: RawCoverage[] = [];
  const sources: CoverageSource[] = [];
  const diagnostics: ParseDiagnostic[] = [];
  for (const configuredPath of configured) {
    const loaded = await loadReport(path.resolve(repoRoot, configuredPath));
    if ('problem' in loaded) {
      diagnostics.push({ path: configuredPath, message: `${loaded.problem}; CRAP scores were not computed from it` });
      continue;
    }
    const index = indexCoverage([loaded.files], analyzedPaths);
    if (index.coveredPaths.size === 0) {
      diagnostics.push({ path: configuredPath, message: 'None of the files in this coverage report were analyzed; check that it covers this repo' });
      continue;
    }
    reports.push(loaded.files);
    sources.push({ path: configuredPath, generatedAt: loaded.generatedAt.toISOString() });
    diagnostics.push(...await staleFileWarning(analysisRoot, configuredPath, loaded.generatedAt, index.coveredPaths));
  }
  if (reports.length === 0) return { lookup: undefined, sources, diagnostics };
  return { lookup: indexCoverage(reports, analyzedPaths).lookup, sources, diagnostics };
}

async function loadReport(absolutePath: string): Promise<{ files: RawCoverage; generatedAt: Date } | { problem: string }> {
  try {
    const [text, info] = await Promise.all([readFile(absolutePath, 'utf8'), stat(absolutePath)]);
    const parsed = parseCoverage(text);
    if (parsed.files.size === 0) return { problem: 'No coverage data found in this file (expected Clover XML or LCOV)' };
    return { files: parsed.files, generatedAt: parsed.generatedAt ?? info.mtime };
  } catch (error) {
    return { problem: `Could not read this coverage file (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})` };
  }
}

async function staleFileWarning(analysisRoot: string, coveragePath: string, generatedAt: Date, coveredPaths: ReadonlySet<string>): Promise<ParseDiagnostic[]> {
  const modifiedTimes = await Promise.all([...coveredPaths].map((relative) =>
    stat(path.join(analysisRoot, relative)).then((info) => info.mtime, () => undefined)));
  const changed = modifiedTimes.filter((mtime) => mtime !== undefined && mtime > generatedAt).length;
  if (changed === 0) return [];
  return [{
    path: coveragePath,
    message: `${changed} of the ${coveredPaths.size} files it covers changed after this coverage was recorded (${generatedAt.toISOString().slice(0, 10)}); re-run the tests with coverage for current CRAP scores`,
  }];
}
