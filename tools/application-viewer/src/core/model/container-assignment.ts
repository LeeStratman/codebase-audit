import { matchesGlob } from 'node:path/posix';
import { compareStrings, fileElementId, slug } from './ids.ts';
import { ModelIntegrityError } from './types.ts';
import type { ArchitectureFacts, ContainerFact, ElementId, ElementInput, Language, SystemConfig } from './types.ts';

/** Which containers exist and which one each file runs in */
export interface ContainerPlan {
  readonly containers: readonly ContainerFact[];
  containerOf(file: ElementInput): string;
  /** derived container key → the configured container that replaces it */
  redirect(key: string): string;
}

export interface PlanInput {
  facts: ArchitectureFacts | undefined;
  system: SystemConfig | undefined;
  /** files a file imports (by file ID) */
  importsOf(fileId: ElementId): readonly ElementId[];
}

const FALLBACK: Readonly<Record<Language, Pick<ContainerFact, 'name' | 'technology'>>> = {
  php: { name: 'PHP code', technology: 'PHP' },
  ts: { name: 'JS/TS code', technology: 'JavaScript/TypeScript' },
};

const BROWSER_TYPES: ReadonlySet<ContainerFact['type']> = new Set(['browser-editor', 'browser-frontend', 'browser-admin']);

/**
 * Configured include globs claim files first. Otherwise PHP runs in the server container with the deepest root
 * above it; JS/TS runs in the browser container whose entry files import it — or in shared code when several do,
 * and "not bundled" when none do. Without pack containers for a language, it gets one fallback container.
 */
export function planContainers(files: readonly ElementInput[], input: PlanInput): ContainerPlan {
  const { containers, redirect } = mergeConfigured(dedupe(input.facts?.containers ?? []), input.system);
  const byKey = new Map(containers.map((container) => [container.key, container]));
  const reach = reachability(containers.filter((container) => BROWSER_TYPES.has(container.type)), input.importsOf);
  const servers = containers.filter((container) => container.root !== undefined).sort((a, b) => b.root!.length - a.root!.length);
  const hasBrowserContainers = containers.some((container) => BROWSER_TYPES.has(container.type));

  /** A built-in container exists only once a file lands in it, and not at all when the config replaced it */
  const ensure = (fact: ContainerFact): string => {
    const key = redirect(fact.key);
    if (key === fact.key && !byKey.has(key)) byKey.set(key, fact);
    return key;
  };
  const assignment = new Map<ElementId, string>();
  for (const file of [...files].sort((a, b) => compareStrings(a.id, b.id))) {
    const path = file.location!.path;
    const language = languageOf(file);
    const configured = input.system?.containers?.find((container) => container.include?.some((pattern) => matchesGlob(path, pattern)));
    let key: string;
    if (configured) key = slug(configured.name);
    else if (language === 'php') key = servers.find((server) => isUnder(path, server.root!))?.key ?? ensure(fallbackContainer('php'));
    else if (!hasBrowserContainers) key = ensure(fallbackContainer('ts'));
    else key = bundleOf(reach.get(file.id), ensure);
    assignment.set(file.id, redirect(key));
  }

  return {
    containers: [...byKey.values()],
    containerOf: (file) => assignment.get(file.id) ?? ensure(fallbackContainer(languageOf(file))),
    redirect,
  };
}

export function sharedCodeContainer(language: Language): ContainerFact {
  return { key: `shared-${language}`, name: 'Shared code', type: 'shared-code', technology: FALLBACK[language].technology, entryFiles: [], evidence: [] };
}

function bundleOf(keys: ReadonlySet<string> | undefined, ensure: (fact: ContainerFact) => string): string {
  if (keys?.size === 1) return [...keys][0]!;
  if (keys && keys.size > 1) return ensure(sharedCodeContainer('ts'));
  return ensure(notBundledContainer());
}

function notBundledContainer(): ContainerFact {
  return { key: 'not-bundled-ts', name: 'Not bundled', type: 'not-bundled', technology: FALLBACK.ts.technology, entryFiles: [], evidence: [] };
}

/** Containers that exist without any pack; the config can rename or replace them like derived ones */
function builtInContainers(): ContainerFact[] {
  return [fallbackContainer('php'), fallbackContainer('ts'), sharedCodeContainer('php'), sharedCodeContainer('ts'), notBundledContainer()];
}

/** For each file, the browser containers whose entry files reach it over imports */
function reachability(browsers: readonly ContainerFact[], importsOf: PlanInput['importsOf']): Map<ElementId, Set<string>> {
  const reach = new Map<ElementId, Set<string>>();
  for (const browser of browsers) {
    const pending = browser.entryFiles.map((path) => fileElementId('ts', path));
    const seen = new Set<ElementId>();
    while (pending.length > 0) {
      const fileId = pending.pop()!;
      if (seen.has(fileId)) continue;
      seen.add(fileId);
      let keys = reach.get(fileId);
      if (!keys) reach.set(fileId, keys = new Set());
      keys.add(browser.key);
      pending.push(...importsOf(fileId));
    }
  }
  return reach;
}

/**
 * Configured containers replace the derived and built-in ones they name (by name or key) — one with a derived
 * container's own name renames or describes it — and keep their evidence
 */
function mergeConfigured(derived: readonly ContainerFact[], system: SystemConfig | undefined): { containers: ContainerFact[]; redirect: (key: string) => string } {
  const redirects = new Map<string, string>();
  const configured = (system?.containers ?? []).map((config): ContainerFact => {
    const key = slug(config.name);
    const names = new Set([config.name, ...(config.replaces ?? [])]);
    const replaced = [...derived, ...builtInContainers()].filter((container) => names.has(container.name) || names.has(container.key));
    for (const container of replaced) redirects.set(container.key, key);
    const first = replaced.find((container) => derived.includes(container)) ?? replaced[0];
    return {
      key, name: config.name,
      type: config.type ?? first?.type ?? 'server',
      technology: config.technology ?? first?.technology ?? '',
      entryFiles: replaced.flatMap((container) => container.entryFiles),
      evidence: replaced.flatMap((container) => container.evidence),
      ...(first?.root !== undefined && { root: first.root }),
      ...(config.description !== undefined && { description: config.description }),
      provenance: replaced.some((container) => derived.includes(container)) ? 'derived+configured' : 'configured',
    };
  });
  const kept = derived.filter((container) => !redirects.has(container.key));
  return { containers: [...kept, ...configured], redirect: (key) => redirects.get(key) ?? key };
}

/** The first fact for a key wins; packs run in a fixed order */
function dedupe(containers: readonly ContainerFact[]): ContainerFact[] {
  const byKey = new Map<string, ContainerFact>();
  for (const container of containers) if (!byKey.has(container.key)) byKey.set(container.key, container);
  return [...byKey.values()];
}

function isUnder(path: string, root: string): boolean {
  return root === '' || root === '.' || path.startsWith(`${root}/`);
}

function fallbackContainer(language: Language): ContainerFact {
  return { key: language, ...FALLBACK[language], type: 'language-fallback', entryFiles: [], evidence: [] };
}

function languageOf(file: ElementInput): Language {
  if (!file.language) throw new ModelIntegrityError(`File "${file.id}" has no language`);
  return file.language;
}
