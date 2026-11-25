import type { Node } from 'web-tree-sitter';
import type { FoldedValue } from '../../../core/conventions/index.ts';
import type { BindableValue } from './bindings.ts';

const EXPRESSION_TEXT_LIMIT = 120;

/** A value that can't be folded further, as written */
export function expression(node: Node): FoldedValue {
  return { kind: 'expression', text: writtenText(node) };
}

/** A value's source text, cut to the length an expression keeps */
export function writtenText(node: Node): string {
  return node.text.slice(0, EXPRESSION_TEXT_LIMIT);
}

/** Adjacent known strings merge; a value that is all known strings becomes one string */
export function joined(parts: readonly FoldedValue[]): FoldedValue;
export function joined(parts: readonly BindableValue[]): BindableValue;
export function joined(parts: readonly BindableValue[]): BindableValue {
  const merged: BindableValue[] = [];
  for (const part of parts.flatMap((p) => (p.kind === 'concat' ? p.parts : [p]))) {
    const last = merged.at(-1);
    if (part.kind === 'string' && last?.kind === 'string') merged[merged.length - 1] = { kind: 'string', value: last.value + part.value };
    else merged.push(part);
  }
  return merged.length === 1 ? merged[0]! : { kind: 'concat', parts: merged };
}
