import type { ArchitectureFacts, ElementId, Language, SourceLocation } from '../model/index.ts';

/** A call a convention pack wants to hear about, and which of its arguments to fold */
export interface CallPattern {
  language: Language;
  /**
   * `{ name: 'register_rest_route' }` — a global function (PHP: case-insensitive, any namespace fallback;
   * TS: an unbound global such as `fetch`, or a member path such as `wp.apiFetch`).
   * `{ name: 'get_results', receiver: '$wpdb' }` — a method called on that variable.
   * `{ name: 'default', module: '@wordpress/api-fetch' }` — a TS binding imported from that package.
   */
  callee: { name: string; receiver?: string; module?: string };
  /** argument paths to fold: '0', '1', '2.methods' (array or object-literal key), '0.path' */
  args: string[];
}

/**
 * What an argument is, as far as can be known without running the code. Analyzers only describe structure;
 * packs decide what it means (e.g. that `plugins_url('build/x.js', __FILE__)` names a script file).
 */
export type FoldedValue =
  | { kind: 'string'; value: string }
  /** a concatenation or template string with at least one part that is not a known string */
  | { kind: 'concat'; parts: FoldedValue[] }
  /** a nested call, with its positional arguments folded */
  | { kind: 'call'; callee: string; args: FoldedValue[] }
  /** a function, method or callback that resolves to code in the repository */
  | { kind: 'element'; id: ElementId }
  /** anything else, as written (truncated) */
  | { kind: 'expression'; text: string };

export interface CallSiteFact {
  pattern: CallPattern;
  /** keyed by the pattern's argument paths; paths the call does not have are absent */
  args: Record<string, FoldedValue>;
  /** the innermost declared element around the call, or its file */
  callerId: ElementId;
  location: SourceLocation;
}

export type ManifestFact =
  | { kind: 'wp-plugin'; path: string; name: string; location: SourceLocation }
  | { kind: 'wp-theme'; path: string; name: string; location: SourceLocation }
  | { kind: 'block'; path: string; name: string; scripts: { field: string; ref: string }[]; render?: string; location: SourceLocation }
  | { kind: 'npm-package'; path: string; name: string; dependencies: string[]; entries: string[]; workspaces: string[]; location: SourceLocation }
  | {
    kind: 'composer-package'; path: string; name: string; requires: string[];
    /** The package's own autoload roots: a namespace prefix and the folders it maps to, relative to the manifest. */
    autoload: AutoloadRoot[];
    locked: { name: string; namespaces: string[] }[]; location: SourceLocation;
  };

/** One `autoload.psr-4` or `psr-0` entry: a declared aggregate identifier for the code under `paths`. */
export interface AutoloadRoot { standard: 'psr-4' | 'psr-0'; prefix: string; paths: string[] }

export interface PackInput {
  manifests: readonly ManifestFact[];
  calls: readonly CallSiteFact[];
  /** every analyzed source file, by repo-relative path */
  files: readonly { path: string; language: Language }[];
}

/** Knowledge of one framework's conventions; pure — no file or parser I/O */
export interface ConventionPack {
  readonly id: string;
  readonly callPatterns: readonly CallPattern[];
  appliesTo(manifests: readonly ManifestFact[]): boolean;
  interpret(input: PackInput): ArchitectureFacts;
}
