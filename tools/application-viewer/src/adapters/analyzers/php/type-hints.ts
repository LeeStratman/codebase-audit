import type { Node } from 'web-tree-sitter';
import { NAME_TYPES } from './node-types.ts';

const TYPE_HINTS = new Set(['named_type', 'optional_type', 'union_type', 'intersection_type', 'primitive_type']);
const PARAMETER_TYPES = new Set(['simple_parameter', 'property_promotion_parameter']);

/** A parameter or promoted property with its `$name` (without the `$`) and the class name its hint gives */
export interface TypedName { name: string; className: Node; }

/** The class a hint names when it names exactly one: `Logger`, `?Logger`, `Logger|null`. `A|B`, `A&B` and primitives name none */
export function hintedClassName(hint: Node | undefined): Node | undefined {
  if (hint?.type === 'named_type') return hint.namedChildren.find((child) => NAME_TYPES.has(child.type));
  if (hint?.type === 'optional_type') return hintedClassName(hint.namedChildren[0]);
  if (hint?.type !== 'union_type') return undefined;
  const nonNull = hint.namedChildren.filter((member) => !(member.type === 'primitive_type' && member.text.toLowerCase() === 'null'));
  return nonNull.length === 1 ? hintedClassName(nonNull[0]) : undefined;
}

/** The type hint written on a parameter or property declaration, if any */
export function typeHintOf(declaration: Node): Node | undefined {
  return declaration.namedChildren.find((child) => TYPE_HINTS.has(child.type));
}

/** The class a function's declared return type names, as written: `: Cron_Event`, `: ?Cron_Event` */
export function returnTypeName(fn: Node): Node | undefined {
  return hintedClassName(fn.childForFieldName('return_type') ?? undefined);
}

/** Every parameter's name (without the `$`), in position order, and whether it is a promoted property */
export function parameterNames(fn: Node): { name: string; promoted: boolean }[] {
  return (fn.childForFieldName('parameters')?.namedChildren ?? []).flatMap((parameter) => {
    const name = parameter.childForFieldName('name')?.text.replace(/^\$/, '');
    return name === undefined ? [] : [{ name, promoted: parameter.type === 'property_promotion_parameter' }];
  });
}

/** Parameters of a function, method or closure whose hint names one class */
export function typedParameters(fn: Node, kinds: ReadonlySet<string> = PARAMETER_TYPES): TypedName[] {
  return (fn.childForFieldName('parameters')?.namedChildren ?? [])
    .filter((parameter) => kinds.has(parameter.type))
    .flatMap((parameter) => typedName(parameter, parameter.namedChildren.find((child) => child.type === 'variable_name')));
}

/** `private Logger $a, $b;` — one hint shared by every property the declaration lists */
export function typedProperties(declaration: Node): TypedName[] {
  const hint = typeHintOf(declaration);
  return declaration.namedChildren
    .filter((child) => child.type === 'property_element')
    .flatMap((property) => typedName(property, property.namedChildren.find((child) => child.type === 'variable_name'), hint));
}

function typedName(declaration: Node, variable: Node | undefined, hint = typeHintOf(declaration)): TypedName[] {
  const className = hintedClassName(hint);
  const name = variable?.text.replace(/^\$/, '');
  return className && name ? [{ name, className }] : [];
}

/**
 * Untyped properties a constructor fills with a known class: `$this->db = new Db()`, or `$this->mailer = $mailer`
 * from a typed parameter — the usual way before PHP 7.4 typed properties. In source order; nested anonymous
 * classes are skipped (their `$this` is another object).
 */
export function constructorAssignedTypes(constructor: Node): TypedName[] {
  const parameters = new Map(typedParameters(constructor).map(({ name, className }) => [name, className]));
  const body = constructor.childForFieldName('body');
  if (!body) return [];
  return body.descendantsOfType('assignment_expression').flatMap((assignment) => {
    if (!assignment || insideAnonymousClass(assignment, body)) return [];
    const left = assignment.childForFieldName('left');
    const right = assignment.childForFieldName('right');
    if (left?.type !== 'member_access_expression' || left.childForFieldName('object')?.text !== '$this' || !right) return [];
    const name = left.childForFieldName('name');
    if (name?.type !== 'name') return [];
    const className = right.type === 'variable_name'
      ? parameters.get(right.text.replace(/^\$/, ''))
      : right.type === 'object_creation_expression' ? right.namedChildren.find((child) => NAME_TYPES.has(child.type)) : undefined;
    return className ? [{ name: name.text, className }] : [];
  });
}

function insideAnonymousClass(node: Node, stop: Node): boolean {
  for (let current = node.parent; current && current.id !== stop.id; current = current.parent) {
    if (current.type === 'anonymous_class' || current.type === 'declaration_list') return true;
  }
  return false;
}
