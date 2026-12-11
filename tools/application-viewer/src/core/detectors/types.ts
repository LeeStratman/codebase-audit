import type { CodeModel, ElementId, RelationshipId } from '../model/index.ts';

export interface ArchitectureRule {
  id: string;
  description?: string;
  /** module name */
  from: string;
  /** module names */
  mustNotDependOn: string[];
}

export interface Thresholds {
  cyclomaticComplexity: number;
  functionLines: number;
  classLines: number;
  fanOut: number;
  /** CRAP score above which a function or method is change risk; only checked where coverage data exists */
  crap: number;
}

export const DEFAULT_THRESHOLDS: Readonly<Thresholds> = Object.freeze({
  cyclomaticComplexity: 10,
  functionLines: 60,
  classLines: 500,
  fanOut: 20,
  crap: 30,
});

export interface DetectionSettings {
  rules: ArchitectureRule[];
  thresholds: Thresholds;
  /** file globs, whose elements are never dead code, or `Class::method` names (see elementsNamed) */
  entryPoints: string[];
  /** classes that wire the application together (see elementsNamed): their dependencies count for no cycle, boundary or fan-out issue */
  compositionRoots: string[];
  /** application elements that test code uses: one otherwise unreferenced is used only by tests, not dead */
  testUses: ReadonlySet<ElementId>;
}

interface IssueBase { id: string; message: string; }

export interface CycleIssue extends IssueBase {
  kind: 'cycle';
  level: 'module' | 'file';
  /** the loop, in order, starting from the lowest ID */
  elementIds: ElementId[];
  relationshipIds: RelationshipId[];
}

export interface BoundaryViolationIssue extends IssueBase {
  kind: 'boundary-violation';
  ruleId: string;
  relationshipId: RelationshipId;
}

export interface ComplexityHotspotIssue extends IssueBase {
  kind: 'complexity-hotspot';
  elementId: ElementId;
  metric: keyof Thresholds;
  value: number;
  threshold: number;
}

/** Complex and poorly tested: likely to break when changed */
export interface ChangeRiskIssue extends IssueBase {
  kind: 'change-risk';
  elementId: ElementId;
  crap: number;
  cyclomaticComplexity: number;
  lineCoverage: number;
  threshold: number;
}

export interface DeadCodeIssue extends IssueBase {
  kind: 'dead-code';
  elementId: ElementId;
}

/** Nothing in the application references it, but tests do: kept alive by tests, on purpose or by accident */
export interface TestOnlyIssue extends IssueBase {
  kind: 'test-only';
  elementId: ElementId;
}

/** Client code calls a REST route nothing registers, or a registered route nothing in the repo calls */
export interface UnmatchedEndpointIssue extends IssueBase {
  kind: 'unmatched-endpoint';
  side: 'call-without-route' | 'route-without-call';
  /** the endpoint element */
  elementId: ElementId;
  /** the calls to an unregistered route; empty for a route nobody calls */
  relationshipIds: RelationshipId[];
}

/** Two classes that keep changing together with no link in code between them */
export interface HiddenCouplingIssue extends IssueBase {
  kind: 'hidden-coupling';
  /** the pair, lower ID first */
  elementIds: [ElementId, ElementId];
  together: number;
  /** together ÷ the less-changed one's changes, 0–1 */
  share: number;
}

export type Issue = CycleIssue | BoundaryViolationIssue | ComplexityHotspotIssue | ChangeRiskIssue | DeadCodeIssue | UnmatchedEndpointIssue
  | HiddenCouplingIssue | TestOnlyIssue;

export interface IssueDetector {
  readonly kind: Issue['kind'];
  detect(model: CodeModel, settings: DetectionSettings): Issue[];
}
