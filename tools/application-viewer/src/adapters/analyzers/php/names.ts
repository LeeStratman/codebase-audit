import type { Node } from 'web-tree-sitter';

/** What a statement needs to turn a written name into a fully qualified one */
export interface NameContext {
  /** '' for the global namespace */
  namespace: string;
  /** lowercased alias → fully qualified class name */
  classAliases: ReadonlyMap<string, string>;
  /** lowercased alias → fully qualified function name */
  functionAliases: ReadonlyMap<string, string>;
}

export interface UseClause { kind: 'class' | 'function'; alias: string; target: string; site: Node; }

export const GLOBAL_CONTEXT: NameContext = { namespace: '', classAliases: new Map(), functionAliases: new Map() };

export function qualify(namespace: string, name: string): string {
  return namespace === '' ? name : `${namespace}\\${name}`;
}

/** Class names: leading '\' is absolute; otherwise the first segment may be an alias; otherwise the current namespace applies */
export function resolveClassName(written: string, context: NameContext): string {
  if (written.startsWith('\\')) return written.slice(1);
  const [first, ...rest] = written.split('\\');
  const aliased = context.classAliases.get(first!.toLowerCase());
  if (aliased !== undefined) return [aliased, ...rest].join('\\');
  return qualify(context.namespace, written);
}

/**
 * Function names to try, in order. An unqualified call inside a namespace falls back to the global function
 * at runtime, so both are candidates; the last candidate is the name to use when neither is declared.
 */
export function functionCandidates(written: string, context: NameContext): string[] {
  if (written.startsWith('\\')) return [written.slice(1)];
  if (written.includes('\\')) return [resolveClassName(written, context)];
  const aliased = context.functionAliases.get(written.toLowerCase());
  if (aliased !== undefined) return [aliased];
  return context.namespace === '' ? [written] : [qualify(context.namespace, written), written];
}

/** `use A\B;`, `use A\B as C;`, `use function A\f;`, `use A\{B, C as D};` — `use const` is skipped */
export function useClauses(declaration: Node): UseClause[] {
  const declarationKeyword = declaration.childForFieldName('type')?.text;
  const group = declaration.childForFieldName('body');
  const prefix = group ? declaration.namedChildren.find((child) => child.type === 'namespace_name')?.text : undefined;
  const clauses = (group ?? declaration).namedChildren.filter((child) => child.type === 'namespace_use_clause');
  return clauses.flatMap((clause) => {
    const keyword = (clause.childForFieldName('type')?.text ?? declarationKeyword)?.toLowerCase();
    if (keyword === 'const') return [];
    const kind = keyword === 'function' ? 'function' : 'class';
    const nameNode = clause.namedChildren.find((child) => child.type === 'name' || child.type === 'qualified_name');
    if (!nameNode) return [];
    const target = stripLeadingSlash(prefix ? `${prefix}\\${nameNode.text}` : nameNode.text);
    const alias = clause.childForFieldName('alias')?.text ?? target.split('\\').at(-1)!;
    return [{ kind, alias, target, site: declaration }];
  });
}

export function withUseClauses(context: NameContext, clauses: readonly UseClause[]): NameContext {
  const classAliases = new Map(context.classAliases);
  const functionAliases = new Map(context.functionAliases);
  for (const clause of clauses) (clause.kind === 'class' ? classAliases : functionAliases).set(clause.alias.toLowerCase(), clause.target);
  return { namespace: context.namespace, classAliases, functionAliases };
}

function stripLeadingSlash(name: string): string {
  return name.startsWith('\\') ? name.slice(1) : name;
}
