import type { Node } from 'web-tree-sitter';
import { GLOBAL_CONTEXT, useClauses, withUseClauses } from './names.ts';
import type { NameContext, UseClause } from './names.ts';

/** A run of statements that share one namespace and one set of `use` imports */
export interface NamespaceScope {
  context: NameContext;
  statements: Node[];
  useClauses: UseClause[];
}

/**
 * Splits a file into namespace scopes. Handles both `namespace A;` (applies to the statements after it)
 * and `namespace A { … }` (applies to its body).
 */
export function namespaceScopes(root: Node): NamespaceScope[] {
  const scopes: { namespace: string; statements: Node[] }[] = [{ namespace: '', statements: [] }];
  for (const statement of root.namedChildren) {
    if (statement.type !== 'namespace_definition') {
      scopes.at(-1)!.statements.push(statement);
      continue;
    }
    const namespace = statement.childForFieldName('name')?.text ?? '';
    const body = statement.childForFieldName('body');
    if (body) {
      scopes.push({ namespace, statements: body.namedChildren }, { namespace: '', statements: [] });
    } else {
      scopes.push({ namespace, statements: [] });
    }
  }
  return scopes.filter((scope) => scope.statements.length > 0).map(withImports);
}

function withImports(scope: { namespace: string; statements: Node[] }): NamespaceScope {
  const clauses = scope.statements
    .filter((statement) => statement.type === 'namespace_use_declaration')
    .flatMap(useClauses);
  return {
    context: withUseClauses({ ...GLOBAL_CONTEXT, namespace: scope.namespace }, clauses),
    statements: scope.statements,
    useClauses: clauses,
  };
}
