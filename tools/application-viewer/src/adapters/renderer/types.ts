import type { Issue, UnmatchedName } from '../../core/detectors/index.ts';
import type { DependencyRollup, Element, ParseDiagnostic, Relationship } from '../../core/model/index.ts';
import type { CoverageSource } from '../coverage/coverage-reader.ts';

/** no run timestamp: identical input must give a byte-identical report (coverage dates come from the input files) */
export interface RunInfo {
  toolVersion: string;
  configFingerprint: string;
  /** 2: system/container/library levels above modules; module IDs are per container. 3: test-only issues and unmatchedNames */
  schemaVersion: 3;
  /** the coverage files behind the CRAP scores; absent when none were configured or readable */
  coverage?: CoverageSource[];
  /** the change-history window behind the hidden-coupling issues; absent when there was no history */
  history?: { since: string; until: string; commits: number };
}

/** Embedded JSON; the renderer ↔ bundled viewer contract */
export interface ReportData {
  run: RunInfo;
  elements: Element[];
  relationships: Relationship[];
  moduleRollups: DependencyRollup[];
  fileRollups: DependencyRollup[];
  containerRollups: DependencyRollup[];
  contextRollups: DependencyRollup[];
  issues: Issue[];
  diagnostics: ParseDiagnostic[];
  /** config names (entry points, composition roots) that match no code; also among the diagnostics */
  unmatchedNames: UnmatchedName[];
}

export interface ReportRenderer {
  /** Complete self-contained HTML; same input gives byte-identical output */
  render(data: ReportData): string;
}

/** The bundled viewer (see scripts/build-viewer.mjs) */
export interface ViewerAssets { script: string; styles: string; }
