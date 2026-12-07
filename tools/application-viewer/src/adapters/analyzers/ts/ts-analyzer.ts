import { basename } from 'node:path/posix';
import type { Language as Grammar, Parser } from 'web-tree-sitter';
import type { CallPattern } from '../../../core/conventions/index.ts';
import type { ModelBuilder, ParseDiagnostic } from '../../../core/model/index.ts';
import { createCallSiteBindings } from '../shared/bindings.ts';
import type { CallSiteBindings } from '../shared/bindings.ts';
import { loadGrammar, parserFor, withTree } from '../shared/tree-sitter.ts';
import { syntaxDiagnostic } from '../shared/syntax.ts';
import type { AnalysisResult, LanguageAnalyzer, SourceFile } from '../types.ts';
import { declareTsFile } from './declarations.ts';
import { createProjectIndex } from './declared-file.ts';
import type { DeclaredFile, ProjectIndex } from './declared-file.ts';
import { resolveImports } from './imports.ts';
import { declaredEntryPaths } from './module-resolution.ts';
import type { TsModuleAliases } from './module-resolution.ts';
import { resolveReferences } from './references.ts';
import { createTypeFacts } from './type-facts.ts';

const EXTENSIONS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'] as const;

/** The plain TypeScript grammar reads `<T>value` as a type assertion; everything else may contain JSX */
const TYPESCRIPT_ONLY_EXTENSIONS = new Set(['.ts', '.mts', '.cts']);

interface TsGrammars { typescript: Grammar; tsx: Grammar; }
interface TsParsers { typescript: Parser; tsx: Parser; }

export interface TsAnalyzerOptions {
  /** tsconfig/jsconfig `baseUrl` and `paths`, so `@/components/x` resolves into the repo */
  aliases?: TsModuleAliases;
}

export async function createTsAnalyzer(options: TsAnalyzerOptions = {}): Promise<LanguageAnalyzer> {
  const [typescript, tsx] = await Promise.all([
    loadGrammar('tree-sitter-typescript.wasm'),
    loadGrammar('tree-sitter-tsx.wasm'),
  ]);
  return {
    language: 'ts',
    extensions: EXTENSIONS,
    analyze: async (files, builder, patterns) => analyzeTsFiles(files, builder, { typescript, tsx }, options.aliases, patterns),
  };
}

/**
 * Parsers and trees live in WebAssembly memory, so they are freed explicitly. Each pass parses a file afresh
 * and frees the tree straight after, so only one tree is in memory at a time.
 */
function analyzeTsFiles(
  files: readonly SourceFile[], builder: ModelBuilder, grammars: TsGrammars, aliases: TsModuleAliases | undefined, patterns: readonly CallPattern[],
): AnalysisResult {
  const parsers = { typescript: parserFor(grammars.typescript), tsx: parserFor(grammars.tsx) };
  try {
    const diagnostics: ParseDiagnostic[] = [];
    const declaredFiles = files.map((file) => withTree(parserForPath(file.path, parsers), file, (tree) => {
      const diagnostic = syntaxDiagnostic(tree, file.path);
      if (diagnostic) diagnostics.push(diagnostic);
      return declareTsFile(file, tree, builder);
    }));
    const calls = { patterns: patterns.filter((pattern) => pattern.language === 'ts'), bindings: createCallSiteBindings() };
    resolveAll(declaredFiles, builder, parsers, aliases, calls);
    return { diagnostics, calls: calls.bindings.finish(builder) };
  } finally {
    parsers.typescript.delete();
    parsers.tsx.delete();
  }
}

function parserForPath(path: string, parsers: TsParsers): Parser {
  return TYPESCRIPT_ONLY_EXTENSIONS.has(path.slice(path.lastIndexOf('.'))) ? parsers.typescript : parsers.tsx;
}

function resolveAll(
  declaredFiles: readonly DeclaredFile[], builder: ModelBuilder, parsers: TsParsers, aliases: TsModuleAliases | undefined,
  calls: { patterns: readonly CallPattern[]; bindings: CallSiteBindings },
): void {
  const index = createProjectIndex(declaredFiles, aliases);
  markExports(declaredFiles, index, builder, declaredEntryPaths(aliases?.packages ?? [], new Set(index.filesByPath.keys())));
  const typeFacts = createTypeFacts(index);
  const bindingsOf = new Map(declaredFiles.map((declared) => [declared, withTree(parserForPath(declared.file.path, parsers), declared.file, (tree) => {
    const bindings = resolveImports(declared, tree, index, builder);
    typeFacts.collect(declared, tree, bindings);
    return bindings;
  })]));
  const types = typeFacts.facts();
  for (const declared of declaredFiles) {
    withTree(parserForPath(declared.file.path, parsers), declared.file, (tree) => {
      resolveReferences(declared, tree, bindingsOf.get(declared)!, index, types, builder, calls);
    });
  }
}

const BARREL = /^index\.(?:[cm]?[jt]sx?)$/;

/**
 * Records which declarations the repository offers to other files: its own `export`s, and every name it re-exports,
 * `export * from './x'` included, resolved back to the declaration it came from. This is what makes a module's
 * public surface visible in the model; a name a package exports resolves to nothing here and is ignored.
 *
 * A barrel is marked further. Inside a module every name used across files has to be exported, so exporting says
 * nothing on its own; a barrel republishing a name is what puts it in front of outside code. Any `index` file
 * counts, not only a module's own root one, since the analyzer knows files and not module boundaries — a folder
 * that keeps a barrel means to publish what it lists either way. So does a file a package's manifest declares as a
 * way in, whatever it is called: `src/types.ts` behind an `exports` subpath is a barrel by role.
 */
function markExports(
  declaredFiles: readonly DeclaredFile[], index: ProjectIndex, builder: ModelBuilder, entryPaths: readonly string[],
): void {
  const entries = new Set(entryPaths);
  for (const declared of declaredFiles) {
    const published = index.exportsOf(declared);
    for (const [name, id] of published) builder.markExported(id, name);
    if (!BARREL.test(basename(declared.file.path)) && !entries.has(declared.file.path)) continue;
    for (const id of published.values()) builder.markPublished(id);
    // `export * from './schema'` offers whatever that file holds, including declarations this model keeps no
    // element for — a `const` bound to a call, as an ORM's table definitions are. The file stands for them, so the
    // star publishes the file itself. A barrel reached through another barrel is marked when its own turn comes.
    for (const specifier of declared.starReExports) {
      const target = index.resolveModule(declared.file.path, specifier);
      const source = target.kind === 'file' ? index.filesByPath.get(target.path) : undefined;
      if (source) builder.markPublished(source.fileId);
    }
  }
}
