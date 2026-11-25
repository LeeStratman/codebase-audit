import type { Node } from 'web-tree-sitter';
import { NAME_TYPES } from './node-types.ts';

/** WordPress functions whose callback argument the runtime invokes later, with that argument's position and name */
const HOOK_REGISTRARS: Readonly<Record<string, { position: number; name: string }>> = {
  add_action: { position: 1, name: 'callback' },
  add_filter: { position: 1, name: 'callback' },
  add_shortcode: { position: 1, name: 'callback' },
  register_activation_hook: { position: 1, name: 'callback' },
  register_deactivation_hook: { position: 1, name: 'callback' },
};

/** A callback as written: a function name, or a [type, 'method'] pair whose method may be a variable (`[self::class, $read]`) */
export type WrittenCallback =
  | { kind: 'function'; name: string }
  | { kind: 'method'; type: CallbackType; method: string | Node };

export type CallbackType =
  | { kind: 'enclosing' }
  | { kind: 'written-name'; node: Node }
  | { kind: 'literal-name'; name: string };

export interface FoundCallback { node: Node; callback: WrittenCallback; }
export interface HookRegistration extends FoundCallback { hookName: string; }

export interface CallArgument { name: string | undefined; value: Node; }

/** `add_action( 'init', … )` and friends; undefined for other calls or callbacks that can't be traced (closures, variables) */
export function hookRegistration(call: Node, namespace: string): HookRegistration | undefined {
  const registrar = call.childForFieldName('function')?.text.replace(/^\\/, '').toLowerCase();
  const slot = registrar === undefined ? undefined : HOOK_REGISTRARS[registrar];
  if (!slot) return undefined;
  const args = callArguments(call);
  const value = args.find((arg) => arg.name === slot.name)?.value ?? args.filter((arg) => !arg.name)[slot.position]?.value;
  const callback = value && writtenCallback(value, namespace);
  if (!value || !callback) return undefined;
  const first = args[0]?.value;
  return { node: value, callback, hookName: (first && constantString(first, namespace)) ?? registrar! };
}

/**
 * Every callback-shaped value among a call's arguments, looking inside option arrays too:
 * `usort($a, [$this, 'cmp'])`, `register_rest_route(…, ['callback' => [$this, 'get']])`.
 */
export function callbacksIn(call: Node, namespace: string): FoundCallback[] {
  const found: FoundCallback[] = [];
  const pending = callArguments(call).map((arg) => arg.value);
  while (pending.length > 0) {
    const value = unwrapReference(pending.pop()!);
    const callback = writtenCallback(value, namespace);
    if (callback) found.push({ node: value, callback });
    else if (value.type === 'array_creation_expression') pending.push(...arrayValues(value));
  }
  return found;
}

/** Positional and named (`callback: 'fn'`) arguments of any call or `new` */
export function callArguments(call: Node): CallArgument[] {
  const list = call.childForFieldName('arguments') ?? call.namedChildren.find((child) => child.type === 'arguments');
  return (list?.namedChildren ?? [])
    .filter((argument) => argument.type === 'argument')
    .flatMap((argument) => {
      const value = argument.namedChildren.at(-1);
      return value ? [{ name: argument.childForFieldName('name')?.text, value }] : [];
    });
}

export function writtenCallback(value: Node, namespace: string): WrittenCallback | undefined {
  const literal = constantString(value, namespace);
  if (literal !== undefined) return callbackFromString(literal);
  const concatenated = classConcatenatedCallback(value, namespace);
  if (concatenated) return concatenated;
  if (value.type !== 'array_creation_expression') return undefined;
  const elements = value.namedChildren.filter((child) => child.type === 'array_element_initializer');
  if (elements.length !== 2 || elements.some(isKeyed)) return undefined;
  const [typeExpression, methodExpression] = elements.map((element) => unwrapReference(element.namedChildren.at(-1)!));
  const method = methodExpression && (constantString(methodExpression, namespace) ?? (methodExpression.type === 'variable_name' ? methodExpression : undefined));
  const type = typeExpression && callbackType(typeExpression, namespace);
  return method && type ? { kind: 'method', type, method } : undefined;
}

/** `Ns\Cls:method`, Slim's route-handler notation (one colon); a PHP callable string uses two */
const SLIM_HANDLER = /^([A-Za-z_\\][\w\\]*):([A-Za-z_]\w*)$/;
/** What follows `X::class .` in a handler: `':method'` (Slim) or `'::method'` (a PHP callable string) */
const METHOD_SUFFIX = /^::?([A-Za-z_]\w*)$/;

/** 'my_function', 'Ns\my_function', 'Ns\Cls::method' or Slim's 'Ns\Cls:method' — strings are always fully qualified */
function callbackFromString(literal: string): WrittenCallback {
  const name = literal.replace(/^\\/, '');
  const slim = SLIM_HANDLER.exec(name);
  if (slim) return { kind: 'method', type: { kind: 'literal-name', name: slim[1]! }, method: slim[2]! };
  const [typeName, method] = name.split('::');
  return method ? { kind: 'method', type: { kind: 'literal-name', name: typeName! }, method } : { kind: 'function', name };
}

/**
 * `Controller::class . ':method'`, the usual way Slim routes name a handler, and `Cls::class . '::method'`.
 * The class name needs the file's `use` imports, so it can't be folded into a string like the other forms.
 */
function classConcatenatedCallback(value: Node, namespace: string): WrittenCallback | undefined {
  if (value.type !== 'binary_expression' || value.childForFieldName('operator')?.type !== '.') return undefined;
  const left = value.childForFieldName('left');
  const right = value.childForFieldName('right');
  if (left?.type !== 'class_constant_access_expression' || !right) return undefined;
  const method = METHOD_SUFFIX.exec(constantString(right, namespace) ?? '')?.[1];
  const type = callbackType(left, namespace);
  return method && type ? { kind: 'method', type, method } : undefined;
}

function callbackType(expression: Node, namespace: string): CallbackType | undefined {
  if (expression.type === 'variable_name' && expression.text === '$this') return { kind: 'enclosing' };
  if (expression.type === 'name' && expression.text === '__CLASS__') return { kind: 'enclosing' };
  if (expression.type === 'scoped_property_access_expression') return staticPropertyType(expression, namespace);
  const literal = constantString(expression, namespace);
  if (literal !== undefined) return { kind: 'literal-name', name: literal.replace(/^\\/, '') };
  const namesClass = expression.type === 'class_constant_access_expression' && expression.namedChildren.at(-1)?.text.toLowerCase() === 'class';
  if (namesClass || expression.type === 'object_creation_expression') return writtenName(expression.namedChildren[0]);
  return undefined;
}

/**
 * `self::$_this` / `static::$instance` as a callback's class. It is the enclosing class when that class stores its
 * own instance there (`self::$_this = $this`, `new static()`); when nothing assigns the property, its declared
 * default names the class (`static $_this = '\\Ns\\Cls'` or `= Cls::class`). Otherwise the type is unknown.
 */
function staticPropertyType(access: Node, namespace: string): CallbackType | undefined {
  const key = ownStaticProperty(access);
  let owner: Node | null = access.parent;
  while (owner && owner.type !== 'class_declaration' && owner.type !== 'trait_declaration') owner = owner.parent;
  if (!key || !owner) return undefined;
  const className = owner.childForFieldName('name')?.text.toLowerCase();
  const assigned = owner.descendantsOfType('assignment_expression').map((assignment) => assignment && {
    left: assignment.childForFieldName('left'), right: assignment.childForFieldName('right'),
  }).filter((a) => a?.left?.type === 'scoped_property_access_expression' && ownStaticProperty(a.left) === key).map((a) => a!.right);
  if (assigned.length === 0) {
    const fallback = declaredDefault(owner, key);
    return fallback && fallback.type !== 'scoped_property_access_expression' ? callbackType(fallback, namespace) : undefined;
  }
  const ownInstance = assigned.every((right) => {
    if (right?.type === 'variable_name') return right.text === '$this';
    const created = right?.type === 'object_creation_expression' ? right.namedChildren[0]?.text.toLowerCase() : undefined;
    return created === 'self' || created === 'static' || (created !== undefined && created === className);
  });
  return ownInstance ? { kind: 'enclosing' } : undefined;
}

/** The initial value written in `static $name = …;` inside the class body */
function declaredDefault(owner: Node, propertyName: string): Node | undefined {
  const element = owner.descendantsOfType('property_element').find((e) => e?.namedChildren[0]?.text === propertyName);
  const value = element?.namedChildren.at(-1);
  if (!value || value === element?.namedChildren[0]) return undefined;
  return value.type === 'property_initializer' ? value.namedChildren[0] ?? undefined : value;
}

/** The property name of `self::$p` / `static::$p`, or undefined for other scopes */
function ownStaticProperty(access: Node): string | undefined {
  const scope = access.childForFieldName('scope') ?? access.namedChildren[0];
  const name = access.childForFieldName('name') ?? access.namedChildren.at(-1);
  return scope && name && ['self', 'static'].includes(scope.text.toLowerCase()) ? name.text : undefined;
}

function writtenName(nameNode: Node | undefined): CallbackType | undefined {
  if (!nameNode) return undefined;
  if (nameNode.type === 'relative_scope' || ['self', 'static'].includes(nameNode.text.toLowerCase())) return { kind: 'enclosing' };
  return NAME_TYPES.has(nameNode.type) ? { kind: 'written-name', node: nameNode } : undefined;
}

/**
 * A string known without running the code: plain literals, `__NAMESPACE__`, and `.` concatenations of them —
 * e.g. `__NAMESPACE__ . '\\setup'`, the usual way namespaced themes register hooks.
 */
export function constantString(node: Node, namespace: string): string | undefined {
  if (node.type === 'parenthesized_expression') return node.namedChildren[0] && constantString(node.namedChildren[0], namespace);
  if (node.type === 'name' && node.text === '__NAMESPACE__') return namespace;
  if (node.type === 'binary_expression' && node.childForFieldName('operator')?.type === '.') {
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    const leftText = left ? constantString(left, namespace) : undefined;
    const rightText = right ? constantString(right, namespace) : undefined;
    return leftText !== undefined && rightText !== undefined ? leftText + rightText : undefined;
  }
  return stringLiteral(node);
}

/** Plain string literals only; interpolated strings can't be resolved statically */
function stringLiteral(node: Node): string | undefined {
  if (node.type !== 'string' && node.type !== 'encapsed_string') return undefined;
  const parts = node.namedChildren;
  if (parts.some((part) => part.type !== 'string_content' && part.type !== 'escape_sequence')) return undefined;
  return parts.map((part) => (part.type === 'escape_sequence' ? part.text.slice(1) : part.text)).join('').replaceAll('\\\\', '\\');
}

/** `&$this` in the legacy `array( &$this, 'run' )` callback idiom */
function unwrapReference(node: Node): Node {
  return node.type === 'by_ref' && node.namedChildren[0] ? node.namedChildren[0] : node;
}

function arrayValues(array: Node): Node[] {
  return array.namedChildren
    .filter((child) => child.type === 'array_element_initializer')
    .flatMap((element) => element.namedChildren.at(-1) ?? []);
}

/**
 * An array written outside any call's arguments — `'test' => [ self::class, 'run_test' ]` returned from a filter —
 * which `callbacksIn` does not reach
 */
export function isOutsideCallArguments(array: Node): boolean {
  let current = array.parent;
  while (current && (current.type === 'array_element_initializer' || current.type === 'array_creation_expression' || current.type === 'by_ref')) current = current.parent;
  return current?.type !== 'argument';
}

/** `'key' => value`: an options array, never a [type, method] callable */
export function isKeyed(element: Node): boolean {
  return element.children.some((child) => child.type === '=>');
}
