import type { Parser } from 'web-tree-sitter';
import { compareStrings } from '../../../core/model/index.ts';
import type { CallPattern } from '../../../core/conventions/index.ts';
import type { ModelBuilder, ParseDiagnostic } from '../../../core/model/index.ts';
import { createCallSiteBindings } from '../shared/bindings.ts';
import { loadGrammar, parserFor, withTree } from '../shared/tree-sitter.ts';
import { syntaxDiagnostic } from '../shared/syntax.ts';
import type { AnalysisResult, LanguageAnalyzer, SourceFile } from '../types.ts';
import { PhpConstantTable } from './constants.ts';
import { declarePhpFile } from './declarations.ts';
import { resolvePhpReferences } from './references.ts';
import { parsableSource } from './parsable-source.ts';
import { linkSupertypes } from './supertypes.ts';
import { PhpSymbolTable } from './symbols.ts';

/** The full PHP grammar also parses HTML around `<?php ?>` tags, which WordPress templates rely on */
const PHP_GRAMMAR = 'tree-sitter-php.wasm';

export async function createPhpAnalyzer(): Promise<LanguageAnalyzer> {
  const grammar = await loadGrammar(PHP_GRAMMAR);
  return {
    language: 'php',
    extensions: ['.php'],
    analyze: async (files, builder, patterns) => {
      const parser = parserFor(grammar);
      try {
        return analyzePhpFiles(files.map((file) => ({ ...file, content: parsableSource(file.content) })), builder, parser, patterns);
      } finally {
        parser.delete();
      }
    },
  };
}

/**
 * Files are processed in path order: when two files declare the same name, the first by path wins.
 * Each pass parses a file afresh and frees the tree straight after, so only one tree is in memory at a time.
 * Values a function receives from its callers are filled in last, once every call site has been seen.
 */
function analyzePhpFiles(files: readonly SourceFile[], builder: ModelBuilder, parser: Parser, patterns: readonly CallPattern[]): AnalysisResult {
  const symbols = new PhpSymbolTable();
  const diagnostics: ParseDiagnostic[] = [];
  const calls = { patterns: patterns.filter((pattern) => pattern.language === 'php'), constants: new PhpConstantTable(), bindings: createCallSiteBindings() };
  const declaredFiles = [...files].sort((a, b) => compareStrings(a.path, b.path)).map((file) => withTree(parser, file, (tree) => {
    const diagnostic = syntaxDiagnostic(tree, file.path);
    if (diagnostic) diagnostics.push(diagnostic);
    calls.constants.collect(tree.rootNode, file.path);
    return declarePhpFile(file, tree, builder, symbols);
  }));
  linkSupertypes(symbols);
  for (const declared of declaredFiles) {
    symbols.resolvingFrom(declared.file.path);
    withTree(parser, declared.file, (tree) => resolvePhpReferences(declared, tree, symbols, builder, calls));
  }
  // Bindings resolved later (values passed between files) have no single calling file: first by path
  symbols.resolvingFrom(undefined);
  return { diagnostics, calls: calls.bindings.finish(builder) };
}
