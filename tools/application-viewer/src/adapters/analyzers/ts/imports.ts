import type { Node, Tree } from 'web-tree-sitter';
import type { ElementId, ModelBuilder } from '../../../core/model/index.ts';
import { locationOf } from '../shared/syntax.ts';
import type { Binding, DeclaredFile, ProjectIndex } from './declared-file.ts';
import { VARIABLE_DECLARATION_TYPES } from './node-types.ts';
import { stringValue } from './string-literal.ts';

export type ImportTarget = { kind: 'file'; file: DeclaredFile } | { kind: 'external'; id: ElementId };

/**
 * Pass 2a: records an `imports` relationship for every import and re-export, and returns the names visible in
 * the file — its own declarations plus what it imported or `require`d at top level. (`require(...)` and dynamic
 * `import(...)` calls get their `imports` relationship in pass 2b, wherever they appear.)
 */
export function resolveImports(declared: DeclaredFile, tree: Tree, index: ProjectIndex, builder: ModelBuilder): Map<string, Binding> {
  return new TsImportResolver(declared, index, builder).resolve(tree);
}

/** Where a specifier leads: an analyzed file, or an external node for a package or non-source path */
export function importTarget(declared: DeclaredFile, specifier: string, index: ProjectIndex, builder: ModelBuilder): ImportTarget {
  const resolved = index.resolveModule(declared.file.path, specifier);
  if (resolved.kind === 'file') return { kind: 'file', file: index.filesByPath.get(resolved.path)! };
  const externalName = resolved.kind === 'package' ? resolved.name : resolved.path;
  return { kind: 'external', id: builder.ensureExternal('ts', externalName) };
}

/** Falls back to the file itself when the name isn't a declaration we track (e.g. an exported constant) */
export function exportOrModule(target: ImportTarget, name: string, index: ProjectIndex): ElementId {
  return target.kind === 'file' ? index.exportOf(target.file, name) ?? target.file.fileId : target.id;
}

export function wholeModule(target: ImportTarget): ElementId {
  return target.kind === 'file' ? target.file.fileId : target.id;
}

/** `require('x')` → 'x'; anything else → undefined */
export function requiredSpecifier(call: Node | null): string | undefined {
  if (call?.type !== 'call_expression' || call.childForFieldName('function')?.text !== 'require') return undefined;
  const firstArgument = call.childForFieldName('arguments')?.namedChildren[0];
  return firstArgument?.type === 'string' ? stringValue(firstArgument) : undefined;
}

class TsImportResolver {
  private readonly bindings = new Map<string, Binding>();
  private readonly declared: DeclaredFile;
  private readonly index: ProjectIndex;
  private readonly builder: ModelBuilder;

  constructor(declared: DeclaredFile, index: ProjectIndex, builder: ModelBuilder) {
    this.declared = declared;
    this.index = index;
    this.builder = builder;
  }

  resolve(tree: Tree): Map<string, Binding> {
    for (const [name, id] of this.declared.locals) this.bindings.set(name, { kind: 'element', id });
    for (const statement of tree.rootNode.namedChildren) {
      if (statement.type === 'import_statement') this.importStatement(statement);
      if (statement.type === 'export_statement') this.reExport(statement);
      if (VARIABLE_DECLARATION_TYPES.has(statement.type)) this.requireBindings(statement);
    }
    return this.bindings;
  }

  private importStatement(statement: Node): void {
    const target = this.targetOf(statement.childForFieldName('source'));
    if (!target) return;
    const clause = statement.namedChildren.find((child) => child.type === 'import_clause');
    if (!clause) {
      this.link(statement, wholeModule(target));
      return;
    }
    for (const part of clause.namedChildren) this.importClausePart(statement, part, target);
  }

  private importClausePart(statement: Node, part: Node, target: ImportTarget): void {
    if (part.type === 'identifier') {
      this.bindElement(statement, part.text, exportOrModule(target, 'default', this.index));
    } else if (part.type === 'namespace_import') {
      const alias = part.namedChildren.find((child) => child.type === 'identifier')?.text;
      if (alias) this.bindModule(statement, alias, target);
    } else if (part.type === 'named_imports') {
      for (const specifier of part.namedChildren.filter((child) => child.type === 'import_specifier')) {
        const name = specifier.childForFieldName('name')?.text;
        if (name) this.importNamed(statement, specifier.childForFieldName('alias')?.text ?? name, name, target);
      }
    }
  }

  /** A name may be a declaration, or a module re-exported with `export * as name` */
  private importNamed(statement: Node, localName: string, exportedName: string, target: ImportTarget): void {
    const namespace = target.kind === 'file' ? this.index.namespaceExportOf(target.file, exportedName) : undefined;
    if (namespace) this.bindModule(statement, localName, { kind: 'file', file: namespace });
    else this.bindElement(statement, localName, exportOrModule(target, exportedName, this.index));
  }

  /** `export { a } from './x'` and `export * from './x'` depend on the source module without adding local names */
  private reExport(statement: Node): void {
    const target = this.targetOf(statement.childForFieldName('source'));
    if (!target) return;
    const clause = statement.namedChildren.find((child) => child.type === 'export_clause');
    if (!clause) {
      this.link(statement, wholeModule(target));
      return;
    }
    for (const specifier of clause.namedChildren) {
      const name = specifier.childForFieldName('name')?.text;
      if (name) this.link(statement, exportOrModule(target, name, this.index));
    }
  }

  /** `const x = require('./y')` binds x to the module; `const { a, b: c } = require('./y')` binds a and c to its exports */
  private requireBindings(statement: Node): void {
    for (const declarator of statement.namedChildren.filter((child) => child.type === 'variable_declarator')) {
      const specifier = requiredSpecifier(declarator.childForFieldName('value'));
      const pattern = declarator.childForFieldName('name');
      if (!specifier || !pattern) continue;
      const target = importTarget(this.declared, specifier, this.index, this.builder);
      if (pattern.type === 'identifier') this.bindings.set(pattern.text, moduleBinding(target));
      if (pattern.type === 'object_pattern') this.bindDestructured(pattern, target);
    }
  }

  private bindDestructured(pattern: Node, target: ImportTarget): void {
    for (const property of pattern.namedChildren) {
      const exportedName = property.type === 'pair_pattern' ? property.childForFieldName('key')?.text : property.text;
      const localName = property.type === 'pair_pattern' ? property.childForFieldName('value')?.text : property.text;
      if (exportedName && localName) this.bindings.set(localName, { kind: 'element', id: exportOrModule(target, exportedName, this.index) });
    }
  }

  private bindElement(site: Node, localName: string, id: ElementId): void {
    this.bindings.set(localName, { kind: 'element', id });
    this.link(site, id);
  }

  private bindModule(site: Node, localName: string, target: ImportTarget): void {
    this.bindings.set(localName, moduleBinding(target));
    this.link(site, wholeModule(target));
  }

  private link(site: Node, to: ElementId): void {
    this.builder.addRelationship({ kind: 'imports', from: this.declared.fileId, to, location: locationOf(site, this.declared.file.path) });
  }

  private targetOf(source: Node | null): ImportTarget | undefined {
    return source ? importTarget(this.declared, stringValue(source), this.index, this.builder) : undefined;
  }
}

function moduleBinding(target: ImportTarget): Binding {
  return target.kind === 'file' ? { kind: 'namespace', target: target.file } : { kind: 'element', id: target.id };
}
