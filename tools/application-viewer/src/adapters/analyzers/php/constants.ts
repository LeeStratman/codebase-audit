import { posix } from 'node:path';
import type { Node } from 'web-tree-sitter';
import { descendants } from '../shared/syntax.ts';
import { callArguments, isKeyed } from './callbacks.ts';
import { qualify, resolveClassName } from './names.ts';
import type { NameContext } from './names.ts';
import { declaredConstantName } from './parsable-source.ts';
import { namespaceScopes } from './scopes.ts';

/**
 * A constant's value as written: literal text, another constant, a magic constant, a concatenation of these, or a
 * list of them (`[ A::class, ...B::LIST ]`)
 */
type ConstantExpression =
  | { kind: 'string'; value: string }
  | { kind: 'class-constant'; className: string; name: string }
  | { kind: 'global-constant'; name: string }
  | { kind: 'concat'; parts: ConstantExpression[] }
  | { kind: 'list'; items: ({ spread: boolean; value: ConstantExpression })[] };

/** `X::class` is the class's name, not a constant declared on it */
const CLASS_NAME_CONSTANT = 'class';

const CLASS_LIKE = new Set(['class_declaration', 'interface_declaration', 'trait_declaration', 'enum_declaration']);
/** Deep enough for real chains (A::X = B::Y = 'v'), and a stop for cycles (A::X = B::Y, B::Y = A::X) */
const MAX_DEPTH = 8;

/**
 * Constants from every file, so a REST namespace kept in one class (`Routes::NAMESPACE = Links::REST_NAMESPACE`) or a
 * plugin-file constant (`define( 'ACME_FILE', __FILE__ )`) folds wherever it is used. Values are kept as written and
 * resolved on lookup, since a constant may name one declared in a file not yet read.
 */
export class PhpConstantTable {
  private readonly classConstants = new Map<string, ConstantExpression>();
  private readonly globalConstants = new Map<string, ConstantExpression>();

  /** Called once per file, in path order: the first declaration of a name wins */
  collect(root: Node, path: string): void {
    for (const scope of namespaceScopes(root)) {
      for (const statement of scope.statements) {
        for (const node of descendants(statement)) this.collectNode(node, scope.context, path);
      }
    }
  }

  /** The text of `NAME`, `Class::NAME`, `self::NAME` or `static::NAME` at a use site, when every part is known */
  valueAt(node: Node, context: NameContext): string | undefined {
    const expression = constantReference(node, context);
    return expression && this.evaluate(expression, 0);
  }

  /**
   * The entries of a list known without running the code — `self::COMPONENTS`, or a `[ … ]` written in place — with
   * `X::class` as the class's qualified name and `...Y::LIST` spread in. Undefined unless every entry is known.
   */
  listAt(node: Node, context: NameContext): string[] | undefined {
    const expression = parse(node, context, '');
    return expression && this.evaluateList(expression, 0);
  }

  private collectNode(node: Node, context: NameContext, path: string): void {
    if (node.type === 'const_element') {
      const [name, value] = node.namedChildren;
      const owner = enclosingClassName(node, context);
      const expression = value && parse(value, context, path);
      if (!name || !expression) return;
      const declared = declaredConstantName(name.text);
      if (owner !== undefined) setOnce(this.classConstants, classKey(owner, declared), expression);
      else setOnce(this.globalConstants, qualify(context.namespace, declared), expression);
    } else if (node.type === 'function_call_expression' && node.childForFieldName('function')?.text.replace(/^\\/, '').toLowerCase() === 'define') {
      const [name, value] = callArguments(node).map((argument) => argument.value);
      const written = name && parse(name, context, path);
      const expression = value && parse(value, context, path);
      if (written?.kind === 'string' && expression) setOnce(this.globalConstants, written.value.replace(/^\\/, ''), expression);
    }
  }

  private evaluate(expression: ConstantExpression, depth: number): string | undefined {
    if (depth > MAX_DEPTH) return undefined;
    switch (expression.kind) {
      case 'string': return expression.value;
      case 'class-constant':
      case 'global-constant': {
        const found = this.declaration(expression);
        return found && this.evaluate(found, depth + 1);
      }
      case 'concat': {
        const parts = expression.parts.map((part) => this.evaluate(part, depth + 1));
        return parts.every((part) => part !== undefined) ? parts.join('') : undefined;
      }
      case 'list': return undefined;
    }
  }

  private evaluateList(expression: ConstantExpression, depth: number): string[] | undefined {
    if (depth > MAX_DEPTH) return undefined;
    if (expression.kind !== 'list') {
      const found = this.declaration(expression);
      return found && this.evaluateList(found, depth + 1);
    }
    const entries = expression.items.map(({ spread, value }) => {
      if (spread) return this.evaluateList(value, depth + 1);
      const entry = value.kind === 'class-constant' && value.name === CLASS_NAME_CONSTANT ? value.className : this.evaluate(value, depth + 1);
      return entry === undefined ? undefined : [entry];
    });
    return entries.every((entry) => entry !== undefined) ? entries.flat() : undefined;
  }

  /** What a constant reference was declared as */
  private declaration(expression: ConstantExpression): ConstantExpression | undefined {
    if (expression.kind === 'class-constant') return this.classConstants.get(classKey(expression.className, expression.name));
    if (expression.kind === 'global-constant') return this.globalConstants.get(expression.name) ?? this.globalConstants.get(expression.name.split('\\').at(-1)!);
    return undefined;
  }
}

function parse(node: Node, context: NameContext, path: string): ConstantExpression | undefined {
  if (node.type === 'parenthesized_expression') return node.namedChildren[0] && parse(node.namedChildren[0], context, path);
  if (node.type === 'binary_expression' && node.childForFieldName('operator')?.type === '.') {
    const parts = [node.childForFieldName('left'), node.childForFieldName('right')].map((part) => part && parse(part, context, path));
    return parts.every((part) => part) ? { kind: 'concat', parts: parts as ConstantExpression[] } : undefined;
  }
  if (node.type === 'array_creation_expression') return parseList(node, context, path);
  if (node.type === 'name' && node.text === '__FILE__') return { kind: 'string', value: path };
  if (node.type === 'name' && node.text === '__DIR__') return { kind: 'string', value: posix.dirname(path) };
  if (node.type === 'name' && node.text === '__NAMESPACE__') return { kind: 'string', value: context.namespace };
  if (node.type === 'string' || node.type === 'encapsed_string') {
    const content = node.namedChildren;
    if (content.some((part) => part.type !== 'string_content' && part.type !== 'escape_sequence')) return undefined;
    return { kind: 'string', value: content.map((part) => (part.type === 'escape_sequence' ? part.text.slice(1) : part.text)).join('') };
  }
  return constantReference(node, context);
}

/** `[ A::class, ...B::LIST ]`; a keyed entry means it is not a list */
function parseList(array: Node, context: NameContext, path: string): ConstantExpression | undefined {
  const items: { spread: boolean; value: ConstantExpression }[] = [];
  for (const element of array.namedChildren.filter((child) => child.type === 'array_element_initializer')) {
    if (isKeyed(element)) return undefined;
    const written = element.namedChildren[0];
    const spread = written?.type === 'variadic_unpacking';
    const valueNode = spread ? written.namedChildren[0] : written;
    const value = valueNode && parse(valueNode, context, path);
    if (!value) return undefined;
    items.push({ spread, value });
  }
  return { kind: 'list', items };
}

/** `NAME` or `Class::NAME`, with the class resolved against the file's namespace and `use` imports */
function constantReference(node: Node, context: NameContext): ConstantExpression | undefined {
  if (node.type === 'name' || node.type === 'qualified_name') {
    return /^[A-Z_][A-Z0-9_\\]*$/i.test(node.text) ? { kind: 'global-constant', name: resolveClassName(node.text, context) } : undefined;
  }
  if (node.type !== 'class_constant_access_expression') return undefined;
  const [scope, name] = [node.namedChildren[0], node.namedChildren.at(-1)];
  if (!scope || !name || name === scope) return undefined;
  const written = scope.text.toLowerCase();
  const className = written === 'self' || written === 'static' ? enclosingClassName(node, context) : written === 'parent' ? undefined : resolveClassName(scope.text, context);
  return className === undefined ? undefined : { kind: 'class-constant', className, name: name.text };
}

function enclosingClassName(node: Node, context: NameContext): string | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'anonymous_class') return undefined;
    if (CLASS_LIKE.has(current.type)) {
      const name = current.childForFieldName('name')?.text;
      return name === undefined ? undefined : qualify(context.namespace, name);
    }
  }
  return undefined;
}

/** Class names are case-insensitive in PHP; constant names are not */
function classKey(className: string, name: string): string {
  return `${className.toLowerCase()}::${name}`;
}

function setOnce<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (!map.has(key)) map.set(key, value);
}
