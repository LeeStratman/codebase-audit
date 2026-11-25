import type { Node, Tree } from 'web-tree-sitter';
import type { CallPattern } from '../../../core/conventions/index.ts';
import type { ElementId, ModelBuilder, RelationshipKind } from '../../../core/model/index.ts';
import type { BindableValue, CallSiteBindings, Hole } from '../shared/bindings.ts';
import { locationOf, syntaxKey } from '../shared/syntax.ts';
import { callSiteFact, foldPhp, matchingPatterns } from './call-facts.ts';
import type { PhpConstantTable } from './constants.ts';
import type { PhpFoldSite } from './call-facts.ts';
import { callArguments, callbacksIn, hookRegistration, isOutsideCallArguments, writtenCallback } from './callbacks.ts';
import type { CallbackType, WrittenCallback } from './callbacks.ts';
import { functionCandidates, resolveClassName } from './names.ts';
import type { NameContext } from './names.ts';
import { NAME_TYPES } from './node-types.ts';
import { PHP_BUILTIN_FUNCTIONS, PHP_BUILTIN_TYPES } from './php-builtins.generated.ts';
import { namespaceScopes } from './scopes.ts';
import type { NamespaceScope } from './scopes.ts';
import { supertypeNames } from './supertypes.ts';
import type { DeclaredPhpFile, PhpSymbolTable } from './symbols.ts';
import { typedParameters } from './type-hints.ts';
import { captured, foreachItem, parameterHoles, singleAssignments, visibleInClosure } from './value-scopes.ts';

const TYPE_DECLARATIONS = new Set(['class_declaration', 'enum_declaration', 'interface_declaration', 'trait_declaration']);
const METHOD_CALLS = new Set(['member_call_expression', 'nullsafe_member_call_expression']);
const CALLS_WITH_ARGUMENTS = new Set(['function_call_expression', ...METHOD_CALLS, 'scoped_call_expression', 'object_creation_expression']);
/** `X::class`, `X::CONST`, `X::$property` */
const CLASS_MEMBER_ACCESS = new Set(['class_constant_access_expression', 'scoped_property_access_expression']);
const PROPERTY_ACCESS = new Set(['member_access_expression', 'nullsafe_member_access_expression']);
/** Named functions and methods see only their own parameters; closures are handled separately */
const FUNCTION_SCOPES = new Set(['function_definition', 'method_declaration']);
const CLOSURES = new Set(['arrow_function', 'anonymous_function']);
const RETURNING_CALLS = new Set(['function_call_expression', 'scoped_call_expression', ...METHOD_CALLS]);
const NO_VARIABLES: ReadonlyMap<string, ElementId> = new Map();
const NO_PARAMETERS: ReadonlyMap<string, Hole> = new Map();
const NO_LISTS: ReadonlyMap<string, BindableValue> = new Map();

/**
 * Where the walk is. `thisType` is undefined inside an anonymous class, whose `$this` is not the enclosing type.
 * `variables` maps a class-typed parameter (`$logger`, with the `$`) to its type, so calls through it can be traced.
 * `parameters` maps the named function's parameters its body never reassigns to the holes its callers fill;
 * `returnsTo` is that function while `return` still means it (not inside a closure); `lists` maps a `foreach` value
 * variable to the list it walks.
 */
interface Site {
  node: Node; owner: ElementId; context: NameContext; thisType: ElementId | undefined; variables: ReadonlyMap<string, ElementId>;
  parameters: ReadonlyMap<string, Hole>; returnsTo: ElementId | undefined; lists: ReadonlyMap<string, BindableValue>;
}

interface CallFacts { patterns: readonly CallPattern[]; constants: PhpConstantTable; bindings: CallSiteBindings; }

/**
 * PHP's own functions and classes (count(), new DateTime) are the language, not dependencies, so they are left
 * out — except as a supertype, where `extends \\Exception` or `implements \\JsonSerializable` says something about the design.
 */
type Builtins = 'keep' | 'drop';

/** Hook callbacks may name WordPress or plugin code (external); other callback-shaped arguments only count in-repo */
type CallbackScope = 'allow-external' | 'in-repo-only';

/**
 * Pass 2: records `use` imports, calls, instantiations, extends/implements/uses-trait, WordPress hook
 * registrations, and references (type hints, `X::class`, `instanceof`, callbacks passed as arguments).
 * Each reference is attributed to the innermost declared element around it, or the file.
 */
export function resolvePhpReferences(
  declared: DeclaredPhpFile, tree: Tree, symbols: PhpSymbolTable, builder: ModelBuilder,
  calls: CallFacts,
): void {
  new PhpReferenceResolver(declared, symbols, builder, calls).resolve(tree);
}

class PhpReferenceResolver {
  private readonly declared: DeclaredPhpFile;
  private readonly symbols: PhpSymbolTable;
  private readonly builder: ModelBuilder;
  private readonly calls: CallFacts;

  constructor(declared: DeclaredPhpFile, symbols: PhpSymbolTable, builder: ModelBuilder, calls: CallFacts) {
    this.declared = declared;
    this.symbols = symbols;
    this.builder = builder;
    this.calls = calls;
  }

  resolve(tree: Tree): void {
    for (const scope of namespaceScopes(tree.rootNode)) {
      this.recordUseImports(scope);
      for (const statement of scope.statements) this.walk(statement, scope.context);
    }
  }

  private recordUseImports(scope: NamespaceScope): void {
    for (const clause of scope.useClauses) {
      const target = clause.kind === 'class' ? this.typeByName(clause.target) : this.functionByName(clause.target);
      this.link({ ...this.topLevel(clause.site, scope.context) }, 'imports', target);
    }
  }

  private walk(statement: Node, context: NameContext): void {
    const pending: Site[] = [this.topLevel(statement, context)];
    while (pending.length > 0) {
      const site = this.enter(pending.pop()!);
      this.record(site);
      for (const child of site.node.namedChildren) pending.push({ ...site, node: child });
    }
  }

  private topLevel(node: Node, context: NameContext): Site {
    return { node, owner: this.declared.fileId, context, thisType: undefined, variables: NO_VARIABLES, parameters: NO_PARAMETERS, returnsTo: undefined, lists: NO_LISTS };
  }

  private enter(site: Site): Site {
    const owner = this.declared.owners.get(syntaxKey(site.node)) ?? site.owner;
    if (site.node.type === 'anonymous_class') return { ...site, owner, thisType: undefined, variables: NO_VARIABLES, parameters: NO_PARAMETERS, returnsTo: undefined, lists: NO_LISTS };
    const declaredType = owner !== site.owner ? this.symbols.enclosingType(owner) : undefined;
    const entered = { ...site, owner, thisType: declaredType ?? site.thisType };
    return { ...entered, variables: this.variablesInside(entered), ...this.valuesInside(entered) };
  }

  /**
   * A declared function's parameters become holes and its `return` is recorded — an anonymous class's methods are not
   * declared, so they get neither, rather than their enclosing method's. A closure hides the parameters it
   * redeclares and doesn't capture, and its `return` is its own. A `foreach` remembers the list its value walks.
   */
  private valuesInside(site: Site): Pick<Site, 'parameters' | 'returnsTo' | 'lists'> {
    const { node } = site;
    if (FUNCTION_SCOPES.has(node.type)) {
      if (!this.declared.owners.has(syntaxKey(node))) return { parameters: NO_PARAMETERS, returnsTo: undefined, lists: NO_LISTS };
      return { parameters: parameterHoles(node, site.owner), returnsTo: site.owner, lists: NO_LISTS };
    }
    if (CLOSURES.has(node.type)) return { parameters: visibleInClosure(node, site.parameters), returnsTo: undefined, lists: site.lists };
    const unchanged = { parameters: site.parameters, returnsTo: site.returnsTo, lists: site.lists };
    return node.type === 'foreach_statement' ? { ...unchanged, lists: this.foreachList(site) } : unchanged;
  }

  private foreachList(site: Site): ReadonlyMap<string, BindableValue> {
    const loop = foreachItem(site.node);
    return loop ? new Map(site.lists).set(loop.item, foldPhp(loop.collection, this.foldSite(site))) : site.lists;
  }

  /**
   * Named functions start fresh; `fn() =>` sees the enclosing variables; `function () use ($a)` sees only what it
   * captures. Each adds its own class-typed parameters. A parameter reassigned in the body is still taken at its hint.
   */
  private variablesInside(site: Site): ReadonlyMap<string, ElementId> {
    const { node } = site;
    let inherited: ReadonlyMap<string, ElementId>;
    if (FUNCTION_SCOPES.has(node.type)) inherited = NO_VARIABLES;
    else if (node.type === 'arrow_function') inherited = site.variables;
    else if (node.type === 'anonymous_function') inherited = captured(node, site.variables);
    else return site.variables;
    const variables = new Map(inherited);
    for (const { name, className } of typedParameters(node)) {
      const typeId = this.typeTarget(className, site);
      if (typeId) variables.set(`$${name}`, typeId);
      else variables.delete(`$${name}`);
    }
    if (FUNCTION_SCOPES.has(node.type)) this.addReturnTypedLocals(node, site, variables);
    return variables;
  }

  /** `$event = self::cron_event();`, assigned once in the function and never a parameter, takes the call's declared return class */
  private addReturnTypedLocals(fn: Node, site: Site, variables: Map<string, ElementId>): void {
    for (const { variable, value } of singleAssignments(fn)) {
      const typeId = RETURNING_CALLS.has(value.type) ? this.returnedType(value, site) : undefined;
      if (typeId) variables.set(variable, typeId);
    }
  }

  private record(site: Site): void {
    const { node } = site;
    if (CALLS_WITH_ARGUMENTS.has(node.type)) {
      this.callbackArguments(site);
      this.recordCallSite(site);
    }
    for (const pattern of matchingPatterns(node, this.calls.patterns)) {
      this.calls.bindings.defer(callSiteFact(node, pattern, site.owner, locationOf(node, this.declared.file.path), this.foldSite(site)));
    }
    if (node.type === 'return_statement' && site.returnsTo) this.recordReturn(site, site.returnsTo);
    else if (node.type === 'array_creation_expression' && isOutsideCallArguments(node)) this.arrayCallback(site);
    if (node.type === 'function_call_expression') this.functionCall(site);
    else if (METHOD_CALLS.has(node.type)) this.instanceMethodCall(site);
    else if (node.type === 'scoped_call_expression') this.staticCall(site);
    else if (node.type === 'object_creation_expression') this.link(site, 'instantiates', this.typeTarget(node.namedChildren[0], site));
    else if (TYPE_DECLARATIONS.has(node.type)) this.typeHierarchy(site);
    else if (node.type === 'named_type') this.link(site, 'references', this.typeTarget(node.namedChildren.find((child) => NAME_TYPES.has(child.type)), site));
    else if (CLASS_MEMBER_ACCESS.has(node.type)) this.link(site, 'references', this.typeTarget(node.namedChildren[0], site));
    else if (isInstanceof(node)) this.link(site, 'references', this.typeTarget(node.childForFieldName('right') ?? undefined, site));
  }

  private functionCall(site: Site): void {
    const callee = site.node.childForFieldName('function');
    if (callee && NAME_TYPES.has(callee.type)) this.link(site, 'calls', this.functionTarget(callee.text, site.context));
  }

  /**
   * A hook registration links its callback as `hooked`. Any other callback-shaped argument — on any kind of call,
   * even inside option arrays — references the function or method it names when that is declared in the repo.
   */
  private callbackArguments(site: Site): void {
    const hook = site.node.type === 'function_call_expression' ? hookRegistration(site.node, site.context.namespace) : undefined;
    if (hook) this.link({ ...site, node: hook.node }, 'hooked', this.callbackTarget(hook.callback, site, 'allow-external'), hook.hookName);
    for (const found of callbacksIn(site.node, site.context.namespace)) {
      if (found.node.id !== hook?.node.id) this.referenceCallback({ ...site, node: found.node }, found.callback);
    }
  }

  /** `'test' => [ self::class, 'run_test' ]` in an array no call receives, e.g. one a filter callback returns */
  private arrayCallback(site: Site): void {
    const callback = writtenCallback(site.node, site.context.namespace);
    if (callback) this.referenceCallback(site, callback);
  }

  /** A method named by a variable (`[ self::class, $read ]`) is resolved once the variable is bound */
  private referenceCallback(site: Site, callback: WrittenCallback): void {
    if (callback.kind === 'function' || typeof callback.method === 'string') {
      this.link(site, 'references', this.callbackTarget(callback, site, 'in-repo-only'));
      return;
    }
    const typeId = this.callbackType(callback.type, site, 'in-repo-only');
    if (!typeId) return;
    this.calls.bindings.defer({
      kind: 'references', from: site.owner, location: locationOf(site.node, this.declared.file.path),
      value: foldPhp(callback.method, this.foldSite(site)),
      targets: (bound) => (bound.kind === 'string' ? [this.symbols.findMethod(typeId, bound.value)].filter((id) => id !== undefined) : []),
    });
  }

  /** Each in-repo call and `new`, with its arguments, so the callee's parameters can be bound from here */
  private recordCallSite(site: Site): void {
    const target = site.node.type === 'object_creation_expression' ? this.constructorOf(site) : this.inRepoCallTarget(site.node, site);
    if (!target) return;
    const args = callArguments(site.node).filter((arg) => !arg.name).map((arg) => foldPhp(arg.value, this.foldSite(site)));
    this.calls.bindings.record(target, args, locationOf(site.node, this.declared.file.path));
  }

  private constructorOf(site: Site): ElementId | undefined {
    const typeId = this.typeTarget(site.node.namedChildren[0], site);
    return typeId && this.symbols.enclosingType(typeId) === typeId ? this.symbols.findMethod(typeId, '__construct') : undefined;
  }

  private recordReturn(site: Site, owner: ElementId): void {
    const value = site.node.namedChildren[0];
    this.calls.bindings.returns(owner, value ? foldPhp(value, this.foldSite(site)) : { kind: 'expression', text: '' });
  }

  /** The function or method declared in the repo that a call reaches, when it can be told without running the code */
  private inRepoCallTarget(call: Node, site: Site): ElementId | undefined {
    const name = call.childForFieldName('name');
    if (call.type === 'function_call_expression') {
      const callee = call.childForFieldName('function');
      if (!callee || !NAME_TYPES.has(callee.type)) return undefined;
      return functionCandidates(callee.text, site.context).map((candidate) => this.symbols.function(candidate)).find((id) => id !== undefined);
    }
    if (name?.type !== 'name') return undefined;
    const typeId = call.type === 'scoped_call_expression'
      ? this.typeTarget(call.childForFieldName('scope') ?? undefined, site)
      : METHOD_CALLS.has(call.type) ? this.instanceType(call.childForFieldName('object'), site) : undefined;
    return typeId && this.symbols.findMethod(typeId, name.text);
  }

  /**
   * Traceable: `$this->m()`, `(new X())->m()`, `$param->m()` for a class-typed parameter, and `$this->prop->m()`
   * for a typed or promoted property. Calls through untyped variables need type information we don't have.
   */
  private instanceMethodCall(site: Site): void {
    const method = site.node.childForFieldName('name');
    if (method?.type !== 'name') return;
    const typeId = this.instanceType(site.node.childForFieldName('object'), site);
    this.link(site, 'calls', typeId && this.methodOf(typeId, method.text));
  }

  private instanceType(object: Node | null, site: Site): ElementId | undefined {
    if (object?.type === 'variable_name') return object.text === '$this' ? site.thisType : site.variables.get(object.text);
    if (object && PROPERTY_ACCESS.has(object.type)) return this.propertyType(object, site);
    if (object && RETURNING_CALLS.has(object.type)) return this.returnedType(object, site);
    const creation = object?.type === 'parenthesized_expression' ? object.namedChildren[0] : object;
    return creation?.type === 'object_creation_expression' ? this.typeTarget(creation.namedChildren[0], site) : undefined;
  }

  /** `X::cron_event()` → the class its declared return type names */
  private returnedType(call: Node, site: Site): ElementId | undefined {
    const fn = this.inRepoCallTarget(call, site);
    const className = fn && this.symbols.returnType(fn);
    return className === undefined ? undefined : this.symbols.type(className);
  }

  /** `$this->logger` → the class its declaration's type hint names */
  private propertyType(access: Node, site: Site): ElementId | undefined {
    const property = access.childForFieldName('name');
    if (access.childForFieldName('object')?.text !== '$this' || property?.type !== 'name' || !site.thisType) return undefined;
    const className = this.symbols.propertyType(site.thisType, property.text);
    return className === undefined ? undefined : this.typeByName(className);
  }

  private staticCall(site: Site): void {
    const method = site.node.childForFieldName('name');
    const scope = site.node.childForFieldName('scope');
    if (method?.type !== 'name') return;
    const list = scope?.type === 'variable_name' ? site.lists.get(scope.text) : undefined;
    if (list) {
      this.dispatch(site, list, method.text);
      return;
    }
    const typeId = this.typeTarget(scope ?? undefined, site);
    if (typeId) this.link(site, 'calls', this.methodOf(typeId, method.text));
  }

  /**
   * `foreach ( self::COMPONENTS as $component ) { $component::register(); }` calls `register` on each listed class
   * that has it — the `is_a( $component, Has_Registration::class, true )` guard around it only skips the others.
   */
  private dispatch(site: Site, list: BindableValue, method: string): void {
    this.calls.bindings.defer({
      kind: 'calls', from: site.owner, location: locationOf(site.node, this.declared.file.path), value: list,
      targets: (bound) => (bound.kind !== 'list' ? [] : bound.items.flatMap((item) => {
        const typeId = item.kind === 'string' ? this.symbols.type(item.value) : undefined;
        const found = typeId && this.symbols.findMethod(typeId, method);
        return found ? [found] : [];
      })),
    });
  }

  private typeHierarchy(site: Site): void {
    const names = supertypeNames(site.node);
    const linkAll = (nodes: Node[], kind: RelationshipKind) => {
      for (const nameNode of nodes) this.link({ ...site, node: nameNode }, kind, this.typeTarget(nameNode, site, 'keep'));
    };
    linkAll(names.extends, 'extends');
    linkAll(names.implements, 'implements');
    linkAll(names.traits, 'uses-trait');
  }

  private foldSite(site: Site): PhpFoldSite {
    return {
      path: this.declared.file.path,
      namespace: site.context.namespace,
      constant: (node) => this.calls.constants.valueAt(node, site.context),
      list: (node) => this.calls.constants.listAt(node, site.context),
      parameter: (node) => this.parameterHole(node, site),
      callTarget: (call) => this.inRepoCallTarget(call, site),
      resolveCallback: (value) => {
        const callback = writtenCallback(value, site.context.namespace);
        return callback && this.callbackTarget(callback, site, 'in-repo-only');
      },
    };
  }

  /** `$p` for the enclosing function's parameter; `$this->p` for a property the class's constructor promotes */
  private parameterHole(node: Node, site: Site): Hole | undefined {
    if (node.type === 'variable_name') return site.parameters.get(node.text);
    const property = node.childForFieldName('name');
    if (node.childForFieldName('object')?.text !== '$this' || property?.type !== 'name' || !site.thisType) return undefined;
    const promoted = this.symbols.promotedParameter(site.thisType, property.text);
    return promoted && { kind: 'parameter', owner: promoted.constructor, index: promoted.index };
  }

  private callbackTarget(callback: WrittenCallback, site: Site, scope: CallbackScope): ElementId | undefined {
    if (callback.kind === 'function') {
      return scope === 'allow-external' ? this.functionByName(callback.name) : this.symbols.function(callback.name);
    }
    const typeId = this.callbackType(callback.type, site, scope);
    if (!typeId || typeof callback.method !== 'string') return undefined;
    const method = this.symbols.findMethod(typeId, callback.method);
    return method ?? (scope === 'allow-external' ? typeId : undefined);
  }

  private callbackType(type: CallbackType, site: Site, scope: CallbackScope): ElementId | undefined {
    if (type.kind === 'enclosing') return site.thisType;
    const name = type.kind === 'literal-name' ? type.name : resolveClassName(type.node.text, site.context);
    return scope === 'allow-external' ? this.typeByName(name) : this.symbols.type(name);
  }

  /** `self`/`static` → enclosing type; `parent` → its in-repo parent; otherwise the resolved class name */
  private typeTarget(nameNode: Node | undefined, site: Site, builtins: Builtins = 'drop'): ElementId | undefined {
    if (!nameNode) return undefined;
    const written = nameNode.text.toLowerCase();
    if (written === 'self' || written === 'static') return site.thisType;
    if (written === 'parent') return site.thisType && this.symbols.parentOf(site.thisType);
    return NAME_TYPES.has(nameNode.type) ? this.typeByName(resolveClassName(nameNode.text, site.context), builtins) : undefined;
  }

  /** In-repo method if found through the type's hierarchy; otherwise the type itself */
  private methodOf(typeId: ElementId, methodName: string): ElementId {
    return this.symbols.findMethod(typeId, methodName) ?? typeId;
  }

  /** An unqualified call inside a namespace falls back to the global function, as PHP does */
  private functionTarget(written: string, context: NameContext): ElementId | undefined {
    const candidates = functionCandidates(written, context);
    const declared = candidates.map((name) => this.symbols.function(name)).find((id) => id !== undefined);
    if (declared) return declared;
    const global = candidates.at(-1)!;
    return PHP_BUILTIN_FUNCTIONS.has(global.toLowerCase()) ? undefined : this.external(global);
  }

  private typeByName(qualifiedName: string, builtins: Builtins = 'drop'): ElementId | undefined {
    const declared = this.symbols.type(qualifiedName);
    if (declared) return declared;
    return builtins === 'drop' && PHP_BUILTIN_TYPES.has(qualifiedName.toLowerCase()) ? undefined : this.external(qualifiedName);
  }

  private functionByName(qualifiedName: string): ElementId | undefined {
    return this.symbols.function(qualifiedName) ?? (PHP_BUILTIN_FUNCTIONS.has(qualifiedName.toLowerCase()) ? undefined : this.external(qualifiedName));
  }

  private external(qualifiedName: string): ElementId {
    return this.builder.ensureExternal('php', this.symbols.externalSpelling(qualifiedName));
  }

  private link(site: Site, kind: RelationshipKind, to: ElementId | undefined, hookName?: string): void {
    if (to === undefined) return;
    this.builder.addRelationship({
      kind, from: site.owner, to, location: locationOf(site.node, this.declared.file.path),
      ...(hookName !== undefined && { hookName }),
    });
  }
}

function isInstanceof(node: Node): boolean {
  return node.type === 'binary_expression' && node.childForFieldName('operator')?.type === 'instanceof';
}
