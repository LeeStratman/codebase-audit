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
export type { UnmatchedName } from './named-elements.ts';
export { analyzeCoupling, DEFAULT_COUPLING_THRESHOLDS } from './coupling.ts';
export type { ClassChangeHistory, CouplingAnalysis, CouplingCategory, CouplingThresholds, CoupledPair, CoupledUnit, HistorySkipped, UnitNaming } from './coupling.ts';
export { couplingUnits } from './coupling-units.ts';
export type { CouplingUnitId, CouplingUnits } from './coupling-units.ts';
export { classifyInformationSharing, LINK_KINDS, pairKey, pairKeyString } from './information-sharing.ts';
export type { InformationSharing, LinkKind, PairKey } from './information-sharing.ts';

const DETECTORS: readonly IssueDetector[] = [cycleDetector, boundaryDetector, complexityDetector, changeRiskDetector, deadCodeDetector, unmatchedEndpointDetector];

/** Runs every detector; issues sorted by kind, then ID */
export function detectIssues(model: CodeModel, settings: DetectionSettings): Issue[] {
  return DETECTORS
    .flatMap((detector) => detector.detect(model, settings))
    .sort(compareIssues);
}

/** The report's issue order: by kind, then ID */
export function compareIssues(a: Issue, b: Issue): number {
  return compareStrings(a.kind, b.kind) || compareStrings(a.id, b.id);
}
