import type { Issue } from '../core/detectors/index.ts';
import type { CodeModel, ElementId, RelationshipId } from '../core/model/index.ts';

/**
 * Where a finding sits in the source, for tools that link to it: the code an issue names, or, for an issue made of
 * links (a cycle, a broken layer rule, calls to a missing route), the line each link is written on.
 */
export interface IssueLocation {
  path: string;
  startLine: number;
  endLine: number;
  /** what this location is: the element's qualified name, or for a link the file or element it reaches */
  label: string;
  /** set on a link: the file the code at this location depends on */
  to?: string;
}

export type LocatedIssue = Issue & { locations: IssueLocation[] };

/** Every issue with its locations, for the JSON summary; an issue whose code has no location gets an empty list */
export function withLocations(model: CodeModel, issues: readonly Issue[]): LocatedIssue[] {
  return issues.map((issue) => ({ ...issue, locations: issueLocations(model, issue) }));
}

function issueLocations(model: CodeModel, issue: Issue): IssueLocation[] {
  switch (issue.kind) {
    case 'cycle': return links(model, issue.relationshipIds);
    case 'boundary-violation': return links(model, [issue.relationshipId]);
    case 'unmatched-endpoint': return [...elements(model, [issue.elementId]), ...links(model, issue.relationshipIds)];
    case 'hidden-coupling': return elements(model, issue.elementIds);
    default: return elements(model, [issue.elementId]);
  }
}

function elements(model: CodeModel, ids: readonly ElementId[]): IssueLocation[] {
  return ids.flatMap((id) => {
    const element = model.get(id);
    return element?.location ? [{ ...element.location, label: element.qualifiedName }] : [];
  });
}

/** A link's own line, labelled with the file (or, outside files, the element) it reaches */
function links(model: CodeModel, ids: readonly RelationshipId[]): IssueLocation[] {
  const wanted = new Set(ids);
  return model.relationships.filter((relationship) => wanted.has(relationship.id)).map((relationship) => {
    const target = model.get(relationship.to);
    const to = target?.location?.path;
    return { ...relationship.location, label: to ?? target?.qualifiedName ?? relationship.to, ...(to && { to }) };
  });
}
