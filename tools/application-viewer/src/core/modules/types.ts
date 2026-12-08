import type { ElementId, RelationshipKind, SourceLocation } from '../model/index.ts';

/**
 * Module detection and encapsulation facts, for repositories that have not written their shape down.
 *
 * A module here is Yourdon & Constantine's: a contiguous run of code behind an aggregate identifier. The
 * identifier is read from what the code already declares — a composer autoload prefix, a package workspace, a
 * folder — never from how well the code clusters, because a boundary drawn to minimise crossings would then be
 * graded on how few crossings it has. These are facts only; the audit turns them into grades.
 */

/** The aggregate identifier a candidate's boundary was read from. */
export type ModuleEvidence =
  | { from: 'declaration'; name: string }
  | { from: 'manifest'; kind: 'composer-psr4' | 'composer-psr0' | 'package-workspace' | 'package-manifest'; prefix: string }
  | { from: 'namespace'; prefix: string }
  | { from: 'folder'; path: string };

/** A class, interface or trait, or a file that declares none: the smallest thing that can belong to a module. */
export interface ModuleUnit {
  id: ElementId;
  path: string;
  lines: number;
  /** the file's declared namespace, when it has one */
  namespace?: string;
}

export interface CandidateModule {
  /** "mod:<root>", stable across runs */
  id: string;
  name: string;
  evidence: ModuleEvidence;
  /** the folder path the candidate covers; for a declared module, the folder its include globs share */
  root: string;
  memberIds: readonly ElementId[];
  units: number;
  lines: number;
}

export interface ModuleDetectorOptions {
  /** fewest code units a tree node must hold to stand as a candidate */
  minUnits: number;
}

/** Why an element is callable from outside its module. */
export type SurfaceReason =
  /** matches an `interface` glob the repository declared for this module */
  | 'declared-interface'
  /** a type at the module's root, which is the face a folder-shaped module presents */
  | 'public-type'
  /** a public method or property of a type that is itself on the surface */
  | 'public-member'
  /** TS/JS: exported under a name, by its own file or by a barrel */
  | 'export'
  /** registered as a WordPress hook callback */
  | 'hook-callback'
  /** serves a registered route */
  | 'route-handler'
  /** a container's entry file, which the bundler calls in */
  | 'entry-file';

export interface SurfaceEntry {
  elementId: ElementId;
  reason: SurfaceReason;
  location: SourceLocation;
}

export interface ModuleSurface {
  moduleId: string;
  entries: readonly SurfaceEntry[];
  /** lines of the units on the surface */
  surfaceLines: number;
  /** lines of everything behind it */
  internalLines: number;
}

/** One reference that reached past a module's surface. */
export interface BoundaryBreak {
  /** the module the reference came from; null when it came from code in no candidate */
  fromModuleId: string | null;
  toModuleId: string;
  /** the internal element it reached */
  targetId: ElementId;
  kind: RelationshipKind;
  location: SourceLocation;
}

export interface ModuleFact {
  moduleId: string;
  name: string;
  evidence: ModuleEvidence;
  units: number;
  lines: number;
  /** how many of its units are each kind */
  unitKinds: Readonly<Partial<Record<'class' | 'interface' | 'trait' | 'file', number>>>;
  /** it declares no implementation, only interfaces and type aliases: all interface, with nothing to hide */
  contractsOnly: boolean;
  surface: {
    entries: number; units: number; lines: number;
    /**
     * How many of the units on the surface are each kind. A published interface or type alias offers no
     * implementation to call, so a module whose surface is mostly types is wide in a different way from one
     * publishing as many classes: the grade counts both, and this says which it is.
     */
    unitKinds: Readonly<Partial<Record<'class' | 'interface' | 'trait' | 'file', number>>>;
    reasons: Readonly<Partial<Record<SurfaceReason, number>>>;
  };
  internal: { lines: number; references: number };
  inbound: { onSurface: number; onInternals: number };
  outbound: {
    onSurface: number; onInternals: number;
    /** references into a module this one is in a cycle with, however public the target */
    inCycle: number;
    /** references that broke containment: landed on an internal, or on a module this one cannot be separated from */
    breaking: number;
  };
  /** candidate ids this one sits in a dependency cycle with */
  cycleWith: readonly string[];
}

export interface ModuleTotals {
  modules: number;
  units: number;
  lines: number;
  /** lines in code that fell into no candidate */
  unassignedLines: number;
}

export type Disagreement =
  | { kind: 'should-merge'; moduleIds: readonly string[]; edgesBetween: number; edgesOutside: number }
  | { kind: 'should-split'; moduleId: string; parts: readonly (readonly ElementId[])[]; edgesBetween: number };

export interface ClusterComparison {
  /** each implied cluster, as the candidate ids it covers */
  clusters: readonly (readonly string[])[];
  disagreements: readonly Disagreement[];
}

export interface ModuleFacts {
  modules: readonly ModuleFact[];
  /** heaviest pairs first, capped */
  breaks: readonly BoundaryBreak[];
  comparison: ClusterComparison;
  totals: ModuleTotals;
}

/** Stands in for the facts when there is nothing to detect against. */
export interface ModulesNotMeasured { notMeasured: string }

/** The `modules` section of the run summary. */
export type ModulesSection = ModuleFacts | ModulesNotMeasured;
