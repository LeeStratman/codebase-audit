import { builtinModules } from 'node:module';
import { externalSystemId, libraryElementId } from './ids.ts';
import type { ElementId, ElementInput, ExternalGroup, Language } from './types.ts';

/** Where an outside element is drawn: a library package inside a container, or an external system */
export interface ExternalHome {
  id: ElementId;
  kind: 'library' | 'external-system';
  name: string;
  language: Language;
  technology: string;
}

const NPM_PACKAGE = /^(@[^/]+\/)?[^./][^/]*$/;
const PHP_GLOBAL_LIBRARY = '(global)';
const NON_SOURCE_LIBRARY = '(files)';
const NODE_LIBRARY = '(node)';
/** `fs`, `node:path`, `fs/promises`: modules that come with Node.js rather than from npm */
const NODE_BUILT_INS: ReadonlySet<string> = new Set(builtinModules);

export function homeOf(external: ElementInput, groups: readonly ExternalGroup[]): ExternalHome {
  const language = external.language!;
  const target = matchingGroup(external.qualifiedName, language, groups)?.as;
  if (target && 'library' in target) return library(language, target.library, language === 'php' ? 'Composer' : 'npm');
  if (target) return { id: externalSystemId(target.system), kind: 'external-system', name: target.system, language, technology: '' };
  return language === 'php' ? defaultPhpHome(external.qualifiedName) : defaultTsHome(external.qualifiedName);
}

function matchingGroup(name: string, language: Language, groups: readonly ExternalGroup[]): ExternalGroup | undefined {
  const candidates = groups.filter((group) => group.language === language && prefixMatches(group.prefix, name, language));
  return candidates.sort((a, b) => b.prefix.length - a.prefix.length)[0];
}

/** PHP names are case-insensitive */
function prefixMatches(prefix: string, name: string, language: Language): boolean {
  if (language === 'ts') return name === prefix || name.startsWith(prefix);
  if (prefix === '') return !name.includes('\\');
  return name.toLowerCase().startsWith(prefix.toLowerCase());
}

function defaultPhpHome(qualifiedName: string): ExternalHome {
  const separator = qualifiedName.indexOf('\\');
  if (separator === -1) return { ...library('php', PHP_GLOBAL_LIBRARY, 'PHP'), name: 'Global PHP code' };
  return library('php', qualifiedName.slice(0, separator), 'PHP namespace');
}

function defaultTsHome(qualifiedName: string): ExternalHome {
  if (qualifiedName.startsWith('node:') || NODE_BUILT_INS.has(qualifiedName)) return { ...library('ts', NODE_LIBRARY, 'Node.js'), name: 'Node.js built-ins' };
  if (NPM_PACKAGE.test(qualifiedName)) return library('ts', qualifiedName, 'npm');
  return { ...library('ts', NON_SOURCE_LIBRARY, 'Files'), name: 'Non-source files' };
}

function library(language: Language, packageName: string, technology: string): ExternalHome {
  return { id: libraryElementId(language, packageName), kind: 'library', name: packageName, language, technology };
}
