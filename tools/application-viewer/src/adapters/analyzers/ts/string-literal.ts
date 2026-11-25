import type { Node } from 'web-tree-sitter';

/** The text of a string literal node, e.g. a module specifier */
export function stringValue(stringNode: Node): string {
  return stringNode.namedChildren.find((child) => child.type === 'string_fragment')?.text ?? '';
}
