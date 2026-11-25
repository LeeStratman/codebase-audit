import type { ElementId, Language, RelationshipId } from './types.ts';

export const ROOT_MODULE_NAME = '(root)';

/**
 * Built-in elements live outside the `module:`/`container:` namespaces, so no folder, config group or derived
 * name — even one literally named "(root)" — can merge into them.
 */
export const SYSTEM_ID = 'builtin:system' as ElementId;

/** Code-unit ordering — never localeCompare, whose result varies with the machine's locale */
export function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** '#' separates path from symbol in IDs, so a '#' inside a file name must not be read as that separator */
function escapePath(path: string): string {
  return path.replaceAll('%', '%25').replaceAll('#', '%23');
}

/** Lower-case letters, digits and '-' only; container keys built from it never contain the '/' module IDs split on */
export function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unnamed';
}

export function fileElementId(language: Language, path: string): ElementId {
  return `${language}:${escapePath(path)}` as ElementId;
}

export function symbolElementId(language: Language, path: string, qualifiedName: string): ElementId {
  return `${language}:${escapePath(path)}#${qualifiedName}` as ElementId;
}

export function externalElementId(language: Language, qualifiedName: string): ElementId {
  return `ext:${language}#${qualifiedName}` as ElementId;
}

/** `containerKey` is a slug, so the first '/' always ends it */
export function moduleElementId(containerKey: string, moduleName: string): ElementId {
  return `module:${containerKey}/${moduleName}` as ElementId;
}

export function rootModuleId(containerKey: string): ElementId {
  return `builtin:root/${containerKey}` as ElementId;
}

export function containerElementId(containerKey: string): ElementId {
  return `container:${containerKey}` as ElementId;
}

export function libraryElementId(language: Language, packageName: string): ElementId {
  return `library:${language}:${packageName}` as ElementId;
}

export function externalSystemId(name: string): ElementId {
  return `extsys:${slug(name)}` as ElementId;
}

export function personElementId(name: string): ElementId {
  return `person:${slug(name)}` as ElementId;
}

export function endpointElementId(route: string): ElementId {
  return `endpoint:${route}` as ElementId;
}

export function eventElementId(hook: string): ElementId {
  return `event:${hook}` as ElementId;
}

export function relationshipIdAt(index: number): RelationshipId {
  return `r${index}` as RelationshipId;
}
