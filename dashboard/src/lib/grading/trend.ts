// Trends: each repository's report card over time. Points are the history
// snapshots bin/trend writes (quarter-end commits) plus the regular audits of
// the ref the repository is audited at now, graded with today's CATEGORIES
// and thresholds so every point is held to the same bar.
import type { Summary, Target } from '@/lib/store';

import { type ReportCard, reportCard } from './model';

export type TrendPoint = { s: Summary; rc: ReportCard; date: string; code: number | null };
export type TrendSummary =
  | { delta: null; pts: TrendPoint[] }
  | { delta: number; base: TrendPoint & { code: number }; last: TrendPoint & { code: number }; pts: (TrendPoint & { code: number })[] };

// Only today's audit loads the live site, so these categories have no past
// points; the trend's "code grade" leaves them out so it compares like with like.
const LIVE = new Set(['performance', 'accessibility']);
const DAY = 86400000;

/** Trend points, oldest first. A point that is a regular run is swapped for
 *  the full run (the trend copy has its lists stripped). */
export function points(t: Target): TrendPoint[] {
  const full = new Map(t.runs.map((r) => [r.run, r]));
  return (t.trend || []).map((p) => (p.history ? p : full.get(p.run) || p))
    .map((s) => ({ s, rc: reportCard(s), date: s.commit_date as string }))
    .map((p) => ({ ...p, code: codeGpa(p.rc) }));
}

function codeGpa(rc: ReportCard) {
  const cats = rc.cats.filter((c) => !LIVE.has(c.id) && c.pts != null);
  return cats.length ? cats.reduce((a, c) => a + c.pts!, 0) / cats.length : null;
}

// The point to compare today with: the newest one at least a year older
// than the latest, else the oldest.
function baseline<P extends TrendPoint>(pts: P[]) {
  if (pts.length < 2) return null;
  const last = Date.parse(pts[pts.length - 1].date);
  const older = pts.slice(0, -1).filter((p) => last - Date.parse(p.date) >= 365 * DAY);
  return older.length ? older[older.length - 1] : pts[0];
}

export function summary(t: Target): TrendSummary {
  const pts = points(t).filter((p): p is TrendPoint & { code: number } => p.code != null);
  const base = baseline(pts);
  if (!base) return { delta: null, pts };
  const last = pts[pts.length - 1];
  return { delta: last.code - base.code, base, last, pts };
}
