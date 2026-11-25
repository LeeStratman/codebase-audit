import type { Node, Tree } from 'web-tree-sitter';
import { fileElementId, symbolElementId } from '../../../core/model/index.ts';
import type { Element, ElementId, ElementKind, ModelBuilder } from '../../../core/model/index.ts';
import { codeLines, cyclomaticComplexity, lineCount, locationOf, syntaxKey } from '../shared/syntax.ts';
import type { SourceFile } from '../types.ts';
import { isPhpDecisionPoint } from './complexity.ts';
import { qualify, resolveClassName } from './names.ts';
import { PHP_CODE_LINES } from './node-types.ts';
import type { NameContext } from './names.ts';
import { namespaceScopes } from './scopes.ts';
import type { NamespaceScope } from './scopes.ts';
import { supertypeNames } from './supertypes.ts';
import type { DeclaredPhpFile, PhpSymbolTable } from './symbols.ts';
import { constructorAssignedTypes, parameterNames, returnTypeName, typedParameters, typedProperties } from './type-hints.ts';
import type { TypedName } from './type-hints.ts';

/** PHP enums are modelled as classes: they hold methods and are referenced like classes */
const TYPE_KINDS: Readonly<Record<string, ElementKind>> = {
  class_declaration: 'class', enum_declaration: 'class', interface_declaration: 'interface', trait_declaration: 'trait',
};

/** Named declarations inside closures and anonymous classes are not part of the file's public structure */
const OPAQUE_SUBTREES = new Set(['anonymous_function', 'arrow_function', 'anonymous_class']);

/** Pass 1: adds the file plus every class, interface, trait, enum, function, method and property it declares */
export function declarePhpFile(file: SourceFile, tree: Tree, builder: ModelBuilder, symbols: PhpSymbolTable): DeclaredPhpFile {
  return new PhpDeclarationCollector(file, tree, builder, symbols).collect();
}

interface DeclarationSite {
  node: Node; qualifiedName: string; displayName: string; kind: ElementKind; parentId: ElementId;
  visibility?: Element['visibility'];
  /** ID suffix that keeps a function apart from a same-named class in the same file */
  idSuffix?: string;
}

/** PHP keeps functions and classes in separate symbol spaces, so `function Foo` and `class Foo` may share a file */
const FUNCTION_ID_SUFFIX = '()';
const PROMOTED_PARAMETERS: ReadonlySet<string> = new Set(['property_promotion_parameter']);

class PhpDeclarationCollector {
  private readonly declared: DeclaredPhpFile;
  private readonly scopes: NamespaceScope[];
  private readonly root: Node;
  private readonly builder: ModelBuilder;
  private readonly symbols: PhpSymbolTable;
  private readonly addedIds = new Set<ElementId>();
  private typeNames: ReadonlySet<string> = new Set();

  constructor(file: SourceFile, tree: Tree, builder: ModelBuilder, symbols: PhpSymbolTable) {
    this.builder = builder;
    this.symbols = symbols;
    this.declared = { file, fileId: fileElementId('php', file.path), owners: new Map() };
    this.scopes = namespaceScopes(tree.rootNode);
    this.root = tree.rootNode;
  }

  collect(): DeclaredPhpFile {
    this.typeNames = typeNamesIn(this.scopes.flatMap((scope) => scope.statements.map((statement) => ({ statement, scope }))));
    this.addFileElement();
    for (const scope of this.scopes) {
      for (const statement of scope.statements) this.declareWithin(statement, scope.context);
    }
    return this.declared;
  }

  private addFileElement(): void {
    const { file, fileId } = this.declared;
    const rows = lineCount(file.content);
    const namespace = this.scopes.find((scope) => scope.context.namespace !== '')?.context.namespace;
    this.builder.addElement({
      id: fileId, kind: 'file', name: file.path.split('/').at(-1)!, qualifiedName: file.path, language: 'php',
      location: { path: file.path, startLine: 1, endLine: Math.max(rows, 1) }, metrics: { lines: codeLines(this.root, PHP_CODE_LINES, false) },
      ...(namespace !== undefined && { namespace }),
    });
  }

  /** Finds declarations at any depth outside function bodies — WordPress often wraps them in `if ( ! function_exists() )` */
  private declareWithin(statement: Node, context: NameContext): void {
    const pending = [statement];
    while (pending.length > 0) {
      const node = pending.pop()!;
      const typeKind = TYPE_KINDS[node.type];
      if (typeKind) this.declareType(node, typeKind, context);
      else if (node.type === 'function_definition') this.declareFunction(node, context);
      else if (!OPAQUE_SUBTREES.has(node.type)) pending.push(...node.namedChildren);
    }
  }

  private declareType(node: Node, kind: ElementKind, context: NameContext): void {
    const name = node.childForFieldName('name')?.text;
    if (!name) return;
    const qualifiedName = qualify(context.namespace, name);
    const id = this.addDeclaration({ node, qualifiedName, displayName: name, kind, parentId: this.declared.fileId });
    const written = supertypeNames(node);
    const texts = (nodes: { text: string }[]) => nodes.map((name) => name.text);
    this.symbols.addType(qualifiedName, {
      id, context, isInterface: node.type === 'interface_declaration',
      supertypeNames: { extends: texts(written.extends), implements: texts(written.implements), traits: texts(written.traits) },
    });
    for (const member of node.childForFieldName('body')?.namedChildren ?? []) this.declareMember(member, qualifiedName, id, context);
    this.recordPropertyTypes(node, qualifiedName, id, context);
  }

  /** Typed properties, promoted constructor parameters and constructor assignments, so `$this->logger->log()` can be traced in pass 2 */
  private recordPropertyTypes(typeNode: Node, qualifiedName: string, typeId: ElementId, context: NameContext): void {
    const members = typeNode.childForFieldName('body')?.namedChildren ?? [];
    const typed: TypedName[] = members.flatMap((member) => {
      if (member.type === 'property_declaration') return typedProperties(member);
      const isConstructor = member.type === 'method_declaration' && member.childForFieldName('name')?.text.toLowerCase() === '__construct';
      return isConstructor ? typedParameters(member, PROMOTED_PARAMETERS) : [];
    });
    // Declared types come first and win: addPropertyType keeps the first type recorded for a name
    const constructor = members.find((member) => member.type === 'method_declaration' && member.childForFieldName('name')?.text.toLowerCase() === '__construct');
    if (constructor) typed.push(...constructorAssignedTypes(constructor));
    for (const { name, className } of typed) {
      const written = className.text.toLowerCase();
      if (written === 'parent') continue;
      const resolved = written === 'self' || written === 'static' ? qualifiedName : resolveClassName(className.text, context);
      this.symbols.addPropertyType(typeId, name, resolved);
    }
  }

  private declareFunction(node: Node, context: NameContext): void {
    const name = node.childForFieldName('name')?.text;
    if (!name) return;
    const qualifiedName = qualify(context.namespace, name);
    const idSuffix = this.typeNames.has(qualifiedName.toLowerCase()) ? FUNCTION_ID_SUFFIX : undefined;
    const id = this.addDeclaration({ node, qualifiedName, displayName: name, kind: 'function', parentId: this.declared.fileId, ...(idSuffix && { idSuffix }) });
    this.symbols.addFunction(qualifiedName, id);
    this.recordReturnType(node, id, undefined, context);
  }

  /** So `X::make()->run()` can be traced in pass 2 */
  private recordReturnType(fn: Node, id: ElementId, enclosingType: string | undefined, context: NameContext): void {
    const className = returnTypeName(fn);
    const written = className?.text.toLowerCase();
    if (!className || written === 'parent') return;
    const resolved = written === 'self' || written === 'static' ? enclosingType : resolveClassName(className.text, context);
    if (resolved !== undefined) this.symbols.addReturnType(id, resolved);
  }

  /** So `$this->hook` can be bound from each `new X( 'hook' )` in pass 2 */
  private recordPromotedParameters(constructor: Node, constructorId: ElementId, typeId: ElementId): void {
    parameterNames(constructor).forEach(({ name, promoted }, index) => {
      if (promoted) this.symbols.addPromotedParameter(typeId, name, { constructor: constructorId, index });
    });
  }

  private declareMember(member: Node, typeName: string, typeId: ElementId, context: NameContext): void {
    const visibility = visibilityOf(member);
    if (member.type === 'method_declaration') {
      const name = member.childForFieldName('name')?.text;
      if (!name) return;
      const id = this.addDeclaration({ node: member, qualifiedName: `${typeName}::${name}`, displayName: name, kind: 'method', parentId: typeId, visibility });
      this.symbols.addMember(typeId, name, id);
      this.recordReturnType(member, id, typeName, context);
      if (name.toLowerCase() === '__construct') this.recordPromotedParameters(member, id, typeId);
    } else if (member.type === 'property_declaration') {
      for (const property of member.namedChildren.filter((child) => child.type === 'property_element')) {
        const name = property.childForFieldName('name')?.text;
        if (name) this.addDeclaration({ node: property, qualifiedName: `${typeName}::${name}`, displayName: name, kind: 'property', parentId: typeId, visibility });
      }
    }
  }

  /** The first declaration of a name in a file wins (e.g. alternative definitions in if/else branches) */
  private addDeclaration(site: DeclarationSite): ElementId {
    const id = symbolElementId('php', this.declared.file.path, site.qualifiedName + (site.idSuffix ?? ''));
    this.declared.owners.set(syntaxKey(site.node), id);
    if (this.addedIds.has(id)) return id;
    this.addedIds.add(id);
    const hasComplexity = site.kind === 'function' || site.kind === 'method';
    this.builder.addElement({
      id, kind: site.kind, name: site.displayName, qualifiedName: site.qualifiedName, language: 'php',
      parentId: site.parentId, location: locationOf(site.node, this.declared.file.path),
      ...(site.visibility && { visibility: site.visibility }),
      metrics: hasComplexity
        ? { lines: codeLines(site.node, PHP_CODE_LINES, true), cyclomaticComplexity: cyclomaticComplexity(site.node, isPhpDecisionPoint) }
        : { lines: codeLines(site.node, PHP_CODE_LINES, false) },
    });
    return id;
  }
}

/** Lowercased qualified names of every type declared in the file, found the same way pass 1 finds declarations */
function typeNamesIn(statements: readonly { statement: Node; scope: { context: NameContext } }[]): Set<string> {
  const names = new Set<string>();
  for (const { statement, scope } of statements) {
    const pending = [statement];
    while (pending.length > 0) {
      const node = pending.pop()!;
      const name = TYPE_KINDS[node.type] ? node.childForFieldName('name')?.text : undefined;
      if (name) names.add(qualify(scope.context.namespace, name).toLowerCase());
      else if (node.type !== 'function_definition' && !OPAQUE_SUBTREES.has(node.type)) pending.push(...node.namedChildren);
    }
  }
  return names;
}

function visibilityOf(member: Node): Element['visibility'] {
  const modifier = member.namedChildren.find((child) => child.type === 'visibility_modifier')?.text.toLowerCase();
  return modifier === 'private' || modifier === 'protected' ? modifier : 'public';
}
