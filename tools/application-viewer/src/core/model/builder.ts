import { createCodeModel } from './code-model.ts';
import { coverageMetrics } from './coverage-metrics.ts';
import { computeFanCounts } from './fan-metrics.ts';
import { createHierarchy } from './hierarchy.ts';
import { compareStrings, externalElementId, relationshipIdAt } from './ids.ts';
import { withArchitecture } from './architecture-elements.ts';
import { ROLLUP_LEVELS, rollUp } from './rollups.ts';
import { assertValidStructure } from './structure-validation.ts';
import { ModelIntegrityError } from './types.ts';
import type {
  CodeModel, Element, ElementId, ElementInput, FreezeOptions, Language,
  ModelBuilder, ModuleConfig, Relationship, RelationshipInput,
} from './types.ts';

export function createModelBuilder(): ModelBuilder {
  const elements = new Map<ElementId, ElementInput>();
  const relationships: RelationshipInput[] = [];
  let frozen = false;

  function assertOpen(): void {
    if (frozen) throw new ModelIntegrityError('Model builder is already frozen');
  }

  return {
    addElement(element) {
      assertOpen();
      if (elements.has(element.id)) throw new ModelIntegrityError(`Duplicate element "${element.id}"`);
      elements.set(element.id, element);
    },
    addRelationship(relationship) {
      assertOpen();
      relationships.push(relationship);
    },
    ensureExternal(language, qualifiedName) {
      assertOpen();
      const id = externalElementId(language, qualifiedName);
      if (!elements.has(id)) elements.set(id, externalElement(id, language, qualifiedName));
      return id;
    },
    markExported(id, name) {
      assertOpen();
      const element = elements.get(id);
      // Exports resolve after the declarations are added (a barrel re-export may name a class declared later),
      // so this arrives second. An id outside the model (a package's export) is nothing to record.
      if (element && element.exportedAs === undefined) elements.set(id, { ...element, exportedAs: name });
    },
    markPublished(id) {
      assertOpen();
      const element = elements.get(id);
      if (element && element.published !== true) elements.set(id, { ...element, published: true });
    },
    freeze(modules, options = {}) {
      assertOpen();
      frozen = true;
      return freezeModel(elements, relationships, modules, options);
    },
  };
}

function externalElement(id: ElementId, language: Language, qualifiedName: string): ElementInput {
  return { id, kind: 'external', name: qualifiedName, qualifiedName, language, metrics: { lines: 0 } };
}

function freezeModel(
  rawElements: ReadonlyMap<ElementId, ElementInput>,
  rawRelationships: readonly RelationshipInput[],
  modules: ModuleConfig,
  options: FreezeOptions,
): CodeModel {
  const { elements: elementInputs, relationships: allRelationships } = withArchitecture(rawElements, rawRelationships, modules, options);
  assertValidStructure(elementInputs, allRelationships);

  const hierarchy = createHierarchy([...elementInputs.values()]);
  const relationships = assignRelationshipIds(allRelationships);
  const fanCounts = computeFanCounts(relationships, hierarchy, (id) => elementInputs.get(id)?.kind === 'external');

  const elements = [...elementInputs.values()]
    .map((input) => Object.freeze<Element>({
      ...input,
      ...(input.location && { location: Object.freeze({ ...input.location }) }),
      metrics: Object.freeze({ ...input.metrics, fanIn: 0, fanOut: 0, ...fanCounts.get(input.id), ...coverageMetrics(input, options.coverage) }),
    }))
    .sort((a, b) => compareStrings(a.id, b.id));

  return createCodeModel({
    elements,
    relationships,
    moduleRollups: rollUp(relationships, hierarchy, ROLLUP_LEVELS.module),
    fileRollups: rollUp(relationships, hierarchy, ROLLUP_LEVELS.file),
    containerRollups: rollUp(relationships, hierarchy, ROLLUP_LEVELS.container),
    contextRollups: rollUp(relationships, hierarchy, ROLLUP_LEVELS.context),
    hierarchy,
  });
}

/** IDs follow content order, not insertion order, so analyzer scheduling can never change them */
function assignRelationshipIds(relationships: readonly RelationshipInput[]): Relationship[] {
  return [...relationships]
    .sort(compareRelationshipContent)
    .map((relationship, index) => Object.freeze({
      ...relationship,
      location: Object.freeze({ ...relationship.location }),
      id: relationshipIdAt(index),
    }));
}

function compareRelationshipContent(a: RelationshipInput, b: RelationshipInput): number {
  return compareStrings(a.from, b.from)
    || compareStrings(a.to, b.to)
    || compareStrings(a.kind, b.kind)
    || compareStrings(a.location.path, b.location.path)
    || a.location.startLine - b.location.startLine
    || a.location.endLine - b.location.endLine
    || compareStrings(a.hookName ?? '', b.hookName ?? '')
    || compareStrings(a.detail ?? '', b.detail ?? '');
}
