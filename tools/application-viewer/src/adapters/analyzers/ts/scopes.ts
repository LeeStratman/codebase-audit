import type { Node } from 'web-tree-sitter';
import { CLASS_TYPES, FUNCTION_SCOPE_TYPES } from './node-types.ts';

/**
 * Names a function makes local: its parameters (including destructured ones) and the variables, functions, classes
 * and catch parameters declared in its body — but not inside nested functions, which open their own scope.
 * Block scoping is approximated at function level.
 */
export function namesDeclaredIn(fn: Node): string[] {
  return [...parameterNames(fn), ...localNames(fn.childForFieldName('body'))];
}

/** Every name a function's parameters bind, destructured ones included */
export function parameterNames(fn: Node): string[] {
  const single = fn.childForFieldName('parameter');
  if (single) return patternNames(single);
  return (fn.childForFieldName('parameters')?.namedChildren ?? [])
    .flatMap((parameter) => patternNames(parameter.childForFieldName('pattern') ?? parameter));
}

/** A local whose type the declaration states: `const x: Repo = …`, `const x = new Repo()`, or `const x = make()` (make's return type) */
export interface TypedLocal { name: string; annotation?: Node; constructed?: Node; called?: Node; }

/**
 * Locals of one scope (a function's body, or the module) whose type the declaration states, and that nothing in the
 * scope reassigns. A name declared twice in the scope (separate blocks) is left out, since blocks are not tracked.
 */
export function typedLocals(scope: Node): TypedLocal[] {
  const body = scope.type === 'program' ? scope : scope.childForFieldName('body');
  if (!body) return [];
  const declared = new Map<string, TypedLocal | undefined>();
  const reassigned = new Set<string>();
  const pending = [...body.namedChildren];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.type === 'variable_declarator') {
      const name = node.childForFieldName('name');
      if (name?.type === 'identifier') declared.set(name.text, declared.has(name.text) ? undefined : typedLocal(name.text, node));
    }
    const target = ['assignment_expression', 'augmented_assignment_expression'].includes(node.type) ? node.childForFieldName('left')
      : node.type === 'update_expression' ? node.childForFieldName('argument') : null;
    if (target?.type === 'identifier') reassigned.add(target.text);
    // Nested functions may reassign an outer local, so they are searched for assignments but not declarations
    if (FUNCTION_SCOPE_TYPES.has(node.type) || CLASS_TYPES.has(node.type)) pending.push(...assignmentsIn(node));
    else pending.push(...node.namedChildren);
  }
  return [...declared.values()].filter((local): local is TypedLocal => local !== undefined && !reassigned.has(local.name));
}

function typedLocal(name: string, declarator: Node): TypedLocal | undefined {
  const annotation = declarator.childForFieldName('type');
  if (annotation) return { name, annotation };
  const value = declarator.childForFieldName('value');
  const constructed = value?.type === 'new_expression' ? value.childForFieldName('constructor') : null;
  if (constructed) return { name, constructed };
  const call = value?.type === 'await_expression' ? value.namedChildren[0] : value;
  const called = call?.type === 'call_expression' ? call.childForFieldName('function') : null;
  return called ? { name, called } : undefined;
}

/** Assignment nodes anywhere inside a nested function or class */
function assignmentsIn(node: Node): Node[] {
  return node.descendantsOfType(['assignment_expression', 'augmented_assignment_expression', 'update_expression']).filter((n): n is Node => n !== null);
}

function localNames(body: Node | null): string[] {
  if (!body) return [];
  const names: string[] = [];
  const pending = [...body.namedChildren];
  while (pending.length > 0) {
    const node = pending.pop()!;
    names.push(...declaredBy(node));
    if (!FUNCTION_SCOPE_TYPES.has(node.type) && !CLASS_TYPES.has(node.type)) pending.push(...node.namedChildren);
  }
  return names;
}

function declaredBy(node: Node): string[] {
  if (node.type === 'variable_declarator') return patternNames(node.childForFieldName('name'));
  if (node.type === 'catch_clause') return patternNames(node.childForFieldName('parameter'));
  const isNamedDeclaration = FUNCTION_SCOPE_TYPES.has(node.type) || CLASS_TYPES.has(node.type);
  const name = isNamedDeclaration && node.type !== 'method_definition' ? node.childForFieldName('name') : null;
  return name ? [name.text] : [];
}

/** `a`, `{ a, b: c, d = 1 }`, `[a, ...rest]` → the names they bind */
function patternNames(pattern: Node | null): string[] {
  if (!pattern) return [];
  switch (pattern.type) {
    case 'identifier':
    case 'shorthand_property_identifier_pattern':
      return [pattern.text];
    case 'pair_pattern':
      return patternNames(pattern.childForFieldName('value'));
    case 'assignment_pattern':
    case 'object_assignment_pattern':
      return patternNames(pattern.childForFieldName('left'));
    case 'object_pattern':
    case 'array_pattern':
    case 'rest_pattern':
      return pattern.namedChildren.flatMap(patternNames);
    default:
      return [];
  }
}
