// Attention Digest: the portfolio's "what matters now" as one answer — which
// repositories need something and which are moving, each with its count and
// its names together, so neither has to be restated in a tile above it.
import type { Grade } from '@/components/grade-badge';
import type { LeadCount } from '@/lib/lead-count';
import type { Route } from '@/lib/router';
import type { Dataset } from '@/lib/store';

import { type AttentionReason, KIND, type Mover, type RepoHealth, attentionList, catLabel, movers, plural } from './model';

export type AttentionEntry = {
  repo: string;
  tier: string;
  overall: Grade | null;
  /** Already ordered by severity and worded. */
  reasons: AttentionReason[];
  route: Route;
};

export type MoverEntry = {
  repo: string;
  overall: Grade | null;
  direction: 'up' | 'down';
  gpaDelta: number;
  /** Category label, or null when no single category drove it. */
  driver: string | null;
  since: string;
  route: Route;
};

export type Digest = {
  inUse: number;
  attention: { count: number; entries: AttentionEntry[] };
  movers:
    | { available: true; up: MoverEntry[]; down: MoverEntry[] }
    | { available: false; hint: string };
};

export interface AttentionDigest {
  build(rows: RepoHealth[], data: Dataset, leads: LeadCount, limit: number): Digest;
}

/** The one place the portfolio asks how many high-confidence leads a repository has. */
function leadReason(repo: string, leads: LeadCount, data: Dataset): AttentionReason[] {
  const scope = { repos: [repo], sources: ['likely' as const], confidence: ['high' as const], status: ['open' as const] };
  const t = leads.tally(scope, data);
  if (!t.available || !t.count) return [];
  return [{ kind: 'high-bugs', text: plural(t.count, 'high-confidence likely bug'), route: { view: 'bugs', filters: scope } }];
}

export function build(rows: RepoHealth[], data: Dataset, leads: LeadCount, limit: number): Digest {
  const inUse = rows.filter((r) => r.tier !== 'archived');
  const withLeads = inUse.map((r) => {
    const extra = leadReason(r.name, leads, data);
    if (!extra.length) return r;
    return { ...r, attention: [...r.attention, ...extra].sort((a, b) => KIND[a.kind].rank - KIND[b.kind].rank) };
  });

  const entries: AttentionEntry[] = attentionList(withLeads).map((r) => ({
    repo: r.name,
    tier: r.tier,
    overall: r.overall,
    reasons: r.attention,
    route: { view: 'repo', repo: r.name, tab: 'summary' },
  }));

  // No repository has a comparison point: the trend feed isn't there, which is
  // not the same as nothing having moved.
  const hasTrend = withLeads.some((r) => r.change != null);
  const toEntry = (m: Mover): MoverEntry => ({
    repo: m.repo,
    overall: withLeads.find((x) => x.name === m.repo)?.overall ?? null,
    direction: m.change.direction === 'up' ? 'up' : 'down',
    gpaDelta: m.change.gpaDelta,
    driver: m.driver ? catLabel(m.driver) : null,
    since: m.change.since,
    route: { view: 'repo', repo: m.repo, tab: 'history' },
  });
  const ms = hasTrend ? movers(data, withLeads, limit) : [];

  return {
    inUse: inUse.length,
    attention: { count: entries.length, entries },
    movers: hasTrend
      ? {
          available: true,
          up: ms.filter((m) => m.change.direction === 'up').map(toEntry),
          down: ms.filter((m) => m.change.direction === 'down').map(toEntry),
        }
      : { available: false, hint: 'Run bin/trend to add past quarters.' },
  };
}

export const attentionDigest: AttentionDigest = { build };
