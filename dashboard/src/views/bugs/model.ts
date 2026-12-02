// Bugs model: one queue for every bug lead. Likely bugs come from the code on
// each production branch (bin/bugrisk); Jira candidates are issues that look
// like production bugs and wait for a decision (bin/contributors).
import type { BugFilters } from '@/lib/router';
import type { Dataset, Summary } from '@/lib/store';

export type Source = 'likely' | 'triage';
export type Confidence = 'high' | 'medium' | 'low';
export type BugItem = {
  id: string;
  source: Source;
  repo: string | null;
  title: string;
  confidence: Confidence | null;
  status: string;
  statusGroup: 'open' | 'closed';
  path?: string;
  line?: number;
  detector: string;
  created?: string;
  /** The lead or candidate as the feed has it. */
  raw: Summary;
};

export const SHOW = 300;
export const DETECTORS: Record<string, string> = {
  'clone-divergence': 'Copy missed a fix',
  'fix-propagation': 'Fixed code still elsewhere',
  convention: 'Breaks a convention',
  analysis: 'Static analysis',
};
export const detectorOf = (kind: string) => (kind.startsWith('convention') ? 'convention' : kind.startsWith('analysis') ? 'analysis' : kind);
export const share = (v: number | null | undefined) => (v == null ? '–' : `${Math.round(v * 100)}%`);

export function items(data: Dataset): BugItem[] {
  const leads: BugItem[] = (data.bugrisk?.leads || []).map((l) => ({
    id: l.id, source: 'likely', repo: l.target, title: l.title, confidence: l.confidence,
    status: l.triage || 'not checked', statusGroup: ['not_a_bug', 'fixed'].includes(l.triage) ? 'closed' : 'open',
    path: l.path, line: l.line, detector: l.kind, raw: l,
  }));
  const candidates: BugItem[] = (data.contributors?.triage?.candidates || []).map((c) => ({
    id: c.key, source: 'triage', repo: null, title: c.summary, confidence: null,
    status: c.status, statusGroup: c.linked_to_code || c.recent ? 'open' : 'closed',
    detector: c.reason, created: c.created, raw: c,
  }));
  // One queue, most worth checking first.
  const rank = (b: BugItem) => (b.source === 'likely' ? { high: 0, medium: 2, low: 4 }[b.confidence!] : b.raw.linked_to_code ? 1 : 3);
  return [...leads, ...candidates].sort((a, b) => (a.statusGroup === b.statusGroup ? 0 : a.statusGroup === 'open' ? -1 : 1)
    || rank(a) - rank(b) || (b.created || '').localeCompare(a.created || '') || (a.repo || '').localeCompare(b.repo || ''));
}

export function filter(list: BugItem[], f: BugFilters) {
  const q = (f.query || '').toLowerCase();
  return list.filter((b) => (!f.sources?.length || f.sources.includes(b.source))
    && (!f.repos?.length || f.repos.includes(b.repo!))
    && (b.source !== 'likely' || !f.confidence || f.confidence.includes(b.confidence!))
    && (!f.status || f.status.includes(b.statusGroup))
    && (!q || `${b.id} ${b.title} ${b.repo || ''} ${b.path || ''}`.toLowerCase().includes(q)));
}

export function counts(all: BugItem[]) {
  const open = all.filter((b) => b.statusGroup === 'open');
  const n = (fn: (b: BugItem) => boolean) => open.filter(fn).length;
  return {
    high: n((b) => b.confidence === 'high'), medium: n((b) => b.confidence === 'medium'), low: n((b) => b.confidence === 'low'),
    triage: n((b) => b.source === 'triage'),
    likely: all.filter((b) => b.source === 'likely').length, triageAll: all.filter((b) => b.source === 'triage').length,
  };
}

/** The run a repository's latest audit was, for opening files at that commit. */
export const latestRun = (data: Dataset, repo: string | null) => data.reports.targets.find((t) => t.target === repo)?.runs.at(-1)?.run;
