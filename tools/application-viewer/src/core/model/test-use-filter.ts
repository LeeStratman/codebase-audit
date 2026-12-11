import { externalElementId } from './ids.ts';
import type { ElementId, ElementInput, ElementKind, Language, ModelBuilder, RelationshipKind } from './types.ts';

export interface TestUseFilter {
  /**
   * What the analyzers write to. Application code passes through to the target builder; test declarations, links
   * made in test files, and outside code (e.g. PHPUnit's TestCase) that only test code uses never reach it.
   */
  readonly builder: ModelBuilder;
  /** Application elements a test file links to (imports aside). Complete once every analyzer has finished. */
  testUses(): ReadonlySet<ElementId>;
}

/** An import alone uses nothing, as in the dead-code detector: the test still has to call or name what it imports */
const NEUTRAL_KINDS: readonly RelationshipKind[] = ['imports'];
/** Outside code is one node per type or function: the analyzers link a call to an outside method to its class */
const MEMBER_KINDS: readonly ElementKind[] = ['method', 'property'];

/**
 * Tests are parsed with the application code so their calls resolve like any other, then kept out of the model.
 * Outside code is added only when a link from application code first reaches it: analyzers ask for an outside
 * element's ID just before linking to it, and the ID depends only on its name, so holding the element back changes
 * nothing for them. Tests often declare stand-ins for outside code (a `WP_CLI` class, a plugin's functions); with
 * the tests parsed, application calls resolve to those stand-ins, so they are linked to the outside element of the
 * same name instead, exactly as they would be without the tests.
 */
export function createTestUseFilter(target: ModelBuilder, isTestFile: (path: string) => boolean): TestUseFilter {
  const testElements = new Map<ElementId, ElementInput>();
  const requestedExternals = new Map<ElementId, { language: Language; qualifiedName: string }>();
  const uses = new Set<ElementId>();
  const isApplicationCode = (id: ElementId) => !testElements.has(id) && !requestedExternals.has(id);

  const builder: ModelBuilder = {
    addElement(element) {
      if (element.location && isTestFile(element.location.path)) testElements.set(element.id, element);
      else target.addElement(element);
    },
    addRelationship(relationship) {
      if (isTestFile(relationship.location.path) || testElements.has(relationship.from)) {
        if (isApplicationCode(relationship.to) && !NEUTRAL_KINDS.includes(relationship.kind)) uses.add(relationship.to);
        return;
      }
      const standIn = testElements.get(relationship.to);
      if (standIn) {
        const outside = outsideElementFor(standIn);
        if (outside) target.addRelationship({ ...relationship, to: outside });
        return;
      }
      for (const id of [relationship.from, relationship.to]) {
        const external = requestedExternals.get(id);
        if (external) target.ensureExternal(external.language, external.qualifiedName);
      }
      target.addRelationship(relationship);
    },
    ensureExternal(language, qualifiedName) {
      const id = externalElementId(language, qualifiedName);
      requestedExternals.set(id, { language, qualifiedName });
      return id;
    },
    markExported(id, name) {
      if (!testElements.has(id)) target.markExported(id, name);
    },
    markPublished(id) {
      if (!testElements.has(id)) target.markPublished(id);
    },
    freeze(modules, options) {
      return target.freeze(modules, options);
    },
  };

  /** The outside element a test stand-in replaces: its own type or function, never a file */
  function outsideElementFor(element: ElementInput): ElementId | undefined {
    let declared: ElementInput | undefined = element;
    while (declared && MEMBER_KINDS.includes(declared.kind)) declared = declared.parentId ? testElements.get(declared.parentId) : undefined;
    if (!declared?.language || declared.kind === 'file') return undefined;
    return target.ensureExternal(declared.language, declared.qualifiedName);
  }

  return { builder, testUses: () => uses };
}
