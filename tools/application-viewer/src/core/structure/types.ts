import type { ElementId, SourceLocation } from '../model/index.ts';

/**
 * The app's intended shape, for the Modularity Maturity Index (MMI). Present = the app gets structure facts.
 * An empty list means the app has none of that structure; the audit scores that, it is not an omission.
 */
export interface MmiDescription {
  /** Ordered top to bottom: a module may depend only on those below it. */
  domainModules: StructureUnit[];
  /** Ordered top to bottom, e.g. Controllers, Services, Repositories, Models. */
  layers: StructureUnit[];
  /** Ordered top to bottom: a pattern may depend only on those below it. */
  patterns: PatternUnit[];
  /** 'strict' allows only the next unit down; default 'relaxed' allows any below. */
  layering?: 'strict' | 'relaxed';
  /**
   * Overrides `layering` for domain modules. 'peers': the modules are independent, so any reference from one to
   * another breaks the domain layering, and their order means nothing.
   */
  domainLayering?: 'strict' | 'relaxed' | 'peers';
}

export interface StructureUnit {
  name: string;
  /** Path globs of the files that belong to it. */
  include: string[];
  /**
   * Path globs of its public interface: other units may reference only these.
   * Omitted on a domain module means no interface, so every reference in from outside is a violation.
   * Omitted on a layer means its interface isn't checked (the layering check covers layers).
   */
  interface?: string[];
}

export interface PatternUnit {
  name: string;
  /** A class matching any of these belongs to the pattern. */
  match: { nameSuffix?: string[]; extends?: string[]; implements?: string[]; include?: string[] };
}

/** Plain facts about the code against the description; no thresholds, no scores. */
export interface StructureFacts {
  /** A class, interface or trait, or a file that declares none. */
  units: UnitFact[];
  /** Lines of all units: the denominator for shares of code. */
  totalLines: number;
  /** The viewer's own modules, which play the role of the MMI's packages. */
  packages: GroupFact[];
  domainModules: GroupFact[];
  layers: GroupFact[];
  patterns: GroupFact[];
  boundaries: {
    /** References into a domain module, or a layer that declares an interface, from outside it, and those that miss its interface. */
    interface: BoundaryFact;
    /** References between layers, and those that go up (or skip a layer, when strict). */
    layering: BoundaryFact;
    /** The same between domain modules. */
    domainLayering: BoundaryFact;
    /** The same between patterns. */
    patterns: BoundaryFact;
  };
  cycles: { file: CycleGroup[]; package: CycleGroup[] };
  fileCount: number;
}

export interface UnitFact {
  id: ElementId;
  path: string;
  kind: 'class' | 'interface' | 'trait' | 'file';
  lines: number;
  package: string;
  domainModule?: string;
  layer?: string;
  pattern?: string;
}

export interface GroupFact { name: string; lines: number; units: number }

/** Counted per reference: each call, import or type use. */
export interface BoundaryFact {
  crossing: number;
  violating: number;
  /** The heaviest violating pairs, for display. */
  worst: { from: string; to: string; count: number; location: SourceLocation }[];
}

export interface CycleGroup { members: string[] }
