import type { CodeLineRules } from '../shared/syntax.ts';

/** tree-sitter node types shared by the PHP analyzer's passes */
export const NAME_TYPES: ReadonlySet<string> = new Set(['name', 'qualified_name']);

const FUNCTION_BODY_TYPES: ReadonlySet<string> = new Set(['anonymous_function', 'arrow_function', 'anonymous_class']);

export const PHP_CODE_LINES: CodeLineRules = {
  isComment: (node) => node.type === 'comment',
  isCollection: (node) => node.type === 'array_creation_expression',
  isFunctionBody: (node) => FUNCTION_BODY_TYPES.has(node.type),
};
