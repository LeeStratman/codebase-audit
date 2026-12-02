// Data store: loads the three feeds once and shapes them for the views.
// The feeds and their formats are unchanged (lib/dashboard.py serves them);
// reports.json is required, the other two are optional.
import { Trend, setBugRisk, setContributors } from '@/lib/grading';

export type FeedName = 'reports' | 'contributors' | 'bugrisk';
export type FeedStatus =
  | { ok: true; generated: string }
  | { ok: false; reason: 'missing' | 'http-error' | 'invalid-json'; detail: string; code?: number };

export type Summary = Record<string, any>;
export type Target = { target: string; runs: Summary[]; trend: Summary[]; history_snapshots: number };
export type Reports = { generated: string; targets: Target[] };
export type Contributors = { generated: string; people: { name: string }[]; projects?: Record<string, unknown>; triage?: { candidates?: Summary[]; fix_suggestions?: Summary[] } } & Record<string, any>;
export type BugRisk = { generated: string; leads?: Summary[] } & Record<string, any>;

export type RepoRecord = { name: string; tier: string; latest: Summary; previous: Summary | null; trend: Summary[] };
export type Dataset = {
  reports: Reports;
  repos: RepoRecord[];
  contributors: Contributors | null;
  bugrisk: BugRisk | null;
  feeds: Record<FeedName, FeedStatus>;
};

export class FatalLoadError extends Error {
  readonly status?: number;
  constructor(detail: string, status?: number) {
    super(detail);
    this.status = status;
  }
}

const SETUP: Partial<Record<FeedName, string>> = {
  contributors: 'Run bin/contributors run, then refresh.',
  bugrisk: 'Run bin/bugrisk, then refresh.',
};

async function fetchFeed<T extends { generated: string }>(name: FeedName): Promise<{ data: T | null; status: FeedStatus }> {
  let res: Response;
  try {
    res = await fetch(`/api/${name}.json`, { cache: 'no-store' });
  } catch (e) {
    return { data: null, status: { ok: false, reason: 'http-error', detail: (e as Error).message } };
  }
  if (!res.ok) return { data: null, status: { ok: false, reason: 'http-error', detail: `HTTP ${res.status}`, code: res.status } };
  let data: T | null;
  try {
    data = await res.json();
  } catch (e) {
    return { data: null, status: { ok: false, reason: 'invalid-json', detail: (e as Error).message } };
  }
  if (data == null) return { data: null, status: { ok: false, reason: 'missing', detail: SETUP[name] || `data/${name}.json not found.` } };
  return { data, status: { ok: true, generated: data.generated } };
}

function toRecord(t: Target): RepoRecord {
  const latestRun = t.runs[t.runs.length - 1];
  const pts = Trend.points(t);
  return {
    name: t.target,
    tier: latestRun.tier,
    latest: latestRun,
    previous: pts.length > 1 ? pts[pts.length - 2].s : null,
    trend: pts.map((p) => p.s),
  };
}

export async function load(): Promise<Dataset> {
  const [reports, contributors, bugrisk] = await Promise.all([
    fetchFeed<Reports>('reports'), fetchFeed<Contributors>('contributors'), fetchFeed<BugRisk>('bugrisk'),
  ]);
  if (!reports.status.ok || !reports.data) {
    const s = reports.status as Extract<FeedStatus, { ok: false }>;
    throw new FatalLoadError(s.detail, s.code);
  }
  // Team & process grades read the contributor feed; Fix these first, the bug-risk one.
  setContributors(contributors.data);
  setBugRisk(bugrisk.data);
  return {
    reports: reports.data,
    repos: reports.data.targets.map(toRecord),
    contributors: contributors.data,
    bugrisk: bugrisk.data,
    feeds: { reports: reports.status, contributors: contributors.status, bugrisk: bugrisk.status },
  };
}
