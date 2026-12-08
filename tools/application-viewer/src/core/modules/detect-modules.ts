import { basename, dirname, join, matchesGlob } from 'node:path/posix';
import { compareStrings } from '../model/index.ts';
import type { CodeModel } from '../model/index.ts';
import type { ManifestFact } from '../conventions/index.ts';
import type { StructureUnit } from '../structure/types.ts';
import { codeUnits } from './units.ts';
import type { CandidateModule, ModuleDetectorOptions, ModuleEvidence, ModuleUnit } from './types.ts';

const ROOT = '.';

/** Fewer units than this is a folder, not a module: too small to have an interface worth grading. */
export const DEFAULT_MIN_UNITS = 3;

/** A folder whose depth-1 children are candidate modules, and what declared it. */
interface Anchor { folder: string; evidence: ModuleEvidence }

/**
 * The repository's candidate modules.
 *
 * Where the repository declares its modules, those are the candidates and nothing is inferred. Otherwise the
 * boundary is read from what the code declares about itself: a composer autoload path or a package workspace is an
 * anchor, the analysis root anchors whatever sits outside them, and a module is a folder one level below an anchor
 * holding at least `minUnits` units — the depth a PSR-4 prefix names (`App\Billing\` under `App\ => src/`), and the
 * depth the viewer's own module grouping already defaults to. An anchor holding that much code directly is itself a
 * module. Anything smaller belongs to no module and is counted as unassigned rather than forced into one.
 *
 * Nothing here looks at how the code depends on itself, so a boundary is never drawn to flatter the grades that
 * measure it. Where this depth is the wrong one, `compareClusters` is what says so.
 */
export function detectModules(
  model: CodeModel,
  manifests: readonly ManifestFact[],
  declared: readonly StructureUnit[],
  options: ModuleDetectorOptions,
): readonly CandidateModule[] {
  const units = codeUnits(model);
  if (units.length === 0) return [];
  if (declared.length > 0) return declaredModules(units, declared);

  const byFolder = unitsByFolder(units);
  const anchors = anchorsOf(manifests, byFolder);
  const anchorFolders = new Set(anchors.map((anchor) => anchor.folder));
  const candidates: CandidateModule[] = [];
  for (const anchor of anchors) {
    const children = childFolders(anchor.folder, byFolder).filter((child) => !anchorFolders.has(child));
    const own: ModuleUnit[] = [...(byFolder.get(anchor.folder) ?? [])];
    let below = 0;
    for (const child of children) {
      const members = subtreeUnits(child, byFolder, anchorFolders);
      if (members.length >= options.minUnits) {
        candidates.push(candidate(child, members, evidenceFor(child, members, anchor)));
        below++;
      } else {
        own.push(...members);
      }
    }
    // Once modules sit below it, a package folder is a container: the files loose at its top are its manifest and
    // its eslint and build configs, which belong to no module and are reported as unassigned rather than collected
    // into one named after the package. A source folder is not — `components/` holding its own components beside a
    // `components/ui/` is a module, and dropping its top level would lose most of the code.
    const direct = byFolder.get(anchor.folder)?.length ?? 0;
    const container = below > 0 && anchor.evidence.from === 'manifest';
    if (!container && direct >= options.minUnits) {
      candidates.push(candidate(anchor.folder, own, evidenceFor(anchor.folder, own, anchor)));
    }
  }
  return dedupeNames(candidates.sort((a, b) => compareStrings(a.root, b.root)));
}

function declaredModules(units: readonly ModuleUnit[], declared: readonly StructureUnit[]): CandidateModule[] {
  return declared.map((unit) => {
    const members = units.filter((member) => unit.include.some((glob) => matchesGlob(member.path, glob)));
    return {
      id: `mod:${unit.name}`, name: unit.name, evidence: { from: 'declaration', name: unit.name },
      root: declaredRoot(unit.include), memberIds: members.map((member) => member.id),
      units: members.length, lines: sum(members.map((member) => member.lines)),
    };
  });
}

/**
 * The folder a declared module's include globs share: the segments before the first wildcard, cut back to where every
 * glob agrees. A type sitting directly in it is the module's face, as one directly in a detected module's folder is.
 */
function declaredRoot(include: readonly string[]): string {
  const folders = include.map((glob) => {
    const segments = glob.split('/');
    const wild = segments.findIndex((segment) => /[*?[{]/.test(segment));
    return wild === -1 ? segments.slice(0, -1) : segments.slice(0, wild);
  });
  const shared: string[] = [];
  for (let depth = 0; depth < (folders[0]?.length ?? 0); depth++) {
    const segment = folders[0]![depth]!;
    if (!folders.every((folder) => folder[depth] === segment)) break;
    shared.push(segment);
  }
  return shared.length > 0 ? shared.join('/') : ROOT;
}

function unitsByFolder(units: readonly ModuleUnit[]): Map<string, ModuleUnit[]> {
  const byFolder = new Map<string, ModuleUnit[]>();
  for (const unit of units) {
    const folder = dirname(unit.path);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), unit]);
  }
  return byFolder;
}

/**
 * Composer autoload paths and package workspaces, longest path first so the most specific wins, then the analysis
 * root for everything they do not cover.
 */
function anchorsOf(manifests: readonly ManifestFact[], byFolder: ReadonlyMap<string, readonly ModuleUnit[]>): Anchor[] {
  const folders = [...byFolder.keys()];
  const everyFolder = withAncestors(folders);
  const anchors = new Map<string, ModuleEvidence>();
  for (const manifest of manifests) {
    const base = dirname(manifest.path);
    // A package manifest is itself a declared boundary: in a monorepo each package.json or composer.json names one.
    if ((manifest.kind === 'npm-package' || manifest.kind === 'composer-package') && manifest.name && hasUnitsUnder(base, folders)) {
      anchors.set(base, { from: 'manifest', kind: 'package-manifest', prefix: manifest.name });
    }
    if (manifest.kind === 'composer-package') {
      for (const root of manifest.autoload) {
        for (const relative of root.paths) {
          const folder = join(base, relative);
          if (hasUnitsUnder(folder, folders)) {
            anchors.set(folder, { from: 'manifest', kind: root.standard === 'psr-4' ? 'composer-psr4' : 'composer-psr0', prefix: root.prefix });
          }
        }
      }
    } else if (manifest.kind === 'npm-package') {
      for (const glob of manifest.workspaces) {
        // A workspace glob names the package folder, which is usually above the folders that hold code.
        for (const folder of everyFolder.filter((candidate) => matchesGlob(candidate, join(base, glob)))) {
          if (hasUnitsUnder(folder, folders)) anchors.set(folder, { from: 'manifest', kind: 'package-workspace', prefix: glob });
        }
      }
    }
  }
  const sorted = [...anchors].sort(([a], [b]) => b.length - a.length || compareStrings(a, b));
  const found: Anchor[] = [...sorted.map(([folder, evidence]) => ({ folder, evidence })), { folder: ROOT, evidence: { from: 'folder', path: ROOT } }];
  const settled = new Map<string, Anchor>();
  // The declared anchors come first, so one of them wins over the root falling into the same folder.
  for (const anchor of found) {
    for (const spreadAnchor of spread({ ...anchor, folder: settle(anchor.folder, byFolder) }, byFolder)) {
      if (!settled.has(spreadAnchor.folder)) settled.set(spreadAnchor.folder, spreadAnchor);
    }
  }
  return [...settled.values()];
}

/**
 * The analysis root is the repository, not a module, and a manifest sitting in it names the repository too. So its
 * source folders (`src`, `scripts`, `db`) are the anchors and the modules sit one level below them, which is where a
 * single-package app keeps them. A repository whose code is all at the top level has nothing below, and stays put.
 *
 * What the root's manifest named was the repository, so a folder it spreads to carries folder evidence, not the
 * manifest's: `components/` is a source folder of the package, not a package of its own.
 */
function spread(anchor: Anchor, byFolder: ReadonlyMap<string, readonly ModuleUnit[]>): Anchor[] {
  if (anchor.folder !== ROOT) return [anchor];
  const children = childFolders(ROOT, byFolder).map((child) => settle(child, byFolder));
  return children.length > 0
    ? children.map((folder) => ({ folder, evidence: { from: 'folder', path: folder } as const }))
    : [anchor];
}

/**
 * A folder that holds nothing but one other folder is a container, not the level modules sit at: `src/` in a
 * repository whose code is all under `src/Billing` and `src/Http` names the code, not a module. Descend until the
 * folder holds code of its own or forks.
 */
function settle(folder: string, byFolder: ReadonlyMap<string, readonly ModuleUnit[]>): string {
  let current = folder;
  for (;;) {
    const children = childFolders(current, byFolder);
    if ((byFolder.get(current)?.length ?? 0) > 0 || children.length !== 1) return current;
    current = children[0]!;
  }
}

/** Every folder that holds units, and every folder above one. */
function withAncestors(folders: readonly string[]): string[] {
  const all = new Set<string>();
  for (const folder of folders) {
    const parts = folder.split('/');
    for (let depth = 1; depth <= parts.length; depth++) all.add(parts.slice(0, depth).join('/'));
  }
  return [...all].sort(compareStrings);
}

/** Folders one level below `folder` that hold units somewhere beneath them. */
function childFolders(folder: string, byFolder: ReadonlyMap<string, readonly ModuleUnit[]>): string[] {
  const prefix = folder === ROOT ? '' : `${folder}/`;
  const children = new Set<string>();
  for (const candidate of byFolder.keys()) {
    if (candidate === folder || !candidate.startsWith(prefix)) continue;
    const next = candidate.slice(prefix.length).split('/')[0];
    if (next) children.add(`${prefix}${next}`);
  }
  return [...children].sort(compareStrings);
}

function subtreeUnits(folder: string, byFolder: ReadonlyMap<string, readonly ModuleUnit[]>, excluded: ReadonlySet<string>): ModuleUnit[] {
  const units: ModuleUnit[] = [];
  for (const [candidate, members] of byFolder) {
    if (!isUnderOrEqual(candidate, folder) || isUnderExcluded(candidate, folder, excluded)) continue;
    units.push(...members);
  }
  return units.sort((a, b) => compareStrings(a.id, b.id));
}

/** A folder that another anchor claims is that anchor's business, not this one's. */
function isUnderExcluded(candidate: string, folder: string, excluded: ReadonlySet<string>): boolean {
  for (const anchor of excluded) {
    if (anchor !== folder && isUnderOrEqual(anchor, folder) && isUnderOrEqual(candidate, anchor)) return true;
  }
  return false;
}

function isUnderOrEqual(candidate: string, folder: string): boolean {
  return folder === ROOT || candidate === folder || candidate.startsWith(`${folder}/`);
}

function hasUnitsUnder(folder: string, folders: readonly string[]): boolean {
  return folders.some((candidate) => isUnderOrEqual(candidate, folder));
}

function candidate(root: string, members: readonly ModuleUnit[], evidence: ModuleEvidence): CandidateModule {
  return {
    id: `mod:${root}`, name: root === ROOT ? ROOT : basename(root), evidence, root,
    memberIds: members.map((member) => member.id), units: members.length, lines: sum(members.map((member) => member.lines)),
  };
}

/** A PHP module names itself: when its files agree on a namespace, that is the identifier, not the folder. */
function evidenceFor(folder: string, members: readonly ModuleUnit[], anchor: Anchor): ModuleEvidence {
  const namespaces = members.map((member) => member.namespace).filter((name): name is string => name !== undefined);
  if (namespaces.length === members.length && namespaces.length > 0) {
    const prefix = commonNamespace(namespaces);
    if (prefix) return { from: 'namespace', prefix };
  }
  return anchor.evidence.from === 'manifest' ? anchor.evidence : { from: 'folder', path: folder };
}

function commonNamespace(namespaces: readonly string[]): string | undefined {
  const parts = namespaces.map((name) => name.split('\\').filter(Boolean));
  const shared: string[] = [];
  for (let depth = 0; depth < (parts[0]?.length ?? 0); depth++) {
    const segment = parts[0]![depth]!;
    if (!parts.every((name) => name[depth] === segment)) break;
    shared.push(segment);
  }
  return shared.length > 0 ? `${shared.join('\\')}\\` : undefined;
}

/** Two folders may share a basename (`Http` in two packages); the name has to say which is which. */
function dedupeNames(candidates: readonly CandidateModule[]): CandidateModule[] {
  const counts = new Map<string, number>();
  for (const found of candidates) counts.set(found.name, (counts.get(found.name) ?? 0) + 1);
  return candidates.map((found) => (counts.get(found.name)! > 1 ? { ...found, name: found.root } : found));
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
