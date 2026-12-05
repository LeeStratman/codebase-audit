// Lead Count: what an outstanding bug lead is, and how many there are. Every
// count on the dashboard — the sidebar badge, a repository's tile, the queue's
// headline numbers — comes from here, so they cannot disagree, and each one
// says what its scope leaves out.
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

export type LeadScope = {
  /** Omitted = every repository. */
  repos?: string[];
  /** Omitted = both sources. */
  sources?: Source[];
  /** Likely leads only. */
  confidence?: Confidence[];
  status?: ('open' | 'closed')[];
};

export type LeadTally =
  | {
      available: true;
      count: number;
      scope: LeadScope;
      /** What this scope leaves out, worded; null when it leaves out nothing. */
      excludes: string | null;
    }
  | {
      available: false;
      scope: LeadScope;
      missing: Source[];
      hint: string;
    };

export interface LeadCount {
  tally(scope: LeadScope, data: Dataset): LeadTally;
}

const ALL_SOURCES: Source[] = ['likely', 'triage'];
const ALL_CONFIDENCE: Confidence[] = ['high', 'medium', 'low'];
const SOURCE_LABEL: Record<Source, string> = { likely: 'likely bugs', triage: 'Jira candidates' };
const FEED_HINT: Record<Source, string> = {
  likely: 'Run bin/bugrisk, then refresh.',
  triage: 'Run bin/contributors run, then refresh.',
};

/** One queue of every lead, most worth checking first. The single definition of a lead. */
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
  const rank = (b: BugItem) => (b.source === 'likely' ? { high: 0, medium: 2, low: 4 }[b.confidence!] : b.raw.linked_to_code ? 1 : 3);
  return [...leads, ...candidates].sort((a, b) => (a.statusGroup === b.statusGroup ? 0 : a.statusGroup === 'open' ? -1 : 1)
    || rank(a) - rank(b) || (b.created || '').localeCompare(a.created || '') || (a.repo || '').localeCompare(b.repo || ''));
}

const inScope = (b: BugItem, f: LeadScope, wanted: Source[]) => wanted.includes(b.source)
  && (!f.repos?.length || (b.repo != null && f.repos.includes(b.repo)))
  && (b.source !== 'likely' || !f.confidence?.length || f.confidence.includes(b.confidence!))
  && (!f.status?.length || f.status.includes(b.statusGroup));

/** The sentence under a number: everything this scope does not count. */
function excludes(f: LeadScope, wanted: Source[], missing: Source[]): string | null {
  const out: string[] = [];
  for (const s of missing) out.push(`${SOURCE_LABEL[s]} aren’t loaded, so none are counted`);
  for (const s of ALL_SOURCES) if (!wanted.includes(s)) out.push(`${SOURCE_LABEL[s]} aren’t counted`);
  if (f.repos?.length && wanted.includes('triage') && !missing.includes('triage')) {
    out.push('Jira candidates aren’t tied to a repository, so they aren’t counted here');
  }
  if (wanted.includes('likely') && !missing.includes('likely') && f.confidence?.length) {
    const off = ALL_CONFIDENCE.filter((c) => !f.confidence!.includes(c));
    if (off.length) out.push(`${off.join(' and ')} confidence left out`);
  }
  if (f.status?.length === 1) out.push(f.status[0] === 'open' ? 'only leads still needing review' : 'only leads already resolved or set aside');
  if (!out.length) return null;
  return `${out[0][0].toUpperCase()}${out.join('; ').slice(1)}.`;
}

export function tally(scope: LeadScope, data: Dataset): LeadTally {
  const wanted = scope.sources?.length ? scope.sources : ALL_SOURCES;
  const missing = wanted.filter((s) => (s === 'likely' ? !data.bugrisk : !data.contributors));
  if (missing.length === wanted.length) {
    return { available: false, scope, missing, hint: missing.map((s) => FEED_HINT[s]).join(' ') };
  }
  const count = items(data).filter((b) => inScope(b, scope, wanted)).length;
  return { available: true, count, scope, excludes: excludes(scope, wanted, missing) };
}

export const leadCount: LeadCount = { tally };
