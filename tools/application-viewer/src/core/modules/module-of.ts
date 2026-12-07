import { isCodeFile } from '../model/index.ts';
import type { CodeModel, ElementId } from '../model/index.ts';
import type { CandidateModule } from './types.ts';

/**
 * Which module an element belongs to. A class member resolves to its class, a file's own imports to the file; an
 * element in no candidate — code too small to be a module, or a package's — resolves to none.
 */
export function moduleResolver(model: CodeModel, candidates: readonly CandidateModule[]): (id: ElementId) => string | undefined {
  const byUnit = new Map<ElementId, string>();
  const byPath = new Map<string, string>();
  const pathOfUnit = filePathsByElement(model);
  for (const candidate of candidates) {
    for (const id of candidate.memberIds) {
      byUnit.set(id, candidate.id);
      const path = pathOfUnit.get(id);
      if (path !== undefined) byPath.set(path, candidate.id);
    }
  }
  const cache = new Map<ElementId, string | undefined>();
  return (id) => {
    if (cache.has(id)) return cache.get(id);
    let current: ElementId | undefined = id;
    let found: string | undefined;
    while (current !== undefined) {
      found = byUnit.get(current);
      if (found !== undefined) break;
      const path = pathOfUnit.get(current);
      if (path !== undefined) {
        found = byPath.get(path);
        break;
      }
      current = model.get(current)?.parentId;
    }
    cache.set(id, found);
    return found;
  };
}

/** Every file and the elements declared in it, to the file's path. */
export function filePathsByElement(model: CodeModel): Map<ElementId, string> {
  const paths = new Map<ElementId, string>();
  for (const file of model.elements.filter(isCodeFile)) {
    paths.set(file.id, file.location!.path);
    for (const child of model.children(file.id)) paths.set(child.id, file.location!.path);
  }
  return paths;
}

/**
 * True when the module declares no implementation: interfaces and type aliases only. A types package is all
 * interface by construction — there is nothing in it to hide — so the rules that measure how much of it is public,
 * and the clustering's objection that its contracts never reference each other, say nothing about it and are left
 * off. A file counts as a contract when it declares no runnable code, since a file of nothing but type aliases
 * leaves no element of its own behind in the model.
 */
export function isContractsOnly(model: CodeModel, candidate: CandidateModule): boolean {
  let contracts = 0;
  for (const id of candidate.memberIds) {
    const kind = model.get(id)?.kind;
    if (kind === 'interface') contracts++;
    else if (kind !== 'file' || declaresCode(model, id)) return false;
  }
  return contracts > 0;
}

/** Whether a file declares something that runs, rather than only types the compiler erases. */
function declaresCode(model: CodeModel, fileId: ElementId): boolean {
  return model.children(fileId).some(({ kind }) => kind === 'function' || kind === 'class' || kind === 'trait');
}
