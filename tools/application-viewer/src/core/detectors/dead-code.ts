import { matchesGlob } from 'node:path/posix';
import type { CodeModel, Element, ElementId, ElementKind, RelationshipKind } from '../model/index.ts';
import { elementsNamed, isMemberName } from './named-elements.ts';
import type { DeadCodeIssue, IssueDetector, TestOnlyIssue } from './types.ts';

/** Properties and files are excluded: the model records no property-access or include/require relationships */
const CANDIDATE_KINDS: readonly ElementKind[] = ['class', 'interface', 'trait', 'function', 'method'];
const SUPERTYPE_KINDS: readonly RelationshipKind[] = ['extends', 'implements', 'uses-trait'];
/** An import alone uses nothing: the importing code still has to name the interface as a type or call through it */
const NEUTRAL_KINDS: readonly RelationshipKind[] = ['imports'];

/**
 * An element is referenced when anything outside it points at it or at one of its members —
 * exactly when its fan-in is non-zero. Hook registrations count, since they are `hooked` relationships.
 * An unused type is reported once; its members are not reported separately. An interface that classes implement
 * but nothing ever names as a type or calls through is reported too: no code depends on the contract it defines.
 * Code that only tests use (it or one of its members, as with fan-in) is reported as test-only instead of dead:
 * sometimes on purpose, sometimes a test keeping dead code alive.
 */
export const deadCodeDetector: IssueDetector = {
  kind: 'dead-code',
  detect(model, settings) {
    const entryIds = new Set(settings.entryPoints.filter(isMemberName).flatMap((name) => elementsNamed(model, name)).map((element) => element.id));
    const isEntryPoint = (element: Element) => entryIds.has(element.id) || isInEntryFile(element, settings.entryPoints);
    const dead = new Set(model.elements
      .filter((element) => CANDIDATE_KINDS.includes(element.kind))
      .filter((element) => element.metrics.fanIn === 0)
      .filter((element) => !isInvokedByLanguage(element))
      .filter((element) => !isEntryPoint(element))
      .filter((element) => !isReachableByDispatch(model, element))
      .filter((element) => !hasUsedOverride(model, element))
      .map((element) => element.id));
    const usedByTests = (element: Element) => settings.testUses.has(element.id)
      || model.children(element.id).some((member) => settings.testUses.has(member.id));
    const unreferenced = model.elements
      .filter((element) => dead.has(element.id) && !(element.parentId && dead.has(element.parentId)))
      .map((element) => (usedByTests(element) ? testOnlyIssue(element) : deadCodeIssue(element, 'is never referenced')));
    const implementedOnly = model.elements
      .filter((element) => element.kind === 'interface' && !dead.has(element.id))
      .filter((element) => !isEntryPoint(element) && isOnlyImplemented(model, element))
      .map((element) => deadCodeIssue(element, 'is implemented but never used as a type'));
    return [...unreferenced, ...implementedOnly];
  },
};

/** Every use of the interface or its methods from outside it is an `implements` (imports aside) */
function isOnlyImplemented(model: CodeModel, element: Element): boolean {
  const inside = new Set([element.id, ...model.children(element.id).map((member) => member.id)]);
  const uses = [...inside]
    .flatMap((id) => model.incoming(id))
    .filter((relationship) => !inside.has(relationship.from) && !NEUTRAL_KINDS.includes(relationship.kind));
  return uses.length > 0 && uses.every((relationship) => relationship.kind === 'implements');
}

/** PHP magic methods (__construct, __toString, …) and JS/TS constructors are called implicitly by the runtime */
function isInvokedByLanguage(element: Element): boolean {
  if (element.kind !== 'method') return false;
  return element.language === 'php' ? element.name.startsWith('__') : element.name === 'constructor';
}

function isInEntryFile(element: Element, entryPoints: readonly string[]): boolean {
  const path = element.location?.path;
  return path !== undefined && entryPoints.some((pattern) => !isMemberName(pattern) && matchesGlob(path, pattern));
}

/**
 * Calls through a base type can't be traced without type information, so a method is presumed reachable when it
 * declares an interface contract, overrides or implements a supertype's method, or (unless private) belongs to a
 * type built on code outside the repo — e.g. `widget()` in a class extending WordPress's WP_Widget.
 */
function isReachableByDispatch(model: CodeModel, element: Element): boolean {
  if (element.kind !== 'method' || !element.parentId) return false;
  const owner = model.get(element.parentId);
  if (owner?.kind === 'interface') return true;
  const supertypes = supertypesOf(model, element.parentId);
  if (element.visibility !== 'private' && supertypes.some((id) => model.get(id)?.kind === 'external')) return true;
  return supertypes.some((id) => model.children(id).some((member) => member.kind === 'method' && sameMethodName(member, element)));
}

/**
 * A base-class method (abstract or not) that a subclass overrides, when that override is called: callers hold the
 * subclass, but the base declaration is the contract they rely on. If no override is called, the base method is
 * still reported (the overrides themselves are covered by isReachableByDispatch).
 */
function hasUsedOverride(model: CodeModel, element: Element): boolean {
  if (element.kind !== 'method' || !element.parentId) return false;
  return subtypesOf(model, element.parentId).some((id) => model.children(id)
    .some((member) => member.kind === 'method' && member.metrics.fanIn > 0 && sameMethodName(member, element)));
}

function subtypesOf(model: CodeModel, typeId: ElementId): ElementId[] {
  const found = new Set<ElementId>();
  const pending = [typeId];
  while (pending.length > 0) {
    for (const relationship of model.incoming(pending.pop()!)) {
      if (!SUPERTYPE_KINDS.includes(relationship.kind) || found.has(relationship.from)) continue;
      found.add(relationship.from);
      pending.push(relationship.from);
    }
  }
  return [...found];
}

function supertypesOf(model: CodeModel, typeId: ElementId): ElementId[] {
  const found = new Set<ElementId>();
  const pending = [typeId];
  while (pending.length > 0) {
    for (const relationship of model.outgoing(pending.pop()!)) {
      if (!SUPERTYPE_KINDS.includes(relationship.kind) || found.has(relationship.to)) continue;
      found.add(relationship.to);
      pending.push(relationship.to);
    }
  }
  return [...found];
}

/** PHP method names are case-insensitive */
function sameMethodName(a: Element, b: Element): boolean {
  return a.language === 'php' ? a.name.toLowerCase() === b.name.toLowerCase() : a.name === b.name;
}

function testOnlyIssue(element: Element): TestOnlyIssue {
  return {
    kind: 'test-only',
    id: `test-only:${element.id}`,
    elementId: element.id,
    message: `${element.kind} ${element.qualifiedName} is used only by tests`,
  };
}

function deadCodeIssue(element: Element, finding: string): DeadCodeIssue {
  return {
    kind: 'dead-code',
    id: `dead-code:${element.id}`,
    elementId: element.id,
    message: `${element.kind} ${element.qualifiedName} ${finding}`,
  };
}
