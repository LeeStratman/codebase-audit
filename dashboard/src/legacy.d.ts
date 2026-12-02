// Globals defined by the classic scripts in public/legacy/, which index.html loads
// before the React app. Only what the React side touches is declared; remove
// entries as their modules are ported.

import type { Route, RouteError } from './lib/router';
import type { Contributors, Dataset, Reports, Summary, Target } from './lib/store';

declare global {
  type LegacyGrade = 'A' | 'B' | 'C' | 'D' | 'F';
  type LegacyCrumb = { label: string; route: Route };
  type LegacyViewOutput = {
    title: string;
    crumbs?: LegacyCrumb[];
    html: string;
    mount?: (root: HTMLElement, go: (r: Route) => void) => void;
    error?: RouteError['error'];
  } & Partial<RouteError>;
  type LegacyView = { render(route: Route, data: Dataset): LegacyViewOutput };

  let DATA: Reports | null;
  let CONTRIB: Contributors | null;
  const FixFirst: { use(bugrisk: unknown): void; items(s: Summary): LegacyFixItem[] };

  // ---- the grading model (app.js, trend.js) ----
  type LegacyBand = ((v: number) => 'good' | 'warn' | 'bad') & { desc: string };
  type LegacyMetric = {
    id: string; label: string; help: string; why: string; digits?: number;
    fmt?: (v: number) => string; get: (s: Summary) => number | null | undefined; band?: LegacyBand;
  };
  type LegacyScale = { dir: 'low' | 'high'; t: [number, number, number, number] };
  type LegacyMeasure = {
    id?: string; label: string; value: number | null | undefined; pts: number | null; fmt: (v: number) => string;
    scale: LegacyScale; cap?: boolean; capOnly?: boolean;
  };
  type LegacyCategoryGrade = {
    id: string; label: string; what: string; letter: LegacyGrade; pts: number | null;
    measures: LegacyMeasure[]; capped: boolean; cappedBy: string | null; notGraded: string | null; weighted?: boolean;
  };
  type LegacyReportCard = { overall: LegacyGrade; gpa: number | null; cats: LegacyCategoryGrade[] };
  type LegacyTrendPoint = { s: Summary; rc: LegacyReportCard; date: string; code: number | null };
  type LegacyTrendSummary =
    | { delta: null; pts: LegacyTrendPoint[] }
    | { delta: number; base: LegacyTrendPoint & { code: number }; last: LegacyTrendPoint & { code: number }; pts: (LegacyTrendPoint & { code: number })[] };
  type LegacyExplanation = { title: string; meaning: string; threshold?: string; howMeasured: string; referenceAnchor: string };

  const TIER_ORDER: string[];
  const METRICS: LegacyMetric[];
  const CATEGORIES: { id: string; label: string }[];
  const COLUMN_TIPS: Record<'target' | 'tier' | 'overall' | 'trend' | 'asof', [string, string]>;
  function reportCard(s: Summary): LegacyReportCard;
  function metric(id: string): LegacyMetric['get'];
  function metricTip(m: LegacyMetric): string;
  function gpaLetter(gpa: number | null): LegacyGrade | '—';
  const Trend: { points(t: Target): LegacyTrendPoint[]; summary(t: Target): LegacyTrendSummary };
  /** The grade target for an A, e.g. "≤ 5". */
  function target(m: LegacyMeasure): string;
  // "Fix these first" (fixfirst.js): the ranked list; the React view draws it.
  type LegacyFixItem = {
    prio: 1 | 2 | 3 | 4; area: string; weight: number; title: string; why: string; fix: string; effort: 'S' | 'M' | 'L';
    where: { path: string; line?: number | string | null; label?: string; notFile?: boolean; hot?: string | null }[];
    link?: { href: string; text: string };
  };
  const Kit: { explain(id: string): LegacyExplanation | null };
  function step(s: Summary, name: string): Summary | undefined;

  // A contributor's grades on the code they own in one repository (app.js).
  type LegacyPersonMeasure = {
    label: string; value: number | null | undefined; base: number; enough: boolean; pts: number | null;
    fmt: (v: number) => string; person: { unit?: string };
  };
  type LegacyPersonCategory = { id: string; label: string; letter: LegacyGrade | '—'; pts: number | null; cappedBy: string | null; measures: LegacyPersonMeasure[] };
  const LETTERS: LegacyGrade[];
  function codeLines(counts: Summary): number;
  function personReportCard(counts: Summary, s: Summary): { cats: LegacyPersonCategory[]; gpa: number | null; overall: LegacyGrade | '—' };

  const ReferenceView: LegacyView;

  interface Window {
    Router: typeof import('./lib/router');
  }
}
