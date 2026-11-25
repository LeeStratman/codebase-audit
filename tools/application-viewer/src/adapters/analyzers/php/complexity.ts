import type { Node } from 'web-tree-sitter';

const BRANCH_NODE_TYPES = new Set([
  'if_statement', 'else_if_clause', 'for_statement', 'foreach_statement', 'while_statement', 'do_statement',
  'case_statement', 'catch_clause', 'conditional_expression', 'match_conditional_expression',
]);

const SHORT_CIRCUIT_OPERATORS = new Set(['&&', '||', 'and', 'or', '??']);

export function isPhpDecisionPoint(node: Node): boolean {
  if (BRANCH_NODE_TYPES.has(node.type)) return true;
  return node.type === 'binary_expression'
    && SHORT_CIRCUIT_OPERATORS.has(node.childForFieldName('operator')?.type ?? '');
}
