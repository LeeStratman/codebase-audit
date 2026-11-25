import { posix } from 'node:path';
import type { Node } from 'web-tree-sitter';
import type { CallPattern } from '../../../core/conventions/index.ts';
import type { ElementId, SourceLocation } from '../../../core/model/index.ts';
import type { BindableValue, Hole, PendingFact } from '../shared/bindings.ts';
import { expression, joined, writtenText } from '../shared/folding.ts';
import { callArguments, constantString, isKeyed } from './callbacks.ts';
import { NAME_TYPES } from './node-types.ts';

const CALL_TYPES = new Set(['function_call_expression', 'member_call_expression', 'scoped_call_expression']);
const PARAMETER_TYPES = new Set(['variable_name', 'member_access_expression']);
const ARRAY_MERGE = 'array_merge';

/** What folding needs from the reference walk: where the call is, and what names resolve to in the repo */
export interface PhpFoldSite {
  path: string;
  namespace: string;
  /** the value of a constant (`NAME`, `Class::NAME`, `self::NAME`) declared anywhere in the repo, when known */
  constant(node: Node): string | undefined;
  /** the qualified class names of a constant `::class` list, or a list written in place, when every entry is known */
  list(node: Node): string[] | undefined;
  /** `$p` or `$this->p` when it is what the enclosing function's callers (or `new` sites) pass in */
  parameter(node: Node): Hole | undefined;
  /** the in-repo function or method a call reaches */
  callTarget(call: Node): ElementId | undefined;
  resolveCallback(value: Node): ElementId | undefined;
}

/** The patterns a call matches: a global function by name, or a method called on a named variable */
export function matchingPatterns(call: Node, patterns: readonly CallPattern[]): CallPattern[] {
  if (call.type === 'function_call_expression') {
    const callee = call.childForFieldName('function');
    if (!callee || !NAME_TYPES.has(callee.type)) return [];
    const name = callee.text.split('\\').at(-1)!.toLowerCase();
    return patterns.filter((pattern) => !pattern.callee.receiver && pattern.callee.name.toLowerCase() === name);
  }
  if (call.type === 'member_call_expression' || call.type === 'nullsafe_member_call_expression') {
    const receiver = call.childForFieldName('object')?.text;
    const method = call.childForFieldName('name')?.text.toLowerCase();
    return patterns.filter((pattern) => pattern.callee.receiver === receiver && pattern.callee.name.toLowerCase() === method);
  }
  return [];
}

/** Its arguments may still hold holes, so the fact is filled in once every file has been read */
export function callSiteFact(call: Node, pattern: CallPattern, callerId: ElementId, location: SourceLocation, site: PhpFoldSite): PendingFact {
  const args: Record<string, BindableValue> = {};
  for (const path of pattern.args) {
    const node = argumentAt(call, path);
    if (node) args[path] = foldPhp(node, site);
  }
  return { pattern, args, callerId, location };
}

/** '2.methods' → the value under key 'methods' in the third argument; '0' → the first argument */
function argumentAt(call: Node, path: string): Node | undefined {
  const [position, ...keys] = path.split('.');
  let node: Node | undefined = callArguments(call).filter((arg) => !arg.name)[Number(position)]?.value;
  for (const key of keys) node = node && arrayEntry(node, key);
  return node;
}

function arrayEntry(array: Node, key: string): Node | undefined {
  if (array.type !== 'array_creation_expression') return undefined;
  const elements = array.namedChildren.filter((child) => child.type === 'array_element_initializer');
  const keyed = elements.find((element) => isKeyed(element) && element.namedChildren[0] && constantString(element.namedChildren[0], '') === key);
  if (keyed) return keyed.namedChildren.at(-1) ?? undefined;
  return /^\d+$/.test(key) ? elements.filter((element) => !isKeyed(element))[Number(key)]?.namedChildren.at(-1) ?? undefined : undefined;
}

/**
 * Describes a value's structure; meaning is left to the convention packs. What the enclosing function receives, and
 * what an in-repo helper returns, become holes that are filled one step away.
 */
export function foldPhp(node: Node, site: PhpFoldSite): BindableValue {
  if (node.type === 'parenthesized_expression' && node.namedChildren[0]) return foldPhp(node.namedChildren[0], site);
  if (node.type === 'name') return foldName(node, site);
  if (node.type === 'class_constant_access_expression' || node.type === 'qualified_name') return constantOrList(node, site);
  if (node.type === 'binary_expression' && node.childForFieldName('operator')?.type === '.') {
    return joined([node.childForFieldName('left'), node.childForFieldName('right')].map((part) => (part ? foldPhp(part, site) : expression(node))));
  }
  if (node.type === 'string' || node.type === 'encapsed_string') return foldString(node, site);
  if (PARAMETER_TYPES.has(node.type)) return holeOr(site.parameter(node), node);
  if (CALL_TYPES.has(node.type)) return foldCall(node, site);
  const element = site.resolveCallback(node);
  if (element) return { kind: 'element', id: element };
  return node.type === 'array_creation_expression' ? listOr(site.list(node), node) : expression(node);
}

function foldCall(call: Node, site: PhpFoldSite): BindableValue {
  const args = callArguments(call).filter((arg) => !arg.name).map((arg) => foldPhp(arg.value, site));
  const owner = site.callTarget(call);
  if (owner) return { kind: 'hole', hole: { kind: 'return', owner, args }, text: writtenText(call) };
  if (call.type === 'scoped_call_expression') return expression(call);
  const callee = call.type === 'function_call_expression'
    ? call.childForFieldName('function')?.text ?? ''
    : `${call.childForFieldName('object')?.text}->${call.childForFieldName('name')?.text}`;
  if (callee.replace(/^\\/, '').toLowerCase() === ARRAY_MERGE && args.length > 0 && args.every((arg) => arg.kind === 'list')) {
    return { kind: 'list', items: args.flatMap((arg) => (arg.kind === 'list' ? arg.items : [])), text: writtenText(call) };
  }
  return { kind: 'call', callee, args };
}

function foldName(node: Node, site: PhpFoldSite): BindableValue {
  if (node.text === '__NAMESPACE__') return { kind: 'string', value: site.namespace };
  if (node.text === '__FILE__') return { kind: 'string', value: site.path };
  if (node.text === '__DIR__') return { kind: 'string', value: posix.dirname(site.path) };
  return constantOrList(node, site);
}

function constantOrList(node: Node, site: PhpFoldSite): BindableValue {
  const value = site.constant(node);
  return value === undefined ? listOr(site.list(node), node) : { kind: 'string', value };
}

/** Interpolated strings keep their literal parts, so `"FROM {$wpdb->prefix}items"` still shows its table */
function foldString(node: Node, site: PhpFoldSite): BindableValue {
  const literal = constantString(node, site.namespace);
  if (literal !== undefined) return { kind: 'string', value: literal };
  return joined(node.namedChildren.map((part): BindableValue => (part.type === 'string_content' || part.type === 'escape_sequence'
    ? { kind: 'string', value: part.type === 'escape_sequence' ? part.text.slice(1) : part.text }
    : foldPhp(part, site))));
}

function listOr(classNames: string[] | undefined, node: Node): BindableValue {
  return classNames === undefined ? expression(node) : { kind: 'list', items: classNames.map((value) => ({ kind: 'string', value })), text: writtenText(node) };
}

function holeOr(hole: Hole | undefined, node: Node): BindableValue {
  return hole ? { kind: 'hole', hole, text: writtenText(node) } : expression(node);
}
