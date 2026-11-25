import type { CallPattern, CallSiteFact } from '../../core/conventions/index.ts';
import type { Language, ModelBuilder, ParseDiagnostic } from '../../core/model/index.ts';

/** path relative to root, '/' separators */
export interface SourceFile { path: string; language: Language; content: string; }

export interface LanguageAnalyzer {
  readonly language: Language;
  readonly extensions: readonly string[];
  /** Pass 1 (declarations) then pass 2 (resolution) over all its files; calls matching `patterns` are reported */
  analyze(files: readonly SourceFile[], builder: ModelBuilder, patterns: readonly CallPattern[]): Promise<AnalysisResult>;
}

export interface AnalysisResult {
  diagnostics: ParseDiagnostic[];
  /** in file path order, then source order */
  calls: CallSiteFact[];
}
