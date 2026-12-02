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
  const FixFirst: { use(bugrisk: unknown): void };
  const Trend: { points(t: Target): { s: Summary; code: number | null }[] };
  function reportCard(s: Summary): { overall: LegacyGrade | null; gpa: number | null };
  function initTips(): void;
  function setFileContext(ctx: unknown): void;

  const PortfolioView: LegacyView;
  const RepoView: LegacyView;
  const BugsView: LegacyView;
  const TeamView: LegacyView;
  const ReferenceView: LegacyView;

  interface Window {
    Router: typeof import('./lib/router');
  }
}
