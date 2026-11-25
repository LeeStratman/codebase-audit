import type { CallPattern, CallSiteFact } from '../../../core/conventions/index.ts';
import { createModelBuilder } from '../../../core/model/index.ts';
import type { CodeModel, Element, ElementId, Language, ParseDiagnostic, RelationshipKind } from '../../../core/model/index.ts';
import type { LanguageAnalyzer, SourceFile } from '../types.ts';

const FOLDER_MODULES = { depth: 1, groups: [] };

export interface AnalyzedFiles { model: CodeModel; diagnostics: ParseDiagnostic[]; calls: CallSiteFact[]; }

export function sourceFiles(language: Language, contents: Readonly<Record<string, string>>): SourceFile[] {
  return Object.entries(contents).map(([path, content]) => ({ path, language, content }));
}

export async function analyzeWith(analyzer: LanguageAnalyzer, files: readonly SourceFile[], patterns: readonly CallPattern[] = []): Promise<AnalyzedFiles> {
  const builder = createModelBuilder();
  const { diagnostics, calls } = await analyzer.analyze(files, builder, patterns);
  return { model: builder.freeze(FOLDER_MODULES), diagnostics, calls };
}

/** `kind from -> to` lines for compact, readable assertions */
export function relationshipsOfKind(model: CodeModel, kind: RelationshipKind): string[] {
  return model.relationships.filter((rel) => rel.kind === kind).map((rel) => `${rel.from} -> ${rel.to}`);
}

export function elementIdsOfKind(model: CodeModel, kind: Element['kind']): ElementId[] {
  return model.elements.filter((element) => element.kind === kind).map((element) => element.id);
}
