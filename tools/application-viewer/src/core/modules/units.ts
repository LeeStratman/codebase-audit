import { compareStrings, isCodeFile } from '../model/index.ts';
import type { CodeModel } from '../model/index.ts';
import type { ModuleUnit } from './types.ts';

const TYPE_KINDS = new Set(['class', 'interface', 'trait']);

/**
 * The repository's code units: a class, interface or trait, or a file that declares none of them. The same unit the
 * MMI's structure facts count, so the two sections of a report are measuring the same code.
 */
export function codeUnits(model: CodeModel): ModuleUnit[] {
  const units: ModuleUnit[] = [];
  for (const file of model.elements.filter(isCodeFile)) {
    const types = model.children(file.id).filter((child) => TYPE_KINDS.has(child.kind));
    for (const element of types.length > 0 ? types : [file]) {
      units.push({
        id: element.id, path: file.location!.path, lines: element.metrics.lines,
        ...(file.namespace !== undefined && { namespace: file.namespace }),
      });
    }
  }
  return units.sort((a, b) => compareStrings(a.id, b.id));
}
