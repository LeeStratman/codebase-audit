import type { Node } from 'web-tree-sitter';
import type { ElementId } from '../../../core/model/index.ts';
import { resolveClassName } from './names.ts';
import { NAME_TYPES } from './node-types.ts';
import { pathOfElement } from './symbols.ts';
import type { PhpSymbolTable } from './symbols.ts';

/** The names a type declaration builds on, as written */
export interface SupertypeNames<T = Node> { extends: T[]; implements: T[]; traits: T[]; }

export function supertypeNames(typeNode: Node): SupertypeNames {
  const namesIn = (clauseType: string) => typeNode.namedChildren
    .filter((child) => child.type === clauseType)
    .flatMap((clause) => clause.namedChildren.filter((child) => NAME_TYPES.has(child.type)));
  const traits = (typeNode.childForFieldName('body')?.namedChildren ?? [])
    .filter((member) => member.type === 'use_declaration')
    .flatMap((use) => use.namedChildren.filter((child) => NAME_TYPES.has(child.type)));
  return { extends: namesIn('base_clause'), implements: namesIn('class_interface_clause'), traits };
}

/**
 * After pass 1: records each in-repo type's parent class, traits and interfaces, for inherited-method lookup.
 * An interface's `extends` list names more interfaces, not a parent class.
 */
export function linkSupertypes(symbols: PhpSymbolTable): void {
  for (const { id, context, isInterface, supertypeNames: names } of symbols.declaredTypes) {
    symbols.resolvingFrom(pathOfElement(id));
    const resolveAll = (written: string[]) => written
      .map((name) => symbols.type(resolveClassName(name, context)))
      .filter((resolved): resolved is ElementId => resolved !== undefined);
    const [parent] = isInterface ? [] : resolveAll(names.extends.slice(0, 1));
    const interfaces = resolveAll(isInterface ? names.extends : names.implements);
    const traits = resolveAll(names.traits);
    symbols.setSupertypes(id, parent === undefined ? { traits, interfaces } : { parent, traits, interfaces });
  }
  symbols.resolvingFrom(undefined);
}
