import type { Node, Tree } from 'web-tree-sitter';
import type { CallPattern } from '../../../core/conventions/index.ts';
import type { ElementId, ModelBuilder, RelationshipKind } from '../../../core/model/index.ts';
import type { BindableValue, CallSiteBindings, Hole } from '../shared/bindings.ts';
import { locationOf, syntaxKey } from '../shared/syntax.ts';
import { callSiteFact, fileConstants, foldTs, localConstantValue, matchingPatterns } from './call-facts.ts';
import type { TsFoldSite } from './call-facts.ts';
import type { Binding, DeclaredFile, ProjectIndex } from './declared-file.ts';
import type { TypeFacts } from './type-facts.ts';
import { exportOrModule, importTarget, requiredSpecifier, wholeModule } from './imports.ts';
import { calleeOf, CLASS_TYPES, FUNCTION_SCOPE_TYPES, THIS_REBINDING_TYPES } from './node-types.ts';
import { namesDeclaredIn, typedLocals } from './scopes.ts';
import { stringValue } from './string-literal.ts';
import { annotatedType, parameterNames, returnedListType, typedFields, typedParameters } from './type-annotations.ts';

const JSX_ELEMENT_TYPES = new Set(['jsx_opening_element', 'jsx_self_closing_element']);
const TYPE_REFERENCE_TYPES = new Set(['type_identifier', 'identifier', 'generic_type', 'nested_type_identifier', 'member_expression']);
const HERITAGE_CLAUSES = new Set(['extends_clause', 'implements_clause', 'extends_type_clause']);
const VALUE_NODE_TYPES = new Set(['identifier', 'shorthand_property_identifier', 'member_expression']);
const TYPE_DECLARATIONS = new Set([
  'class_declaration', 'abstract_class_declaration', 'interface_declaration', 'type_alias_declaration', 'enum_declaration', 'type_parameter',
]);

/** Places where a name is used as a value: passed, stored, returned, spread or given to a JSX attribute */
const VALUE_CONTAINERS = new Set(['arguments', 'array', 'object', 'return_statement', 'spread_element', 'jsx_expression']);
const VALUE_FIELDS: Readonly<Record<string, string>> = { variable_declarator: 'value', assignment_expression: 'right', pair: 'value' };

const ASSIGNMENTS = ['assignment_expression', 'augmented_assignment_expression'];

/**
 * Where the walk is: who owns the code, which names local scopes shadow, which class `this` means, and which
 * parameters in scope are annotated with an in-repo class or interface (so calls through them can be traced).
 * `parameters` maps the declared function's parameters its body never reassigns to the holes its callers fill;
 * `returnsTo` is that function while `return` still means it; `listType` is `T` when it returns `T[]`.
 */
interface Frame {
  node: Node; owner: ElementId; shadowed: ReadonlySet<string>; thisClass: ElementId | undefined;
  typed: ReadonlyMap<string, ElementId>;
  parameters: ReadonlyMap<string, Hole>; returnsTo: ElementId | undefined; listType: ElementId | undefined;
}

interface CallFacts { patterns: readonly CallPattern[]; bindings: CallSiteBindings; }

/**
 * Pass 2b: walks the file and records calls, instantiations, JSX component use, extends and implements,
 * `require(...)` / dynamic `import(...)`, and references: type annotations and values passed as functions.
 * Each reference is attributed to the innermost declared element around it (or the file for top-level code).
 */
export function resolveReferences(
  declared: DeclaredFile,
  tree: Tree,
  bindings: ReadonlyMap<string, Binding>,
  index: ProjectIndex,
  types: TypeFacts,
  builder: ModelBuilder,
  calls: CallFacts,
): void {
  new TsReferenceResolver(declared, bindings, index, types, builder, calls).resolve(tree);
}

class TsReferenceResolver {
  private readonly declared: DeclaredFile;
  private readonly bindings: ReadonlyMap<string, Binding>;
  private readonly index: ProjectIndex;
  private readonly types: TypeFacts;
  private readonly builder: ModelBuilder;
  /** class → field name → the in-repo class or interface its annotation names */
  private readonly fieldTypes = new Map<ElementId, Map<string, ElementId>>();
  private readonly calls: CallFacts;
  private constants: ReadonlyMap<string, BindableValue> = new Map();

  constructor(
    declared: DeclaredFile, bindings: ReadonlyMap<string, Binding>, index: ProjectIndex, types: TypeFacts, builder: ModelBuilder,
    calls: CallFacts,
  ) {
    this.types = types;
    this.declared = declared;
    this.bindings = bindings;
    this.index = index;
    this.builder = builder;
    this.calls = calls;
  }

  resolve(tree: Tree): void {
    this.constants = fileConstants(tree.rootNode);
    const root: Frame = {
      node: tree.rootNode, owner: this.declared.fileId, shadowed: new Set(), thisClass: undefined, typed: new Map(),
      parameters: new Map(), returnsTo: undefined, listType: undefined,
    };
    const moduleTyped = new Map<string, ElementId>();
    this.addTypedLocals(tree.rootNode, moduleTyped, root);
    const pending: Frame[] = [{ ...root, typed: moduleTyped }];
    while (pending.length > 0) {
      const frame = this.enter(pending.pop()!);
      this.recordReference(frame);
      for (const child of frame.node.namedChildren) pending.push({ ...frame, node: child });
    }
  }

  /** Updates the frame for the node itself: a declaration becomes the owner, a function opens a scope */
  private enter(frame: Frame): Frame {
    const { node } = frame;
    const owner = this.declared.owners.get(syntaxKey(node)) ?? frame.owner;
    const thisClass = this.thisClassInside(node, frame);
    if (!FUNCTION_SCOPE_TYPES.has(node.type)) return { ...frame, node, owner, thisClass };
    const locals = namesDeclaredIn(node);
    const scope = { node, owner, thisClass, shadowed: new Set([...frame.shadowed, ...locals]), typed: this.typedInside(node, locals, frame) };
    const declaredAs = this.declaredFunction(node);
    if (!declaredAs) {
      const parameters = new Map([...frame.parameters].filter(([name]) => !locals.includes(name)));
      return { ...scope, parameters, returnsTo: undefined, listType: undefined };
    }
    const entered = { ...scope, parameters: ownParameters(node, declaredAs), returnsTo: declaredAs, listType: this.listTypeOf(node, frame) };
    const body = node.childForFieldName('body');
    if (node.type === 'arrow_function' && body && body.type !== 'statement_block') this.recordReturn(entered, declaredAs, body);
    return entered;
  }

  /** The element a function declares: `function f`, a method, or the arrow function or expression `const f =` holds */
  private declaredFunction(fn: Node): ElementId | undefined {
    const parent = fn.parent;
    return this.declared.owners.get(syntaxKey(fn)) ?? (parent?.type === 'variable_declarator' ? this.declared.owners.get(syntaxKey(parent)) : undefined);
  }

  private listTypeOf(fn: Node, outer: Frame): ElementId | undefined {
    const type = returnedListType(fn);
    return type && this.typeWithMembers(type, outer);
  }

  /**
   * A declared function's `return` stands in for calls to it. One returning `T[]` describes `T`: each object literal
   * it returns gives, for every arrow-function property, what calling that property gives.
   */
  private recordReturn(frame: Frame, owner: ElementId, value: Node | undefined): void {
    const site = this.foldSite(frame);
    this.calls.bindings.returns(owner, value ? foldTs(value, site) : { kind: 'expression', text: '' });
    if (!frame.listType || value?.type !== 'array') return;
    for (const entry of value.namedChildren.filter((child) => child.type === 'object').flatMap((object) => object.namedChildren)) {
      const key = entry.type === 'pair' ? entry.childForFieldName('key')?.text : undefined;
      const property = entry.childForFieldName('value');
      const body = property?.type === 'arrow_function' ? property.childForFieldName('body') : null;
      if (key && body && body.type !== 'statement_block') this.calls.bindings.describe(frame.listType, key, foldTs(body, site));
    }
  }

  /** Outer typed parameters stay visible unless a local of the same name hides them; this function's own are added */
  private typedInside(fn: Node, locals: readonly string[], outer: Frame): ReadonlyMap<string, ElementId> {
    const typed = new Map([...outer.typed].filter(([name]) => !locals.includes(name)));
    for (const { name, type } of typedParameters(fn)) {
      const typeId = this.typeWithMembers(type, outer);
      if (typeId) typed.set(name, typeId);
    }
    this.addTypedLocals(fn, typed, outer);
    return typed;
  }

  /** `const repo = new Repo()` / `const repo: Repo = …`, so `repo.save()` can be traced like a typed parameter */
  private addTypedLocals(scope: Node, typed: Map<string, ElementId>, frame: Frame): void {
    for (const local of typedLocals(scope)) {
      const typeId = local.annotation ? this.typeWithMembers(local.annotation, frame)
        : local.constructed ? this.classWithMembers(local.constructed, frame) : this.returnedType(local.called!, frame);
      if (typeId) typed.set(local.name, typeId);
    }
  }

  /** `const c = Factory.create()` where `create` is annotated to return an in-repo type */
  private returnedType(callee: Node, frame: Frame): ElementId | undefined {
    const target = this.targetOf(callee, frame);
    return target && this.types.returnTypeOf(target);
  }

  private classWithMembers(constructor: Node, frame: Frame): ElementId | undefined {
    const typeId = this.targetOf(constructor, frame);
    return typeId && this.index.membersOf(typeId) ? typeId : undefined;
  }

  private thisClassInside(node: Node, outer: Frame): ElementId | undefined {
    if (CLASS_TYPES.has(node.type)) {
      const classId = this.declared.owners.get(syntaxKey(node));
      if (!classId || !this.declared.members.has(classId)) return undefined;
      if (!this.fieldTypes.has(classId)) this.fieldTypes.set(classId, this.fieldTypesOf(node, outer));
      return classId;
    }
    return THIS_REBINDING_TYPES.has(node.type) ? undefined : outer.thisClass;
  }

  private fieldTypesOf(classNode: Node, frame: Frame): Map<string, ElementId> {
    const fields = new Map<string, ElementId>();
    for (const { name, type } of typedFields(classNode)) {
      const typeId = this.typeWithMembers(type, frame);
      if (typeId && !fields.has(name)) fields.set(name, typeId);
    }
    return fields;
  }

  /** An annotation counts only when it names an in-repo class or interface — something with members to call */
  private typeWithMembers(type: Node, frame: Frame): ElementId | undefined {
    const typeId = this.targetOf(annotatedType(type) ?? null, frame);
    return typeId && this.index.membersOf(typeId) ? typeId : undefined;
  }

  private recordReference(frame: Frame): void {
    const { node } = frame;
    switch (node.type) {
      case 'call_expression': return this.callExpression(frame);
      case 'return_statement': return frame.returnsTo ? this.recordReturn(frame, frame.returnsTo, node.namedChildren[0]) : undefined;
      case 'new_expression': return this.link(frame, 'instantiates', this.targetOf(node.childForFieldName('constructor'), frame));
      case 'extends_clause': return this.link(frame, 'extends', this.targetOf(node.childForFieldName('value'), frame));
      case 'implements_clause': return this.linkEachType(frame, 'implements');
      case 'extends_type_clause': return this.linkEachType(frame, 'extends');
      case 'type_identifier': return this.typeReference(frame);
      case 'nested_type_identifier': return this.link(frame, 'references', this.namespacedType(node, frame));
      default:
        if (JSX_ELEMENT_TYPES.has(node.type)) this.jsxElement(frame);
        else if (VALUE_NODE_TYPES.has(node.type) && isValuePosition(node)) this.link(frame, 'references', this.targetOf(node, frame));
    }
  }

  /** Heritage clauses are recorded as extends/implements; a declaration's own name is not a reference */
  private typeReference(frame: Frame): void {
    const { node } = frame;
    if (isDeclarationName(node) || isHeritageType(node) || node.parent?.type === 'nested_type_identifier') return;
    this.link(frame, 'references', this.lookup(node.text, frame));
  }

  private callExpression(frame: Frame): void {
    const callee = calleeOf(frame.node);
    if (!callee) return;
    this.collectCallFacts(frame);
    if (callee.type === 'import') return this.dynamicImport(frame);
    const required = requiredSpecifier(frame.node);
    if (required !== undefined) return this.linkModule(frame, required, wholeModule);
    if (callee.text === 'require') return;
    const target = this.targetOf(callee, frame);
    this.link(frame, 'calls', target);
    if (target && this.index.isDeclared(target)) this.recordCallSite(frame, target);
  }

  /** Each call to a function declared in the repo, with its arguments, so the callee's parameters can be bound */
  private recordCallSite(frame: Frame, target: ElementId): void {
    const site = this.foldSite(frame);
    const args = (frame.node.childForFieldName('arguments')?.namedChildren ?? []).map((arg) => foldTs(arg, site));
    this.calls.bindings.record(target, args, locationOf(frame.node, this.declared.file.path));
  }

  private collectCallFacts(frame: Frame): void {
    const site = this.foldSite(frame);
    for (const pattern of matchingPatterns(frame.node, this.calls.patterns, site)) {
      this.calls.bindings.defer(callSiteFact(frame.node, pattern, frame.owner, locationOf(frame.node, this.declared.file.path), site));
    }
  }

  private foldSite(frame: Frame): TsFoldSite {
    return {
      constants: this.constants,
      resolve: (node) => this.targetOf(node, frame),
      isGlobal: (name) => !this.bindings.has(name) && !frame.shadowed.has(name),
      local: localConstantValue,
      parameter: (name) => frame.parameters.get(name),
      callTarget: (callee) => {
        const target = this.targetOf(callee, frame);
        return target && this.index.isDeclared(target) ? target : undefined;
      },
      descriptorType: (object) => {
        const typeId = object.type === 'identifier' ? frame.typed.get(object.text) : undefined;
        return typeId && this.index.isInterface(typeId) ? typeId : undefined;
      },
    };
  }

  /** `import('./Page')` loads the module's default export (React.lazy, route splitting) */
  private dynamicImport(frame: Frame): void {
    const specifier = frame.node.childForFieldName('arguments')?.namedChildren[0];
    if (specifier?.type !== 'string') return;
    this.linkModule(frame, stringValue(specifier), (target) => exportOrModule(target, 'default', this.index));
  }

  private linkModule(frame: Frame, specifier: string, pick: (target: ReturnType<typeof importTarget>) => ElementId): void {
    const to = pick(importTarget(this.declared, specifier, this.index, this.builder));
    this.builder.addRelationship({ kind: 'imports', from: this.declared.fileId, to, location: locationOf(frame.node, this.declared.file.path) });
  }

  /** Capitalized JSX tags are components; lowercase tags are HTML elements */
  private jsxElement(frame: Frame): void {
    const name = frame.node.childForFieldName('name');
    if (name && /^[A-Z]/.test(name.text.split('.').at(-1) ?? '')) this.link(frame, 'calls', this.targetOf(name, frame));
  }

  private linkEachType(frame: Frame, kind: RelationshipKind): void {
    for (const type of frame.node.namedChildren.filter((child) => TYPE_REFERENCE_TYPES.has(child.type))) {
      this.link({ ...frame, node: type }, kind, this.targetOf(type, frame));
    }
  }

  private targetOf(node: Node | null, frame: Frame): ElementId | undefined {
    if (!node) return undefined;
    if (node.type === 'generic_type') return this.targetOf(node.childForFieldName('name') ?? node.namedChildren[0] ?? null, frame);
    if (node.type === 'member_expression') return this.memberTarget(node, frame);
    if (node.type === 'nested_type_identifier') return this.namespacedType(node, frame);
    if (node.type === 'identifier' || node.type === 'type_identifier' || node.type === 'shorthand_property_identifier') {
      return this.lookup(node.text, frame);
    }
    return undefined;
  }

  /** A name the enclosing functions declare locally hides the file-level binding of the same name */
  private lookup(name: string, frame: Frame): ElementId | undefined {
    return frame.shadowed.has(name) ? undefined : idOf(this.bindings.get(name));
  }

  /** `T.Props` where T is a namespace import */
  private namespacedType(node: Node, frame: Frame): ElementId | undefined {
    const module = node.childForFieldName('module');
    const name = node.childForFieldName('name')?.text;
    const binding = module && !frame.shadowed.has(module.text) ? this.bindings.get(module.text) : undefined;
    if (!name || binding?.kind !== 'namespace') return idOf(binding);
    return this.index.exportOf(binding.target, name) ?? binding.target.fileId;
  }

  /**
   * `this.m()`, `Class.m()`, `ns.f()`, `new Class().m()`, `param.m()` for a parameter annotated with an in-repo
   * type, and `this.field.m()` for an annotated field. Calls through other variables can't be traced without types.
   */
  private memberTarget(node: Node, frame: Frame): ElementId | undefined {
    const object = node.childForFieldName('object');
    const property = node.childForFieldName('property')?.text;
    if (!object || !property) return undefined;
    if (object.type === 'this') return frame.thisClass && this.types.memberOf(frame.thisClass, property);
    if (object.type === 'new_expression') return this.memberOfConstructed(object, frame, property);
    if (object.type === 'member_expression') return this.memberOfField(object, frame, property);
    if (object.type !== 'identifier') return undefined;
    const typed = frame.typed.get(object.text);
    if (typed) return this.memberOfType(typed, property);
    return frame.shadowed.has(object.text) ? undefined : this.memberOfBinding(object.text, property);
  }

  /** `this.repo.save()` where `repo` is an annotated field of the enclosing class */
  private memberOfField(access: Node, frame: Frame, memberName: string): ElementId | undefined {
    const field = access.childForFieldName('property')?.text;
    if (access.childForFieldName('object')?.type !== 'this' || !field || !frame.thisClass) return undefined;
    const typeId = this.fieldTypes.get(frame.thisClass)?.get(field);
    return typeId && this.memberOfType(typeId, memberName);
  }

  private memberOfType(typeId: ElementId, memberName: string): ElementId {
    return this.types.memberOf(typeId, memberName) ?? typeId;
  }

  private memberOfBinding(name: string, property: string): ElementId | undefined {
    const binding = this.bindings.get(name);
    if (binding?.kind === 'namespace') return this.index.exportOf(binding.target, property) ?? binding.target.fileId;
    if (binding?.kind === 'element') return this.types.memberOf(binding.id, property) ?? binding.id;
    return undefined;
  }

  private memberOfConstructed(creation: Node, frame: Frame, memberName: string): ElementId | undefined {
    const classId = this.targetOf(creation.childForFieldName('constructor'), frame);
    return classId && (this.types.memberOf(classId, memberName) ?? classId);
  }

  private link(frame: Frame, kind: RelationshipKind, to: ElementId | undefined): void {
    if (to === undefined) return;
    this.builder.addRelationship({ kind, from: frame.owner, to, location: locationOf(frame.node, this.declared.file.path) });
  }
}

/** Parameters the body never reassigns, as holes its callers fill; destructured ones keep their position but no hole */
function ownParameters(fn: Node, owner: ElementId): Map<string, Hole> {
  const reassigned = new Set(fn.descendantsOfType(ASSIGNMENTS).flatMap((assignment) => {
    const left = assignment?.childForFieldName('left');
    return left?.type === 'identifier' ? [left.text] : [];
  }));
  const parameters = new Map<string, Hole>();
  parameterNames(fn).forEach((name, index) => {
    if (name !== undefined && !reassigned.has(name)) parameters.set(name, { kind: 'parameter', owner, index });
  });
  return parameters;
}

function idOf(binding: Binding | undefined): ElementId | undefined {
  if (!binding) return undefined;
  return binding.kind === 'element' ? binding.id : binding.target.fileId;
}

/** Only declarations count: `generic_type` also calls its type its "name", but there it is a reference */
function isDeclarationName(node: Node): boolean {
  const parent = node.parent;
  return parent !== null && TYPE_DECLARATIONS.has(parent.type) && parent.childForFieldName('name')?.id === node.id;
}

/** `implements Foo` and `implements Foo<Bar>` name Foo as heritage; Bar is an ordinary type reference */
function isHeritageType(node: Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (HERITAGE_CLAUSES.has(parent.type)) return true;
  return parent.type === 'generic_type' && HERITAGE_CLAUSES.has(parent.parent?.type ?? '') && parent.childForFieldName('name')?.id === node.id;
}

function isValuePosition(node: Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (VALUE_CONTAINERS.has(parent.type)) return true;
  const field = VALUE_FIELDS[parent.type];
  return field !== undefined && parent.childForFieldName(field)?.id === node.id;
}
