import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { TsModuleAliases } from '../adapters/analyzers/ts/module-resolution.ts';
import type { ParseDiagnostic } from '../core/model/index.ts';

const CONFIG_FILES = ['tsconfig.json', 'jsconfig.json'];

export interface AliasLookup { aliases: TsModuleAliases | undefined; diagnostics: ParseDiagnostic[]; }

/**
 * `compilerOptions.baseUrl` and `paths` from tsconfig.json (or jsconfig.json) at the analysis root, so imports like
 * `@/components/Button` resolve into the repo. `extends` chains are not followed. A config that can't be read is
 * reported as a warning, not an error: analysis still runs without aliases.
 */
export async function readTsAliases(analysisRoot: string): Promise<AliasLookup> {
  for (const fileName of CONFIG_FILES) {
    let text: string;
    try {
      text = await readFile(path.join(analysisRoot, fileName), 'utf8');
    } catch {
      continue;
    }
    try {
      return { aliases: aliasesFrom(JSON.parse(withoutJsonComments(text))), diagnostics: [] };
    } catch (error) {
      return { aliases: undefined, diagnostics: [{ path: fileName, message: `Could not read path aliases (${(error as Error).message}); imports through aliases will not resolve` }] };
    }
  }
  return { aliases: undefined, diagnostics: [] };
}

function aliasesFrom(config: unknown): TsModuleAliases | undefined {
  const options = (config as { compilerOptions?: { baseUrl?: unknown; paths?: unknown } } | null)?.compilerOptions;
  const baseUrl = typeof options?.baseUrl === 'string' ? path.posix.normalize(options.baseUrl) : undefined;
  const paths = isRecord(options?.paths)
    ? Object.entries(options.paths).flatMap(([pattern, targets]) =>
      Array.isArray(targets) && targets.every((target) => typeof target === 'string') ? [{ pattern, targets }] : [])
    : [];
  if (baseUrl === undefined && paths.length === 0) return undefined;
  return baseUrl === undefined ? { paths } : { baseUrl, paths };
}

/** tsconfig allows // and block comments and trailing commas; strip them without touching string contents */
export function withoutJsonComments(text: string): string {
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === '"') {
      const end = closingQuote(text, i);
      result += text.slice(i, end + 1);
      i = end;
    } else if (char === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      i = commentEnd(text, i);
    } else if (!(char === ',' && isTrailingComma(text, i))) {
      result += char;
    }
  }
  return result;
}

/** Index of the last character of the comment starting at `start` */
function commentEnd(text: string, start: number): number {
  const end = text[start + 1] === '/' ? text.indexOf('\n', start) : text.indexOf('*/', start + 2) + 1;
  return end <= 0 ? text.length : text[start + 1] === '/' ? end - 1 : end;
}

/** A comma followed (past whitespace and comments) by a closing bracket */
function isTrailingComma(text: string, comma: number): boolean {
  for (let i = comma + 1; i < text.length; i++) {
    const char = text[i]!;
    if (char === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) i = commentEnd(text, i);
    else if (!/\s/.test(char)) return char === '}' || char === ']';
  }
  return false;
}

function closingQuote(text: string, openingIndex: number): number {
  for (let i = openingIndex + 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '"') return i;
  }
  return text.length - 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
