import type { Node } from 'web-tree-sitter';
import type { CallPattern } from '../../../core/conventions/index.ts';
import { externalElementId } from '../../../core/model/index.ts';
import type { ElementId, SourceLocation } from '../../../core/model/index.ts';
import type { BindableValue, Hole, PendingFact } from '../shared/bindings.ts';
import { expression, joined, writtenText } from '../shared/folding.ts';
import { calleeOf, FUNCTION_SCOPE_TYPES } from './node-types.ts';
import { parameterNames } from './scopes.ts';
import { stringValue } from './string-literal.ts';

/** What folding and matching need from the reference walk */
export interface TsFoldSite {
  /** top-level `const NAME = …` in this file whose value is at least partly known */
  constants: ReadonlyMap<string, BindableValue>;
  /** the element a name or member expression resolves to through the file's imports; undefined if unbound */
  resolve(node: Node): ElementId | undefined;
  /** true when the name is neither imported nor declared in an enclosing function */
  isGlobal(name: string): boolean;
  /** the value of a `const` declared earlier in an enclosing function body */
  local(identifier: Node): Node | undefined;
  /** the enclosing function's parameter of this name, as the hole its callers fill */
  parameter(name: string): Hole | undefined;
  /** the function declared in the repo that a callee names, whose `return` can stand in for the call */
  callTarget(callee: Node): ElementId | undefined;
  /** `action` in `action.path( … )` when it is annotated with an in-repo interface, whose members have no bodies */
  descriptorType(object: Node): ElementId | undefined;
}

/** Folding with nothing but the file's own constants: used for the constants themselves */
const CONSTANTS_ONLY: Omit<TsFoldSite, 'constants'> = {
  resolve: () => undefined, isGlobal: () => false, local: () => undefined, parameter: () => undefined, callTarget: () => undefined, descriptorType: () => undefined,
};

/** `fetch(…)`/`wp.apiFetch(…)` by written name when global; `apiFetch(…)` by the package it was imported from */
export function matchingPatterns(call: Node, patterns: readonly CallPattern[], site: TsFoldSite): CallPattern[] {
  const callee = calleeOf(call);
  if (!callee || patterns.length === 0) return [];
  const resolved = site.resolve(callee);
  return patterns.filter((pattern) => {
    if (pattern.callee.module !== undefined) return resolved === externalElementId('ts', pattern.callee.module);
    return callee.text === pattern.callee.name && resolved === undefined && site.isGlobal(callee.text.split('.')[0]!);
  });
}

/** Its arguments may still hold holes, so the fact is filled in once every file has been read */
export function callSiteFact(call: Node, pattern: CallPattern, callerId: ElementId, location: SourceLocation, site: TsFoldSite): PendingFact {
  const args: Record<string, BindableValue> = {};
  for (const path of pattern.args) {
    const node = argumentAt(call, path);
    if (node) args[path] = foldTs(node, site);
  }
  return { pattern, args, callerId, location };
}

/** '0.path' → the `path` property of the first argument's object literal (`{ path }` shorthand included) */
function argumentAt(call: Node, path: string): Node | undefined {
  const [position, ...keys] = path.split('.');
  let node: Node | undefined = call.childForFieldName('arguments')?.namedChildren[Number(position)] ?? undefined;
  for (const key of keys) node = node && propertyValue(node, key);
  return node;
}

function propertyValue(object: Node, key: string): Node | undefined {
  if (object.type !== 'object') return undefined;
  for (const entry of object.namedChildren) {
    if (entry.type === 'shorthand_property_identifier' && entry.text === key) return entry;
    const name = entry.type === 'pair' ? entry.childForFieldName('key') : null;
    const written = name?.type === 'string' ? stringValue(name) : name?.text;
    if (written === key) return entry.childForFieldName('value') ?? undefined;
  }
  return undefined;
}

/**
 * Describes a value's structure; meaning is left to the convention packs. What the enclosing function receives, what
 * an in-repo helper returns, and what a typed descriptor's method gives become holes that are filled one step away.
 */
export function foldTs(node: Node, site: TsFoldSite): BindableValue {
  switch (node.type) {
    case 'parenthesized_expression': return node.namedChildren[0] ? foldTs(node.namedChildren[0], site) : expression(node);
    case 'string': return { kind: 'string', value: stringValue(node) };
    case 'template_string': return joined(node.namedChildren.map((part) => templatePart(part, site)));
    case 'binary_expression':
      if (node.childForFieldName('operator')?.type !== '+') return expression(node);
      return joined([node.childForFieldName('left'), node.childForFieldName('right')].map((part) => (part ? foldTs(part, site) : expression(node))));
    case 'call_expression': return foldCall(node, site);
    case 'identifier':
    case 'shorthand_property_identifier': return foldName(node, site);
    default: return expression(node);
  }
}

/** A typed descriptor's method is checked first: its interface member resolves in the repo but has no body to return from */
function foldCall(call: Node, site: TsFoldSite): BindableValue {
  const callee = calleeOf(call);
  const args = (call.childForFieldName('arguments')?.namedChildren ?? []).map((arg) => foldTs(arg, site));
  const object = callee?.type === 'member_expression' ? callee.childForFieldName('object') : null;
  const property = callee?.childForFieldName('property')?.text;
  const type = object && property ? site.descriptorType(object) : undefined;
  if (type && property) return { kind: 'hole', hole: { kind: 'descriptor', type, property }, text: writtenText(call) };
  const owner = callee && site.callTarget(callee);
  if (owner) return { kind: 'hole', hole: { kind: 'return', owner, args }, text: writtenText(call) };
  return { kind: 'call', callee: callee?.text ?? '', args };
}

/** A local `const`, then a parameter, then a file constant, then an in-repo element */
function foldName(node: Node, site: TsFoldSite): BindableValue {
  const local = site.local(node);
  if (local) return foldTs(local, site);
  const hole = site.parameter(node.text);
  if (hole) return { kind: 'hole', hole, text: writtenText(node) };
  const constant = site.constants.get(node.text);
  if (constant !== undefined) return constant;
  const element = site.resolve(node);
  return element ? { kind: 'element', id: element } : expression(node);
}

function templatePart(part: Node, site: TsFoldSite): BindableValue {
  if (part.type === 'string_fragment') return { kind: 'string', value: part.text };
  if (part.type === 'escape_sequence') return { kind: 'string', value: part.text.slice(1) };
  return part.type === 'template_substitution' && part.namedChildren[0] ? foldTs(part.namedChildren[0], site) : expression(part);
}

/**
 * `const url = addQueryArgs( path, … )` in an enclosing function body, declared before the name is used — which also
 * means two constants can never fold through each other. A function in between whose parameter has the same name hides it.
 */
export function localConstantValue(identifier: Node): Node | undefined {
  for (let scope = identifier.parent; scope; scope = scope.parent) {
    if (FUNCTION_SCOPE_TYPES.has(scope.type) && parameterNames(scope).includes(identifier.text)) return undefined;
    if (scope.type !== 'statement_block') continue;
    for (const statement of scope.namedChildren) {
      if (statement.type !== 'lexical_declaration' || !statement.text.startsWith('const') || statement.startIndex >= identifier.startIndex) continue;
      for (const declarator of statement.namedChildren.filter((child) => child.type === 'variable_declarator')) {
        const value = declarator.childForFieldName('value');
        if (declarator.childForFieldName('name')?.text === identifier.text && value) return value;
      }
    }
  }
  return undefined;
}

/**
 * Top-level `const NAME = …` whose value is a string, or a template or concatenation with at least one known part —
 * `` `/${ REST_NAMESPACE }/internal/my-work` `` keeps its known tail even though the namespace is read at run time
 */
export function fileConstants(root: Node): Map<string, BindableValue> {
  const constants = new Map<string, BindableValue>();
  for (const statement of root.namedChildren) {
    const declaration = statement.type === 'export_statement' ? statement.childForFieldName('declaration') : statement;
    if (declaration?.type !== 'lexical_declaration' || !declaration.text.startsWith('const')) continue;
    for (const declarator of declaration.namedChildren.filter((child) => child.type === 'variable_declarator')) {
      const name = declarator.childForFieldName('name');
      const value = declarator.childForFieldName('value');
      const folded = value && foldTs(value, { ...CONSTANTS_ONLY, constants });
      if (name?.type === 'identifier' && (folded?.kind === 'string' || folded?.kind === 'concat')) constants.set(name.text, folded);
    }
  }
  return constants;
}
