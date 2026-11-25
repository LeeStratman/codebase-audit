// Which variables hold values known one step away. Syntax only, so the reference walk keeps to resolving names.
// Variable names keep their `$`.
import type { Node } from 'web-tree-sitter';
import type { ElementId } from '../../../core/model/index.ts';
import type { Hole } from '../shared/bindings.ts';
import { parameterNames } from './type-hints.ts';

const ASSIGNMENTS = ['assignment_expression', 'augmented_assignment_expression', 'reference_assignment_expression'];

/** A declared function's parameters its body never reassigns, as the holes its callers fill */
export function parameterHoles(fn: Node, owner: ElementId): Map<string, Hole> {
  const reassigned = assignedVariables(fn);
  const holes = new Map<string, Hole>();
  parameterNames(fn).forEach(({ name }, index) => {
    if (!reassigned.has(`$${name}`)) holes.set(`$${name}`, { kind: 'parameter', owner, index });
  });
  return holes;
}

/** `fn() =>` sees every outer variable, `function () use ($a)` only those it lists; either hides its own parameters */
export function visibleInClosure<T>(closure: Node, outer: ReadonlyMap<string, T>): Map<string, T> {
  const visible = closure.type === 'arrow_function' ? new Map(outer) : captured(closure, outer);
  for (const { name } of parameterNames(closure)) visible.delete(`$${name}`);
  return visible;
}

/** `function () use ($a, &$b)` sees only the variables it lists */
export function captured<T>(closure: Node, outer: ReadonlyMap<string, T>): Map<string, T> {
  const useClause = closure.namedChildren.find((child) => child.type === 'anonymous_function_use_clause');
  const kept = new Map<string, T>();
  for (const variable of useClause?.descendantsOfType('variable_name') ?? []) {
    const value = variable && outer.get(variable.text);
    if (variable && value !== undefined) kept.set(variable.text, value);
  }
  return kept;
}

/** `foreach ( $list as $item )` or `foreach ( $list as $key => $item )` */
export function foreachItem(loop: Node): { collection: Node; item: string } | undefined {
  const [collection, target] = loop.namedChildren;
  const item = target?.type === 'pair' ? target.namedChildren.at(-1) : target;
  return collection && item?.type === 'variable_name' ? { collection, item: item.text } : undefined;
}

/** Locals assigned exactly once in the function, never parameters, with the value they are given */
export function singleAssignments(fn: Node): { variable: string; value: Node }[] {
  const parameters = new Set(parameterNames(fn).map(({ name }) => `$${name}`));
  const assignments = fn.descendantsOfType(ASSIGNMENTS).flatMap((assignment) => (assignment ? [assignment] : []));
  const counts = new Map<string, number>();
  for (const assignment of assignments) {
    const left = assignment.childForFieldName('left');
    if (left?.type === 'variable_name') counts.set(left.text, (counts.get(left.text) ?? 0) + 1);
  }
  return assignments.flatMap((assignment) => {
    const variable = assignment.childForFieldName('left')?.text;
    const value = assignment.childForFieldName('right');
    return variable && value && counts.get(variable) === 1 && !parameters.has(variable) ? [{ variable, value }] : [];
  });
}

/** Variables a body assigns to (`$p = …`, `$p .= …`); a parameter among them no longer holds what the caller passed */
function assignedVariables(fn: Node): Set<string> {
  return new Set(fn.descendantsOfType(ASSIGNMENTS).flatMap((assignment) => {
    const left = assignment?.childForFieldName('left');
    return left?.type === 'variable_name' ? [left.text] : [];
  }));
}
