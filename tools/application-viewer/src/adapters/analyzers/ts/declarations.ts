import type { Node, Tree } from 'web-tree-sitter';
import { fileElementId, symbolElementId } from '../../../core/model/index.ts';
import type { Element, ElementId, ElementKind, ModelBuilder } from '../../../core/model/index.ts';
import { codeLines, cyclomaticComplexity, lineCount, locationOf, syntaxKey } from '../shared/syntax.ts';
import type { SourceFile } from '../types.ts';
import { isTsDecisionPoint } from './complexity.ts';
import type { DeclaredFile } from './declared-file.ts';
import { CLASS_TYPES, FUNCTION_VALUE_TYPES, TS_CODE_LINES, VARIABLE_DECLARATION_TYPES } from './node-types.ts';
import { stringValue } from './string-literal.ts';

const FUNCTION_DECLARATION_TYPES = new Set(['function_declaration', 'generator_function_declaration']);
const DEFAULT_EXPORT_NAME = 'default';

/** Pass 1: adds the file and its top-level declarations (functions, classes, interfaces, class members) */
export function declareTsFile(file: SourceFile, tree: Tree, builder: ModelBuilder): DeclaredFile {
  return new TsDeclarationCollector(file, tree, builder).collect();
}

interface DeclarationSite { node: Node; name: string; kind: ElementKind; complexityRoot?: Node; parentId: ElementId; }

class TsDeclarationCollector {
  private readonly declared: DeclaredFile;
  private readonly tree: Tree;
  private readonly builder: ModelBuilder;
  private readonly pendingExports: { exported: string; local: string }[] = [];
  private readonly addedIds = new Set<ElementId>();

  constructor(file: SourceFile, tree: Tree, builder: ModelBuilder) {
    this.tree = tree;
    this.builder = builder;
    this.declared = {
      file, fileId: fileElementId('ts', file.path),
      locals: new Map(), exports: new Map(), reExports: new Map(), starReExports: [], namespaceReExports: new Map(),
      interfaces: new Set(), members: new Map(), classOfMember: new Map(), owners: new Map(),
    };
  }

  collect(): DeclaredFile {
    this.addFileElement();
    for (const statement of this.tree.rootNode.namedChildren) this.declareStatement(statement);
    for (const { exported, local } of this.pendingExports) {
      const id = this.declared.locals.get(local);
      if (id) this.declared.exports.set(exported, id);
    }
    return this.declared;
  }

  private addFileElement(): void {
    const { file, fileId } = this.declared;
    const rows = lineCount(file.content);
    this.builder.addElement({
      id: fileId, kind: 'file', name: file.path.split('/').at(-1)!, qualifiedName: file.path, language: 'ts',
      location: { path: file.path, startLine: 1, endLine: Math.max(rows, 1) }, metrics: { lines: codeLines(this.tree.rootNode, TS_CODE_LINES, false) },
    });
  }

  private declareStatement(statement: Node): void {
    if (statement.type === 'export_statement') this.declareExport(statement);
    else this.declareTopLevel(statement);
  }

  private declareExport(statement: Node): void {
    const isDefault = statement.children.some((child) => child.type === 'default');
    const declaration = statement.childForFieldName('declaration');
    const value = statement.childForFieldName('value');
    if (declaration) {
      for (const [name, id] of this.declareTopLevel(declaration)) this.declared.exports.set(isDefault ? DEFAULT_EXPORT_NAME : name, id);
    } else if (value && isDefault) {
      this.declareDefaultValue(value);
    } else if (statement.childForFieldName('source')) {
      this.recordReExport(statement, stringValue(statement.childForFieldName('source')!));
    } else {
      this.queueExportClause(statement);
    }
  }

  private recordReExport(statement: Node, specifier: string): void {
    const namespaceName = statement.namedChildren.find((child) => child.type === 'namespace_export')?.namedChildren[0]?.text;
    if (namespaceName) {
      this.declared.namespaceReExports.set(namespaceName, specifier);
      return;
    }
    const clause = statement.namedChildren.find((child) => child.type === 'export_clause');
    if (!clause) {
      this.declared.starReExports.push(specifier);
      return;
    }
    for (const exportSpecifier of clause.namedChildren) {
      const name = exportSpecifier.childForFieldName('name')?.text;
      if (name) this.declared.reExports.set(exportSpecifier.childForFieldName('alias')?.text ?? name, { specifier, name });
    }
  }

  private declareDefaultValue(value: Node): void {
    if (value.type === 'identifier') {
      this.pendingExports.push({ exported: DEFAULT_EXPORT_NAME, local: value.text });
      return;
    }
    const declaredName = value.childForFieldName('name')?.text ?? DEFAULT_EXPORT_NAME;
    const declared = CLASS_TYPES.has(value.type) ? this.declareClass(value, declaredName)
      : FUNCTION_VALUE_TYPES.has(value.type) ? this.declareFunction(value, declaredName, value)
      : undefined;
    if (declared) this.declared.exports.set(DEFAULT_EXPORT_NAME, declared);
  }

  private queueExportClause(statement: Node): void {
    const clause = statement.namedChildren.find((child) => child.type === 'export_clause');
    for (const specifier of clause?.namedChildren ?? []) {
      const local = specifier.childForFieldName('name')?.text;
      if (!local) continue;
      this.pendingExports.push({ exported: specifier.childForFieldName('alias')?.text ?? local, local });
    }
  }

  /** Returns the names this statement declares */
  private declareTopLevel(node: Node): Map<string, ElementId> {
    const name = node.childForFieldName('name')?.text;
    if (CLASS_TYPES.has(node.type) && name) return new Map([[name, this.declareClass(node, name)]]);
    if (FUNCTION_DECLARATION_TYPES.has(node.type) && name) return new Map([[name, this.declareFunction(node, name, node)]]);
    if (node.type === 'interface_declaration' && name) return new Map([[name, this.declareInterface(node, name)]]);
    if (VARIABLE_DECLARATION_TYPES.has(node.type)) return this.declareVariables(node);
    return new Map();
  }

  private declareVariables(declaration: Node): Map<string, ElementId> {
    const declared = new Map<string, ElementId>();
    for (const declarator of declaration.namedChildren.filter((child) => child.type === 'variable_declarator')) {
      const name = declarator.childForFieldName('name');
      const value = declarator.childForFieldName('value');
      if (name?.type !== 'identifier' || !value) continue;
      if (FUNCTION_VALUE_TYPES.has(value.type)) declared.set(name.text, this.declareFunction(declarator, name.text, value));
      if (CLASS_TYPES.has(value.type)) declared.set(name.text, this.declareClass(value, name.text));
    }
    return declared;
  }

  private declareFunction(node: Node, name: string, complexityRoot: Node): ElementId {
    return this.declareLocal({ node, name, kind: 'function', complexityRoot, parentId: this.declared.fileId });
  }

  /** Interface members are declared so implementations count as overrides and typed calls land on the contract */
  private declareInterface(node: Node, name: string): ElementId {
    const interfaceId = this.declareLocal({ node, name, kind: 'interface', parentId: this.declared.fileId });
    this.declared.interfaces.add(interfaceId);
    const members = this.declared.members.get(interfaceId) ?? new Map<string, ElementId>();
    this.declared.members.set(interfaceId, members);
    for (const member of node.childForFieldName('body')?.namedChildren ?? []) this.declareMember(member, name, interfaceId, members);
    return interfaceId;
  }

  private declareClass(node: Node, name: string): ElementId {
    const classId = this.declareLocal({ node, name, kind: 'class', parentId: this.declared.fileId });
    const members = new Map<string, ElementId>();
    this.declared.members.set(classId, members);
    for (const member of node.childForFieldName('body')?.namedChildren ?? []) this.declareMember(member, name, classId, members);
    return classId;
  }

  private declareMember(member: Node, className: string, classId: ElementId, members: Map<string, ElementId>): void {
    const memberName = member.childForFieldName('name');
    if (!memberName || memberName.type === 'computed_property_name') return;
    const kind = memberKind(member);
    if (!kind) return;
    const id = this.addDeclaration({
      node: member, name: `${className}.${memberName.text}`, kind, parentId: classId,
      ...(kind === 'method' && { complexityRoot: member }),
    }, visibilityOf(member, memberName));
    members.set(memberName.text, id);
    this.declared.classOfMember.set(id, classId);
  }

  private declareLocal(site: DeclarationSite): ElementId {
    const id = this.addDeclaration(site);
    this.declared.locals.set(site.name, id);
    return id;
  }

  /** The first declaration of a name wins (getter/setter pairs, declaration merging); later ones share its ID */
  private addDeclaration(site: DeclarationSite, visibility?: Element['visibility']): ElementId {
    const id = symbolElementId('ts', this.declared.file.path, site.name);
    this.declared.owners.set(syntaxKey(site.node), id);
    if (this.addedIds.has(id)) return id;
    this.addedIds.add(id);
    this.builder.addElement({
      id, kind: site.kind, name: site.name.split('.').at(-1)!, qualifiedName: site.name, language: 'ts',
      parentId: site.parentId, location: locationOf(site.node, this.declared.file.path),
      ...(visibility && { visibility }),
      metrics: site.complexityRoot
        ? { lines: codeLines(site.node, TS_CODE_LINES, true), cyclomaticComplexity: cyclomaticComplexity(site.complexityRoot, isTsDecisionPoint) }
        : { lines: codeLines(site.node, TS_CODE_LINES, false) },
    });
    return id;
  }

}

function memberKind(member: Node): ElementKind | undefined {
  if (member.type === 'method_definition' || member.type === 'method_signature' || member.type === 'abstract_method_signature') return 'method';
  if (member.type === 'property_signature') return 'property';
  if (member.type !== 'public_field_definition') return undefined;
  const value = member.childForFieldName('value');
  return value && FUNCTION_VALUE_TYPES.has(value.type) ? 'method' : 'property';
}

function visibilityOf(member: Node, memberName: Node): Element['visibility'] {
  if (memberName.type === 'private_property_identifier') return 'private';
  const modifier = member.namedChildren.find((child) => child.type === 'accessibility_modifier')?.text;
  return modifier === 'private' || modifier === 'protected' ? modifier : 'public';
}
