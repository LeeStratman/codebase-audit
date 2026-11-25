import type { ElementId } from '../../../core/model/index.ts';
import type { SyntaxKey } from '../shared/syntax.ts';
import type { SourceFile } from '../types.ts';
import type { NameContext } from './names.ts';
import type { SupertypeNames } from './supertypes.ts';

/** What pass 1 learns about one PHP file; pass 2 re-parses the file and resolves references against it */
export interface DeclaredPhpFile {
  file: SourceFile;
  fileId: ElementId;
  /** each declaration's syntax node → the element it declares; references inside are attributed to it */
  owners: Map<SyntaxKey, ElementId>;
}

/** Plain text rather than syntax nodes: the file's tree is freed before supertypes are linked */
export interface DeclaredType { id: ElementId; context: NameContext; isInterface: boolean; supertypeNames: SupertypeNames<string>; }

/** A type's in-repo supertypes, kept apart because PHP searches them in a fixed order */
export interface Supertypes { parent?: ElementId; traits: ElementId[]; interfaces: ElementId[]; }

/** `__construct(private string $hook)`: `$this->hook` holds the constructor's parameter at `index` */
export interface PromotedParameter { constructor: ElementId; index: number; }

/**
 * Repo-wide PHP symbols. PHP class and function names are case-insensitive, so lookups use lowercased
 * fully qualified names. When several files declare the same name (two themes built on one starter, an app copied
 * into a subfolder), a lookup made while resolving a file picks the copy sharing the most folders with that file;
 * otherwise, and on a tie, the first file by path wins.
 */
export class PhpSymbolTable {
  /** every declaration of each name, in path order */
  private readonly typesByName = new Map<string, ElementId[]>();
  private readonly functionsByName = new Map<string, ElementId[]>();
  /** the file whose references are being resolved, so duplicate names resolve to the nearest copy */
  private fromPath: string | undefined;
  private readonly membersByType = new Map<ElementId, Map<string, ElementId>>();
  private readonly typeOfMember = new Map<ElementId, ElementId>();
  private readonly supertypesByType = new Map<ElementId, Supertypes>();
  private readonly externalSpellings = new Map<string, string>();
  /** type → property name (no `$`, case-sensitive like PHP properties) → qualified class name from its type hint */
  private readonly propertyTypesByType = new Map<ElementId, Map<string, string>>();
  /** function or method → qualified class name its declared return type gives */
  private readonly returnTypes = new Map<ElementId, string>();
  /** type → promoted property name → its constructor and the parameter's position */
  private readonly promotedByType = new Map<ElementId, Map<string, PromotedParameter>>();
  readonly declaredTypes: DeclaredType[] = [];

  addType(qualifiedName: string, declared: DeclaredType): void {
    addCandidate(this.typesByName, qualifiedName, declared.id);
    this.membersByType.set(declared.id, new Map());
    this.declaredTypes.push(declared);
  }

  addFunction(qualifiedName: string, id: ElementId): void {
    addCandidate(this.functionsByName, qualifiedName, id);
  }

  addMember(typeId: ElementId, memberName: string, id: ElementId): void {
    this.membersByType.get(typeId)?.set(memberName.toLowerCase(), id);
    this.typeOfMember.set(id, typeId);
  }

  addPropertyType(typeId: ElementId, propertyName: string, qualifiedClassName: string): void {
    const properties = this.propertyTypesByType.get(typeId) ?? new Map<string, string>();
    if (!properties.has(propertyName)) properties.set(propertyName, qualifiedClassName);
    this.propertyTypesByType.set(typeId, properties);
  }

  /** The class a typed property holds, searched like a method: the type itself, its traits, then up the parent chain */
  propertyType(typeId: ElementId, propertyName: string, visited = new Set<ElementId>()): string | undefined {
    if (visited.has(typeId)) return undefined;
    visited.add(typeId);
    const own = this.propertyTypesByType.get(typeId)?.get(propertyName);
    if (own) return own;
    const supertypes = this.supertypesByType.get(typeId);
    for (const next of [...(supertypes?.traits ?? []), ...(supertypes?.parent ? [supertypes.parent] : [])]) {
      const found = this.propertyType(next, propertyName, visited);
      if (found) return found;
    }
    return undefined;
  }

  addReturnType(fn: ElementId, qualifiedClassName: string): void {
    this.returnTypes.set(fn, qualifiedClassName);
  }

  returnType(fn: ElementId): string | undefined {
    return this.returnTypes.get(fn);
  }

  addPromotedParameter(typeId: ElementId, propertyName: string, parameter: PromotedParameter): void {
    const promoted = this.promotedByType.get(typeId) ?? new Map<string, PromotedParameter>();
    promoted.set(propertyName, parameter);
    this.promotedByType.set(typeId, promoted);
  }

  /** Only the type's own constructor: a subclass's constructor may pass anything up */
  promotedParameter(typeId: ElementId, propertyName: string): PromotedParameter | undefined {
    return this.promotedByType.get(typeId)?.get(propertyName);
  }

  setSupertypes(typeId: ElementId, supertypes: Supertypes): void {
    this.supertypesByType.set(typeId, supertypes);
  }

  /** Set while resolving one file's references (or one type's supertypes); undefined means "first by path" */
  resolvingFrom(path: string | undefined): void {
    this.fromPath = path;
  }

  type(qualifiedName: string): ElementId | undefined {
    return nearest(this.typesByName.get(qualifiedName.toLowerCase()), this.fromPath);
  }

  function(qualifiedName: string): ElementId | undefined {
    return nearest(this.functionsByName.get(qualifiedName.toLowerCase()), this.fromPath);
  }

  parentOf(typeId: ElementId): ElementId | undefined {
    return this.supertypesByType.get(typeId)?.parent;
  }

  /** The type an element belongs to: itself if it is a type, its type if it is a member */
  enclosingType(id: ElementId): ElementId | undefined {
    return this.membersByType.has(id) ? id : this.typeOfMember.get(id);
  }

  /**
   * One spelling per case-insensitive external name (the first one met, in path order), so `new WP_Query`
   * and `new wp_query` land on the same external node.
   */
  externalSpelling(qualifiedName: string): string {
    const key = qualifiedName.toLowerCase();
    if (!this.externalSpellings.has(key)) this.externalSpellings.set(key, qualifiedName);
    return this.externalSpellings.get(key)!;
  }

  /**
   * PHP's lookup order: the type's own methods, then its traits, then up the parent chain. Interfaces only
   * declare methods, so they are searched last — the concrete method that actually runs always wins.
   */
  findMethod(typeId: ElementId, methodName: string): ElementId | undefined {
    const name = methodName.toLowerCase();
    return this.findConcrete(typeId, name, new Set()) ?? this.findInInterfaces(typeId, name, new Set());
  }

  private findConcrete(typeId: ElementId, name: string, visited: Set<ElementId>): ElementId | undefined {
    if (visited.has(typeId)) return undefined;
    visited.add(typeId);
    const own = this.membersByType.get(typeId)?.get(name);
    if (own) return own;
    const supertypes = this.supertypesByType.get(typeId);
    for (const trait of supertypes?.traits ?? []) {
      const found = this.findConcrete(trait, name, visited);
      if (found) return found;
    }
    return supertypes?.parent && this.findConcrete(supertypes.parent, name, visited);
  }

  private findInInterfaces(typeId: ElementId, name: string, visited: Set<ElementId>): ElementId | undefined {
    if (visited.has(typeId)) return undefined;
    visited.add(typeId);
    const supertypes = this.supertypesByType.get(typeId);
    for (const next of [...(supertypes?.interfaces ?? []), ...(supertypes?.traits ?? []), ...(supertypes?.parent ? [supertypes.parent] : [])]) {
      const found = this.membersByType.get(next)?.get(name) ?? this.findInInterfaces(next, name, visited);
      if (found) return found;
    }
    return undefined;
  }
}

function addCandidate(byName: Map<string, ElementId[]>, qualifiedName: string, id: ElementId): void {
  const candidates = byName.get(qualifiedName.toLowerCase()) ?? [];
  if (!candidates.includes(id)) candidates.push(id);
  byName.set(qualifiedName.toLowerCase(), candidates);
}

/** The candidate whose file shares the most leading folders with `fromPath`; the first one on a tie */
function nearest(candidates: readonly ElementId[] | undefined, fromPath: string | undefined): ElementId | undefined {
  if (!candidates || candidates.length <= 1 || fromPath === undefined) return candidates?.[0];
  const from = folders(fromPath);
  let best = candidates[0]!;
  let bestShared = -1;
  for (const candidate of candidates) {
    const shared = sharedPrefixLength(from, folders(pathOfElement(candidate)));
    if (shared > bestShared) [best, bestShared] = [candidate, shared];
  }
  return best;
}

function folders(path: string): string[] {
  return path.split('/').slice(0, -1);
}

function sharedPrefixLength(a: readonly string[], b: readonly string[]): number {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) length++;
  return length;
}

/** The file path inside a symbol ID (`php:path#Name`), undoing the ID's escaping of '#' and '%' */
export function pathOfElement(id: ElementId): string {
  const start = id.indexOf(':') + 1;
  const end = id.indexOf('#', start);
  return id.slice(start, end === -1 ? undefined : end).replaceAll('%23', '#').replaceAll('%25', '%');
}
