// Portfolio model: the health of every repository, why each needs attention,
// and which moved most over about a year. Grades come from the report card
// in public/legacy/app.js (reportCard, Trend) until that is ported.
import type { Severity } from '@/components/findings-list';
import type { Grade } from '@/components/grade-badge';
import type { Route } from '@/lib/router';
import type { Dataset, RepoRecord, Target } from '@/lib/store';

export type GradeChange = { gpaDelta: number; direction: 'up' | 'down' | 'steady'; since: string };
export type AttentionKind = 'secrets' | 'critical-deps' | 'failing-grade' | 'high-bugs' | 'grade-drop';
export type AttentionReason = { kind: AttentionKind; text: string; route: Route };
export type RepoHealth = {
  name: string;
  tier: string;
  overall: Grade | null;
  gpa: number | null;
  categories: Record<string, Grade | null>;
  change: GradeChange | null;
  attention: AttentionReason[];
};
export type Mover = { repo: string; change: GradeChange; driver: string | null };

const STEADY = 0.15;
const LIVE = new Set(['performance', 'accessibility']);
export const KIND: Record<AttentionKind, { rank: number; severity: Severity }> = {
  secrets: { rank: 0, severity: 'fix-now' },
  'critical-deps': { rank: 1, severity: 'fix-now' },
  'failing-grade': { rank: 2, severity: 'fix-soon' },
  'high-bugs': { rank: 3, severity: 'fix-soon' },
  'grade-drop': { rank: 4, severity: 'improve' },
};

export const num = (n: number) => n.toLocaleString();
export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
export const monthLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
export const toGrade = (g: unknown): Grade | null => (['A', 'B', 'C', 'D', 'F'].includes(g as string) ? (g as Grade) : null);
export const catLabel = (id: string) => CATEGORIES.find((c) => c.id === id)?.label || id;
export const isOpen = (l: { triage?: string }) => !['not_a_bug', 'fixed'].includes(l.triage ?? '');

const targetOf = (data: Dataset, name: string): Target => data.reports.targets.find((t) => t.target === name)!;

function openHighLeads(data: Dataset) {
  const out: Record<string, number> = {};
  for (const l of data.bugrisk?.leads || []) {
    if (l.confidence === 'high' && isOpen(l)) out[l.target] = (out[l.target] || 0) + 1;
  }
  return out;
}

function reasons(r: RepoRecord, rc: LegacyReportCard, change: GradeChange | null, highLeads: Record<string, number>) {
  const s = r.latest;
  const code = (section: string): Route => ({ view: 'repo', repo: r.name, tab: 'code', section });
  const out: AttentionReason[] = [];
  const secrets = metric('secrets')(s) ?? 0;
  if (secrets > 0) out.push({ kind: 'secrets', text: `${plural(secrets, 'secret')} in the current code`, route: code('secrets') });
  const npm = metric('npm')(s) ?? 0;
  if (npm > 0) out.push({ kind: 'critical-deps', text: plural(npm, 'critical or high npm advisory', 'critical or high npm advisories'), route: code('dependencies') });
  const libs = metric('libs')(s) ?? 0;
  if (libs > 0) out.push({ kind: 'critical-deps', text: `${plural(libs, 'copied-in library', 'copied-in libraries')} with known advisories`, route: code('vendored_libs') });
  const security = rc.cats.find((c) => c.id === 'security');
  if (rc.overall === 'F') out.push({ kind: 'failing-grade', text: 'Overall grade F', route: { view: 'repo', repo: r.name, tab: 'summary' } });
  else if (security?.letter === 'F' && !out.length) out.push({ kind: 'failing-grade', text: 'Security grade F', route: code('security') });
  if (highLeads[r.name]) {
    out.push({ kind: 'high-bugs', text: plural(highLeads[r.name], 'high-confidence likely bug'), route: { view: 'bugs', filters: { repos: [r.name], sources: ['likely'], confidence: ['high'], status: ['open'] } } });
  }
  if (change?.direction === 'down') out.push({ kind: 'grade-drop', text: `Code grade down ${Math.abs(change.gpaDelta).toFixed(2)} since ${monthLabel(change.since)}`, route: { view: 'repo', repo: r.name, tab: 'history' } });
  return out.sort((a, b) => KIND[a.kind].rank - KIND[b.kind].rank);
}

export function health(data: Dataset): RepoHealth[] {
  const highLeads = openHighLeads(data);
  return data.repos.map((r) => {
    const rc = reportCard(r.latest);
    const sm = Trend.summary(targetOf(data, r.name));
    const change: GradeChange | null = sm.delta == null ? null : {
      gpaDelta: sm.delta, direction: sm.delta >= STEADY ? 'up' : sm.delta <= -STEADY ? 'down' : 'steady', since: sm.base.date,
    };
    return {
      name: r.name,
      tier: r.tier,
      overall: rc.gpa == null ? null : toGrade(rc.overall),
      gpa: rc.gpa,
      categories: Object.fromEntries(rc.cats.map((c) => [c.id, c.pts == null ? null : toGrade(c.letter)])),
      change,
      attention: r.tier === 'archived' ? [] : reasons(r, rc, change, highLeads),
    };
  });
}

/** The repositories whose code grade moved most, with the category that moved most. */
export function movers(data: Dataset, rows: RepoHealth[], limit: number): Mover[] {
  return rows.filter((r) => r.change && r.change.direction !== 'steady' && r.tier !== 'archived')
    .sort((a, b) => Math.abs(b.change!.gpaDelta) - Math.abs(a.change!.gpaDelta))
    .slice(0, limit)
    .map((r) => {
      const sm = Trend.summary(targetOf(data, r.name));
      if (sm.delta == null) return { repo: r.name, change: r.change!, driver: null };
      const moved = sm.last.rc.cats
        .filter((c) => !LIVE.has(c.id) && c.pts != null)
        .map((c) => ({ id: c.id, d: c.pts! - (sm.base.rc.cats.find((b) => b.id === c.id)?.pts ?? c.pts!) }))
        .sort((a, b) => (r.change!.gpaDelta > 0 ? b.d - a.d : a.d - b.d))[0];
      return { repo: r.name, change: r.change!, driver: moved && moved.d ? moved.id : null };
    });
}

/** Needs-attention rows: security exposures first, then failing grades, likely bugs and falling grades. */
export function attentionList(rows: RepoHealth[]) {
  return rows.filter((r) => r.attention.length)
    .sort((a, b) => KIND[a.attention[0].kind].rank - KIND[b.attention[0].kind].rank
      || b.attention.length - a.attention.length || (a.gpa ?? 9) - (b.gpa ?? 9));
}

export function filterRows<T extends { name: string; tier: string }>(rows: T[], tiers: string[] | undefined, query: string | undefined) {
  const q = (query || '').toLowerCase();
  return rows.filter((r) => (!tiers?.length || tiers.includes(r.tier)) && (!q || r.name.toLowerCase().includes(q)));
}

export { targetOf };
