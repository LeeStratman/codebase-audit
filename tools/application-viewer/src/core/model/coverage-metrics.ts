import type { CoverageLookup, ElementInput, ElementMetrics } from './types.ts';

type CoverageMetrics = Pick<ElementMetrics, 'lineCoverage' | 'crap'>;

/**
 * Line coverage and CRAP score for a function or method. Nothing when the coverage data has no executable lines
 * for it — unknown is not the same as untested, and must not be reported as risky.
 */
export function coverageMetrics(input: ElementInput, coverage: CoverageLookup | undefined): CoverageMetrics {
  const complexity = input.metrics.cyclomaticComplexity;
  if (!coverage || !input.location || complexity === undefined) return {};
  const lines = coverage(input.location);
  if (!lines || lines.coverable === 0) return {};
  const lineCoverage = lines.covered / lines.coverable;
  return { lineCoverage, crap: roundTo2(complexity ** 2 * (1 - lineCoverage) ** 3 + complexity) };
}

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}
