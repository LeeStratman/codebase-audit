import type { Node, Tree } from 'web-tree-sitter';
import type { ElementId } from '../../../core/model/index.ts';
import { syntaxKey } from '../shared/syntax.ts';
import type { Binding, DeclaredFile, ProjectIndex } from './declared-file.ts';
import { CLASS_TYPES, FUNCTION_SCOPE_TYPES } from './node-types.ts';
import { annotatedType } from './type-annotations.ts';

/**
 * What the declarations say about types across the whole project, gathered before any call is resolved so that
 * file order does not matter: each class's superclass (and each interface's extended interfaces), and the in-repo
 * type each function or method is annotated to return.
 */
export interface TypeFacts {
  /** The member named `name` on the type or the nearest supertype declaring it */
  memberOf(typeId: ElementId, name: string): ElementId | undefined;
  /** The in-repo class or interface a function returns, unwrapping `Promise<T>` */
  returnTypeOf(functionId: ElementId): ElementId | undefined;
}

export interface TypeFactsBuilder {
  /** Pass 2a': reads one file's heritage clauses and return annotations, with the names its imports bind */
  collect(declared: DeclaredFile, tree: Tree, bindings: ReadonlyMap<string, Binding>): void;
  facts(): TypeFacts;
}

export function createTypeFacts(index: ProjectIndex): TypeFactsBuilder {
  const supertypes = new Map<ElementId, ElementId[]>();
  const returns = new Map<ElementId, ElementId>();

  const memberOf = (typeId: ElementId, name: string): ElementId | undefined => {
    const visited = new Set<ElementId>();
    const pending = [typeId];
    while (pending.length > 0) {
      const current = pending.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      const own = index.membersOf(current)?.get(name);
      if (own) return own;
      pending.push(...(supertypes.get(current) ?? []));
    }
    return undefined;
  };

  return {
    collect(declared, tree, bindings) {
      const typeNamed = (node: Node | null | undefined): ElementId | undefined => {
        const id = writtenTypeId(node, bindings, index);
        return id && index.membersOf(id) ? id : undefined;
      };
      const pending = [tree.rootNode];
      while (pending.length > 0) {
        const node = pending.pop()!;
        pending.push(...node.namedChildren);
        if (CLASS_TYPES.has(node.type) || node.type === 'interface_declaration') {
          const typeId = declared.owners.get(syntaxKey(node));
          const supers = typeId ? superTypeNodes(node).map(typeNamed).filter((id): id is ElementId => id !== undefined) : [];
          if (typeId && supers.length > 0) supertypes.set(typeId, supers);
        } else if (FUNCTION_SCOPE_TYPES.has(node.type) || node.type === 'method_signature' || node.type === 'abstract_method_signature') {
          const functionId = declared.owners.get(syntaxKey(node))
            ?? (node.parent?.type === 'variable_declarator' ? declared.owners.get(syntaxKey(node.parent)) : undefined);
          const returned = functionId ? typeNamed(unwrapPromise(annotatedType(node.childForFieldName('return_type')))) : undefined;
          if (functionId && returned) returns.set(functionId, returned);
        }
      }
    },
    facts: () => ({ memberOf, returnTypeOf: (functionId) => returns.get(functionId) }),
  };
}

/** `class A extends B`, `class A extends ns.B`, `interface I extends J, K` */
function superTypeNodes(declaration: Node): Node[] {
  const heritage = declaration.namedChildren.find((child) => child.type === 'class_heritage') ?? declaration;
  return heritage.namedChildren.flatMap((clause) => {
    if (clause.type === 'extends_clause') return clause.childForFieldName('value') ?? [];
    if (clause.type === 'extends_type_clause') return clause.namedChildren;
    return [];
  });
}

function unwrapPromise(type: Node | undefined): Node | undefined {
  if (type?.type !== 'generic_type' || type.childForFieldName('name')?.text !== 'Promise') return type;
  return annotatedType(type.childForFieldName('type_arguments')?.namedChildren[0]);
}

/** The element a written type or class expression names: `B`, `B<T>`, `ns.B` (namespace import) */
function writtenTypeId(node: Node | null | undefined, bindings: ReadonlyMap<string, Binding>, index: ProjectIndex): ElementId | undefined {
  if (!node) return undefined;
  if (node.type === 'generic_type') return writtenTypeId(node.childForFieldName('name') ?? node.namedChildren[0], bindings, index);
  if (node.type === 'identifier' || node.type === 'type_identifier') {
    const binding = bindings.get(node.text);
    return binding?.kind === 'element' ? binding.id : undefined;
  }
  if (node.type === 'nested_type_identifier' || node.type === 'member_expression') {
    const [module, name] = node.type === 'member_expression'
      ? [node.childForFieldName('object'), node.childForFieldName('property')]
      : [node.childForFieldName('module'), node.childForFieldName('name')];
    const binding = module ? bindings.get(module.text) : undefined;
    return binding?.kind === 'namespace' && name ? index.exportOf(binding.target, name.text) : undefined;
  }
  return undefined;
}
