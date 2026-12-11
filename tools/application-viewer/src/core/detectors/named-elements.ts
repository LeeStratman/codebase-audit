import type { CodeModel, Element, ElementId, ElementKind } from '../model/index.ts';
import type { DetectionSettings } from './types.ts';

const NAMED_KINDS: readonly ElementKind[] = ['class', 'interface', 'trait', 'function', 'method'];
const PHP_NAMESPACE_SEPARATOR = '\\';
/** marks an entry point that names a method rather than a file glob */
export const MEMBER_SEPARATOR = '::';

/**
 * Code whose qualified name is `name`, or ends with it at a namespace boundary, so `Plugin::uninstall` finds
 * `Acme\Shop\Plugin::uninstall`. PHP names ignore case. TS members are written `Class.method` in the model, so
 * a configured `Class::method` matches them too.
 */
export function elementsNamed(model: CodeModel, name: string): Element[] {
  return model.elements.filter((element) => NAMED_KINDS.includes(element.kind) && isNamed(element, name));
}

export interface UnmatchedName {
  setting: 'entryPoints' | 'compositionRoots';
  name: string;
  /** the sentence shown with the config's diagnostics */
  message: string;
}

/**
 * Composition roots and method entry points that name no code, most likely typos or renamed classes that would
 * otherwise go unnoticed. An entry point that matches nothing protects nothing, so its method shows up as dead code.
 */
export function unmatchedNames(model: CodeModel, settings: Pick<DetectionSettings, 'entryPoints' | 'compositionRoots'>): UnmatchedName[] {
  const named = [
    ...settings.compositionRoots.map((name) => ({ name, setting: 'compositionRoots' as const })),
    ...settings.entryPoints.filter(isMemberName).map((name) => ({ name, setting: 'entryPoints' as const })),
  ];
  return named
    .filter(({ name }) => elementsNamed(model, name).length === 0)
    .map(({ name, setting }) => ({ setting, name, message: `"${setting}" names ${name}, but no class, function or method has that name` }));
}

/**
 * The composition roots and everything inside them, plus each file that declares nothing else: a PHP file's `use`
 * imports belong to the file, not the class, and in a root's own file they are the root's wiring. A file that also
 * declares other code keeps its imports, so nothing else's dependencies are hidden. Events and endpoints placed in
 * the file are not declarations and don't count.
 */
export function compositionRootIds(model: CodeModel, compositionRoots: readonly string[]): ReadonlySet<ElementId> {
  const roots = compositionRoots.flatMap((name) => elementsNamed(model, name));
  const found = new Set<ElementId>();
  const pending = roots.map((element) => element.id);
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (found.has(id)) continue;
    found.add(id);
    pending.push(...model.children(id).map((child) => child.id));
  }
  for (const fileId of new Set(roots.flatMap((root) => (root.parentId ? [root.parentId] : [])))) {
    const declared = model.children(fileId).filter((child) => NAMED_KINDS.includes(child.kind));
    if (model.get(fileId)?.kind === 'file' && declared.every((child) => found.has(child.id))) found.add(fileId);
  }
  return found;
}

export function isMemberName(entryPoint: string): boolean {
  return entryPoint.includes(MEMBER_SEPARATOR);
}

function isNamed(element: Element, name: string): boolean {
  if (element.language === 'php') {
    const qualified = element.qualifiedName.toLowerCase();
    const wanted = name.toLowerCase();
    return qualified === wanted || qualified.endsWith(PHP_NAMESPACE_SEPARATOR + wanted);
  }
  return element.qualifiedName === name.replace(MEMBER_SEPARATOR, '.');
}
