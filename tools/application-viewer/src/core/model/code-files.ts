import type { Element } from './types.ts';

/** A source file the analyzers parsed: what file counts (structure facts, dependency metrics) are made of */
export function isCodeFile(element: Element): boolean {
  return element.kind === 'file' && element.location !== undefined && element.language !== undefined;
}
