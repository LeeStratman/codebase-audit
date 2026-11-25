import type { ElementId, SourceLocation } from '../../model/index.ts';
import type { CallPattern, CallSiteFact, FoldedValue, ManifestFact } from '../types.ts';

export const str = (value: string): FoldedValue => ({ kind: 'string', value });
export const concat = (...parts: FoldedValue[]): FoldedValue => ({ kind: 'concat', parts });
export const call = (callee: string, ...args: FoldedValue[]): FoldedValue => ({ kind: 'call', callee, args });
export const element = (id: string): FoldedValue => ({ kind: 'element', id: id as ElementId });
export const expression = (text: string): FoldedValue => ({ kind: 'expression', text });

export const at = (path: string, startLine = 1): SourceLocation => ({ path, startLine, endLine: startLine });

export function fact(pattern: CallPattern, args: Record<string, FoldedValue>, path = 'acme/acme.php', callerId = `php:${path}`, line = 1): CallSiteFact {
  return { pattern, args, callerId: callerId as ElementId, location: at(path, line) };
}

export function plugin(name: string, path: string): ManifestFact {
  return { kind: 'wp-plugin', path, name, location: at(path, 3) };
}

export function block(path: string, scripts: { field: string; ref: string }[]): ManifestFact {
  return { kind: 'block', path, name: `acme/${path.split('/').at(-2)}`, scripts, location: at(path) };
}
