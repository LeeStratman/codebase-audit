import type { Node } from 'web-tree-sitter';

const NAMED_TYPES = new Set(['type_identifier', 'generic_type', 'nested_type_identifier']);
const PARAMETER_TYPES = new Set(['required_parameter', 'optional_parameter']);
const PARAMETER_PROPERTY_MODIFIERS = new Set(['accessibility_modifier', 'readonly']);

/** A parameter or field name with the named type its annotation gives */
export interface TypedName { name: string; type: Node; }

/** The one named type an annotation gives: `Logger`, `Repo<T>`, `ns.Logger`, `Logger | null | undefined` */
export function annotatedType(annotation: Node | null | undefined): Node | undefined {
  const type = annotation?.type === 'type_annotation' ? annotation.namedChildren[0] : annotation;
  if (type && NAMED_TYPES.has(type.type)) return type;
  if (type?.type !== 'union_type') return undefined;
  const nonEmpty = type.namedChildren.filter((member) => !isNullish(member));
  return nonEmpty.length === 1 ? annotatedType(nonEmpty[0]) : undefined;
}

/** The named element type of a `T[]` or `Array<T>` return annotation: `immediateActions(): ImmediateAction[]` */
export function returnedListType(fn: Node): Node | undefined {
  const annotation = fn.childForFieldName('return_type');
  const type = annotation?.type === 'type_annotation' ? annotation.namedChildren[0] : annotation;
  if (type?.type === 'array_type') return annotatedType(type.namedChildren[0]);
  const isArrayGeneric = type?.type === 'generic_type' && type.childForFieldName('name')?.text === 'Array';
  return isArrayGeneric ? annotatedType(type.childForFieldName('type_arguments')?.namedChildren[0]) : undefined;
}

/** Each parameter's simple name, in position order; a destructured parameter keeps its position with no name */
export function parameterNames(fn: Node): (string | undefined)[] {
  const single = fn.childForFieldName('parameter');
  if (single) return [single.type === 'identifier' ? single.text : undefined];
  return (fn.childForFieldName('parameters')?.namedChildren ?? [])
    .filter((parameter) => PARAMETER_TYPES.has(parameter.type))
    .map((parameter) => {
      const pattern = parameter.childForFieldName('pattern');
      return pattern?.type === 'identifier' ? pattern.text : undefined;
    });
}

/** Simple-named parameters with a named type; destructured parameters are skipped */
export function typedParameters(fn: Node): TypedName[] {
  return parametersOf(fn).flatMap((parameter) => typedName(parameter.childForFieldName('pattern'), parameter.childForFieldName('type')));
}

/** Typed fields of a class, including constructor parameter properties (`constructor(private repo: Repo)`) */
export function typedFields(classNode: Node): TypedName[] {
  const members = classNode.childForFieldName('body')?.namedChildren ?? [];
  return members.flatMap((member) => {
    if (member.type === 'public_field_definition') return typedName(member.childForFieldName('name'), member.childForFieldName('type'));
    if (member.type !== 'method_definition' || member.childForFieldName('name')?.text !== 'constructor') return [];
    return parametersOf(member)
      .filter((parameter) => parameter.namedChildren.some((child) => PARAMETER_PROPERTY_MODIFIERS.has(child.type)))
      .flatMap((parameter) => typedName(parameter.childForFieldName('pattern'), parameter.childForFieldName('type')));
  });
}

function parametersOf(fn: Node): Node[] {
  return (fn.childForFieldName('parameters')?.namedChildren ?? []).filter((parameter) => PARAMETER_TYPES.has(parameter.type));
}

function typedName(name: Node | null, annotation: Node | null): TypedName[] {
  const type = annotatedType(annotation);
  const isSimpleName = name?.type === 'identifier' || name?.type === 'property_identifier' || name?.type === 'private_property_identifier';
  return type && name && isSimpleName ? [{ name: name.text, type }] : [];
}

function isNullish(type: Node): boolean {
  if (type.type === 'literal_type') return type.namedChildren[0]?.type === 'null' || type.namedChildren[0]?.type === 'undefined';
  return type.type === 'predefined_type' && type.text === 'undefined';
}
