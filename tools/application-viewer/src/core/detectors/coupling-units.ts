import { createHierarchy, isCodeFile } from '../model/index.ts';
import type { CodeModel, ElementId, ElementKind } from '../model/index.ts';

/** The one class (or interface, trait) a file declares; or the file, when it declares none or several */
export type CouplingUnitId = ElementId;

const TYPE_KINDS: ReadonlySet<ElementKind> = new Set(['class', 'interface', 'trait']);
const FILE_KIND: ReadonlySet<ElementKind> = new Set(['file']);

export interface CouplingUnits {
  /** The unit code belongs to (see couplingUnits). undefined for anything outside the repo's code files. */
  unitOf(id: ElementId): CouplingUnitId | undefined;
  /** The unit a change to this file (path as the model has it) changes; none for a file that wasn't analyzed */
  unitsOfFile(path: string): readonly CouplingUnitId[];
  /** The file a unit is declared in */
  fileOf(unit: CouplingUnitId): string | undefined;
  /** Whether this file declares several classes, and so is measured as one unit */
  declaresSeveral(path: string): boolean;
}

/**
 * One rule for both measures, so a pair's code links and its change history describe the same two things. History
 * only says which files a commit changed, so a unit is never smaller than a file: a file declaring one class is that
 * class (its `use` imports and the `add_action` at the bottom included), and a file declaring none or several is the
 * file. Telling the classes of one file apart would need each commit's changed lines.
 */
export function couplingUnits(model: CodeModel): CouplingUnits {
  const hierarchy = createHierarchy(model.elements);
  const typesOfFile = new Map<ElementId, ElementId[]>();
  const fileByPath = new Map<string, ElementId>();
  const pathOfFile = new Map<ElementId, string>();
  for (const element of model.elements) {
    if (isCodeFile(element) && element.location) {
      fileByPath.set(element.location.path, element.id);
      pathOfFile.set(element.id, element.location.path);
      typesOfFile.set(element.id, []);
    }
  }
  for (const element of model.elements) {
    if (!TYPE_KINDS.has(element.kind)) continue;
    const file = hierarchy.enclosingOfKind(element.id, FILE_KIND);
    if (file !== undefined && hierarchy.enclosingOfKind(element.parentId ?? file, TYPE_KINDS) === undefined) typesOfFile.get(file)?.push(element.id);
  }
  const unitOfFile = (file: ElementId): CouplingUnitId => {
    const types = typesOfFile.get(file)!;
    return types.length === 1 ? types[0]! : file;
  };
  const fileOfUnit = new Map<CouplingUnitId, string>();
  for (const file of typesOfFile.keys()) fileOfUnit.set(unitOfFile(file), pathOfFile.get(file)!);

  return {
    unitOf(id) {
      const file = hierarchy.enclosingOfKind(id, FILE_KIND);
      return file !== undefined && typesOfFile.has(file) ? unitOfFile(file) : undefined;
    },
    unitsOfFile(filePath) {
      const file = fileByPath.get(filePath);
      return file === undefined ? [] : [unitOfFile(file)];
    },
    fileOf: (unit) => fileOfUnit.get(unit),
    declaresSeveral(filePath) {
      const file = fileByPath.get(filePath);
      return file !== undefined && typesOfFile.get(file)!.length > 1;
    },
  };
}
