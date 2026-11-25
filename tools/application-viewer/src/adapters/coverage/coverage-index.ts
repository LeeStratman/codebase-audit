import type { CoverageLookup, SourceLocation } from '../../core/model/index.ts';
import type { RawCoverage } from './coverage-formats.ts';

export interface CoverageIndex {
  lookup: CoverageLookup;
  /** analyzed paths the coverage data has lines for */
  coveredPaths: ReadonlySet<string>;
}

/**
 * Coverage reports name files by wherever the tests ran: `/app/includes/x.php` inside Docker,
 * `/Users/me/repo/src/x.ts`, or `src/x.ts`. Each is matched to the analyzed path it ends with, longest match first,
 * so the same repo checked out anywhere lines up. Reports that cover the same file are merged line by line.
 */
export function indexCoverage(reports: readonly RawCoverage[], analyzedPaths: ReadonlySet<string>): CoverageIndex {
  const linesByPath = new Map<string, Map<number, number>>();
  for (const report of reports) {
    for (const [reportedPath, lines] of report) {
      const analyzedPath = matchingAnalyzedPath(reportedPath, analyzedPaths);
      if (!analyzedPath) continue;
      const merged = linesByPath.get(analyzedPath) ?? new Map<number, number>();
      for (const [line, hits] of lines) merged.set(line, Math.max(merged.get(line) ?? 0, hits));
      linesByPath.set(analyzedPath, merged);
    }
  }
  return {
    coveredPaths: new Set(linesByPath.keys()),
    lookup: (location: SourceLocation) => {
      const lines = linesByPath.get(location.path);
      if (!lines) return undefined;
      let coverable = 0;
      let covered = 0;
      for (const [line, hits] of lines) {
        if (line < location.startLine || line > location.endLine) continue;
        coverable++;
        if (hits > 0) covered++;
      }
      return { coverable, covered };
    },
  };
}

function matchingAnalyzedPath(reportedPath: string, analyzedPaths: ReadonlySet<string>): string | undefined {
  const segments = reportedPath.replaceAll('\\', '/').split('/').filter((segment) => segment !== '' && segment !== '.');
  for (let start = 0; start < segments.length; start++) {
    const candidate = segments.slice(start).join('/');
    if (analyzedPaths.has(candidate)) return candidate;
  }
  return undefined;
}
