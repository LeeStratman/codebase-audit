import { compareStrings } from '../model/index.ts';
import type { CodeModel } from '../model/index.ts';
import { boundaryDetector } from './boundaries.ts';
import { changeRiskDetector } from './change-risk.ts';
import { complexityDetector } from './complexity.ts';
import { cycleDetector } from './cycles.ts';
import { deadCodeDetector } from './dead-code.ts';
import { unmatchedEndpointDetector } from './unmatched-endpoints.ts';
import type { DetectionSettings, Issue, IssueDetector } from './types.ts';

export * from './types.ts';
export { dependencyMetrics } from './dependency-metrics.ts';
export type { DependencyMetrics } from './dependency-metrics.ts';
export { elementsNamed, MEMBER_SEPARATOR, unmatchedNames } from './named-elements.ts';

const DETECTORS: readonly IssueDetector[] = [cycleDetector, boundaryDetector, complexityDetector, changeRiskDetector, deadCodeDetector, unmatchedEndpointDetector];

/** Runs every detector; issues sorted by kind, then ID */
export function detectIssues(model: CodeModel, settings: DetectionSettings): Issue[] {
  return DETECTORS
    .flatMap((detector) => detector.detect(model, settings))
    .sort((a, b) => compareStrings(a.kind, b.kind) || compareStrings(a.id, b.id));
}
