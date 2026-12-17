// Bugs view model: the queue's own concerns — how a lead is labelled, how the
// filters narrow it, which run to open a file at. What a lead *is* and how many
// there are lives in the Lead Count (src/lib/lead-count.ts), so every count on
// the dashboard agrees.
import type { BugItem } from '@/lib/lead-count';
import type { BugFilters } from '@/lib/router';
import type { Dataset } from '@/lib/store';

export type { Source, Confidence, BugItem, LeadScope, LeadTally } from '@/lib/lead-count';
export { items, leadCount, tally } from '@/lib/lead-count';

/** Leads the queue shows at a time. */
export const BUGS_PAGE = 50;
export const DETECTORS: Record<string, string> = {
  'clone-divergence': 'Copy missed a fix',
  'fix-propagation': 'Fixed code still elsewhere',
  convention: 'Breaks a convention',
  analysis: 'Static analysis',
};
export const detectorOf = (kind: string) => (kind.startsWith('convention') ? 'convention' : kind.startsWith('analysis') ? 'analysis' : kind);
export const share = (v: number | null | undefined) => (v == null ? '–' : `${Math.round(v * 100)}%`);

export function filter(list: BugItem[], f: BugFilters) {
  const q = (f.query || '').toLowerCase();
  return list.filter((b) => (!f.sources?.length || f.sources.includes(b.source))
    && (!f.repos?.length || f.repos.includes(b.repo!))
    && (b.source !== 'likely' || !f.confidence || f.confidence.includes(b.confidence!))
    && (!f.status || f.status.includes(b.statusGroup))
    && (!q || `${b.id} ${b.title} ${b.repo || ''} ${b.path || ''}`.toLowerCase().includes(q)));
}

/** The run a repository's latest audit was, for opening files at that commit. */
export const latestRun = (data: Dataset, repo: string | null) => data.reports.targets.find((t) => t.target === repo)?.runs.at(-1)?.run;

