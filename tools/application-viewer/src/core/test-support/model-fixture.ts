import { createModelBuilder, fileElementId, symbolElementId } from '../model/index.ts';
import type {
  ArchitectureFacts, CodeModel, ElementId, ElementInput, ElementKind, Language,
  ModelBuilder, ModuleConfig, RelationshipInput, RelationshipKind,
} from '../model/index.ts';

export const FOLDER_MODULES: ModuleConfig = { depth: 1, groups: [] };

const DEFAULT_LINES = 10;

function languageOf(path: string): Language {
  return path.endsWith('.php') ? 'php' : 'ts';
}

export function fileInput(path: string, lines = DEFAULT_LINES): ElementInput {
  return {
    id: fileElementId(languageOf(path), path),
    kind: 'file',
    name: path.split('/').at(-1) ?? path,
    qualifiedName: path,
    language: languageOf(path),
    location: { path, startLine: 1, endLine: lines },
    metrics: { lines },
  };
}

export interface SymbolOptions {
  kind?: ElementKind;
  parentId?: ElementId;
  lines?: number;
  cyclomaticComplexity?: number;
}

/** A symbol declared in `path`; parented to the file unless `parentId` is given */
export function symbolInput(path: string, qualifiedName: string, options: SymbolOptions = {}): ElementInput {
  const lines = options.lines ?? DEFAULT_LINES;
  return {
    id: symbolElementId(languageOf(path), path, qualifiedName),
    kind: options.kind ?? 'function',
    name: qualifiedName.split(/::|\\|\./).at(-1) ?? qualifiedName,
    qualifiedName,
    language: languageOf(path),
    parentId: options.parentId ?? fileElementId(languageOf(path), path),
    location: { path, startLine: 1, endLine: lines },
    metrics: options.cyclomaticComplexity === undefined
      ? { lines }
      : { lines, cyclomaticComplexity: options.cyclomaticComplexity },
  };
}

export function relationshipInput(
  from: ElementId,
  to: ElementId,
  kind: RelationshipKind = 'calls',
  line = 1,
): RelationshipInput {
  return { kind, from, to, location: { path: from.split(':')[1]?.split('#')[0] ?? '', startLine: line, endLine: line } };
}

export function buildModel(populate: (builder: ModelBuilder) => void, modules = FOLDER_MODULES): CodeModel {
  const builder = createModelBuilder();
  populate(builder);
  return builder.freeze(modules);
}

/** Adds each file, then each symbol, in the order given */
export function addAll(builder: ModelBuilder, elements: readonly ElementInput[]): void {
  for (const element of elements) builder.addElement(element);
}

/** No convention pack found anything: the shape the model is frozen with when nothing is wired up */
export function architectureFacts(overrides: Partial<ArchitectureFacts> = {}): ArchitectureFacts {
  return {
    containers: [], endpoints: [], endpointCalls: [], scripts: [], dataHandoffs: [], tableAccess: [],
    actors: [], services: [], externalGroups: [], firedEvents: [], heardEvents: [], ...overrides,
  };
}
