import type { Node } from 'web-tree-sitter';

const BRANCH_NODE_TYPES = new Set([
  'if_statement', 'for_statement', 'for_in_statement', 'while_statement', 'do_statement',
  'switch_case', 'catch_clause', 'ternary_expression',
]);

const SHORT_CIRCUIT_OPERATORS = new Set(['&&', '||', '??']);

export function isTsDecisionPoint(node: Node): boolean {
  if (BRANCH_NODE_TYPES.has(node.type)) return true;
  return node.type === 'binary_expression'
    && SHORT_CIRCUIT_OPERATORS.has(node.childForFieldName('operator')?.type ?? '');
}
