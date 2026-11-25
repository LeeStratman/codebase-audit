import type { Node } from 'web-tree-sitter';
import type { CodeLineRules } from '../shared/syntax.ts';

/** tree-sitter node types shared by the TS analyzer's passes */
export const VARIABLE_DECLARATION_TYPES: ReadonlySet<string> = new Set(['lexical_declaration', 'variable_declaration']);
export const FUNCTION_VALUE_TYPES: ReadonlySet<string> = new Set(['arrow_function', 'function_expression', 'generator_function']);
export const CLASS_TYPES: ReadonlySet<string> = new Set(['class_declaration', 'abstract_class_declaration', 'class']);

/** Every construct that opens a new scope for parameters and locals */
export const FUNCTION_SCOPE_TYPES: ReadonlySet<string> = new Set([
  'function_declaration', 'generator_function_declaration', 'function_expression', 'function', 'generator_function',
  'arrow_function', 'method_definition',
]);

/** Functions that get their own `this` (arrow functions and methods do not rebind it away from the class) */
export const THIS_REBINDING_TYPES: ReadonlySet<string> = new Set([
  'function_declaration', 'generator_function_declaration', 'function_expression', 'function', 'generator_function',
]);

/** The function a call invokes, looking through `await`: tree-sitter reads `await f<T>()` as calling `await f` */
export function calleeOf(call: Node): Node | undefined {
  const callee = call.childForFieldName('function') ?? undefined;
  return callee?.type === 'await_expression' ? callee.namedChildren[0] ?? undefined : callee;
}

const COLLECTION_TYPES: ReadonlySet<string> = new Set(['array', 'object']);

export const TS_CODE_LINES: CodeLineRules = {
  isComment: (node) => node.type === 'comment',
  isCollection: (node) => COLLECTION_TYPES.has(node.type),
  isFunctionBody: (node) => FUNCTION_SCOPE_TYPES.has(node.type) || CLASS_TYPES.has(node.type),
};
