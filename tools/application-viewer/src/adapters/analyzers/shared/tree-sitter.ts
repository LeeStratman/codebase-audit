import { fileURLToPath } from 'node:url';
import { Language, Parser } from 'web-tree-sitter';
import type { Tree } from 'web-tree-sitter';
import type { SourceFile } from '../types.ts';

const GRAMMARS_DIR = new URL('../../../../grammars/', import.meta.url);

let runtimeReady: Promise<void> | undefined;

/** Loads a vendored grammar from grammars/ (see scripts/sync-grammars.sh) */
export async function loadGrammar(wasmFileName: string): Promise<Language> {
  runtimeReady ??= Parser.init();
  await runtimeReady;
  return Language.load(fileURLToPath(new URL(wasmFileName, GRAMMARS_DIR)));
}

export function parserFor(grammar: Language): Parser {
  const parser = new Parser();
  parser.setLanguage(grammar);
  return parser;
}

/**
 * Parses a file, hands the tree to `use`, and frees it. Trees live in WebAssembly memory, which is capped at
 * 2 GB, so a large repo only fits if no more than one tree is alive at a time.
 */
export function withTree<T>(parser: Parser, file: SourceFile, use: (tree: Tree) => T): T {
  const tree = parser.parse(file.content);
  if (!tree) throw new Error(`tree-sitter returned no tree for ${file.path}`);
  try {
    return use(tree);
  } finally {
    tree.delete();
  }
}
