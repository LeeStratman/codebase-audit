import type { Issue } from '../core/detectors/index.ts';
import type { ElementId, RelationshipId } from '../core/model/index.ts';
import type { ReportIndex } from './report-index.ts';
import type { VisibleGraph } from './visible-graph.ts';

export type IssueKind = Issue['kind'];

export function involvedElementIds(issue: Issue, index: ReportIndex): ElementId[] {
  switch (issue.kind) {
    case 'cycle':
    case 'hidden-coupling': return issue.elementIds;
    case 'boundary-violation': {
      const relationship = index.relationship(issue.relationshipId);
      return relationship ? [relationship.from, relationship.to] : [];
    }
    default: return [issue.elementId];
  }
}

export function involvedRelationshipIds(issue: Issue): RelationshipId[] {
  if (issue.kind === 'cycle' || issue.kind === 'unmatched-endpoint') return issue.relationshipIds;
  if (issue.kind === 'boundary-violation') return [issue.relationshipId];
  return [];
}

/** Every box that must be open for the issue's elements to be on screen */
export function containersToOpen(issue: Issue, index: ReportIndex): ElementId[] {
  return [...new Set(involvedElementIds(issue, index).flatMap((id) => index.ancestorsOrSelf(id).slice(1)))];
}

/** Per visible box: how many issues of each kind involve something drawn in it (each issue counted once per box) */
export function issueBadges(graph: VisibleGraph, issues: readonly Issue[], index: ReportIndex): Map<ElementId, Map<IssueKind, number>> {
  const badges = new Map<ElementId, Map<IssueKind, number>>();
  for (const issue of issues) {
    const boxes = new Set(involvedElementIds(issue, index).map(graph.boxOf).filter((box): box is ElementId => box !== undefined));
    for (const box of boxes) {
      const counts = badges.get(box) ?? new Map<IssueKind, number>();
      counts.set(issue.kind, (counts.get(issue.kind) ?? 0) + 1);
      badges.set(box, counts);
    }
  }
  return badges;
}
