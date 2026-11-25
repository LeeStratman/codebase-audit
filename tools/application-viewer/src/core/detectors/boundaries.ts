import { ModelIntegrityError } from '../model/index.ts';
import type { CodeModel, DependencyRollup, Relationship, RelationshipId } from '../model/index.ts';
import { dependencyRollups } from './dependencies.ts';
import type { ArchitectureRule, BoundaryViolationIssue, IssueDetector } from './types.ts';

/** One issue per relationship that crosses a forbidden module boundary */
export const boundaryDetector: IssueDetector = {
  kind: 'boundary-violation',
  detect(model, settings) {
    const relationshipsById = new Map(model.relationships.map((relationship) => [relationship.id, relationship]));
    const rollups = dependencyRollups(model, model.moduleRollups, settings.compositionRoots);
    return settings.rules.flatMap((rule) =>
      rollups
        .filter((rollup) => breaksRule(model, rollup, rule))
        .flatMap((rollup) => rollup.relationshipIds.map((id) => violation(model, rule, relationshipOf(relationshipsById, id)))),
    );
  },
};

function breaksRule(model: CodeModel, rollup: DependencyRollup, rule: ArchitectureRule): boolean {
  const fromName = model.get(rollup.from)?.name;
  const toName = model.get(rollup.to)?.name;
  return fromName === rule.from && toName !== undefined && rule.mustNotDependOn.includes(toName);
}

function relationshipOf(relationshipsById: ReadonlyMap<RelationshipId, Relationship>, id: RelationshipId): Relationship {
  const relationship = relationshipsById.get(id);
  if (!relationship) throw new ModelIntegrityError(`Roll-up references unknown relationship "${id}"`);
  return relationship;
}

function violation(model: CodeModel, rule: ArchitectureRule, relationship: Relationship): BoundaryViolationIssue {
  const fromModule = model.get(model.moduleOf(relationship.from))?.name;
  const toModule = model.get(model.moduleOf(relationship.to))?.name;
  const { path, startLine } = relationship.location;
  return {
    kind: 'boundary-violation',
    // Built from content, not the relationship's position, so the ID survives unrelated code changes
    id: `boundary-violation:${rule.id}:${relationship.from}|${relationship.kind}|${relationship.to}@${path}:${startLine}`,
    ruleId: rule.id,
    relationshipId: relationship.id,
    message: `Rule "${rule.id}": ${fromModule} must not depend on ${toModule} (${relationship.kind} at ${path}:${startLine})`,
  };
}
