// Data store: loads the three feeds once and shapes them for the views.
// The feeds and their formats are unchanged (lib/dashboard.py serves them);
// reports.json is required, the other two are optional.
'use strict';

/**
 * @typedef {'reports'|'contributors'|'bugrisk'} FeedName
 * @typedef {{ ok: true, generated: string } | { ok: false, reason: 'missing'|'http-error'|'invalid-json', detail: string }} FeedStatus
 * @typedef {{ name: string, tier: string, latest: object, previous: object|null, trend: object[] }} RepoRecord
 * @typedef {{ repos: RepoRecord[], contributors: object|null, bugrisk: object|null, feeds: Record<FeedName, FeedStatus> }} Dataset
 */

class FatalLoadError extends Error {
  constructor(detail, status) {
    super(detail);
    this.feed = 'reports';
    this.status = status;
  }
}

const Store = (() => {
  const SETUP = {
    contributors: 'Run bin/contributors run, then refresh.',
    bugrisk: 'Run bin/bugrisk, then refresh.',
  };

  async function fetchFeed(name) {
    let res;
    try {
      res = await fetch(`/api/${name}.json`, { cache: 'no-store' });
    } catch (e) {
      return { data: null, status: { ok: false, reason: 'http-error', detail: e.message } };
    }
    if (!res.ok) return { data: null, status: { ok: false, reason: 'http-error', detail: `HTTP ${res.status}`, code: res.status } };
    let data;
    try {
      data = await res.json();
    } catch (e) {
      return { data: null, status: { ok: false, reason: 'invalid-json', detail: e.message } };
    }
    if (data == null) return { data: null, status: { ok: false, reason: 'missing', detail: SETUP[name] || `data/${name}.json not found.` } };
    return { data, status: { ok: true, generated: data.generated } };
  }

  function toRecord(t) {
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

  /** @returns {Promise<Dataset>} */
  async function load() {
    const [reports, contributors, bugrisk] = await Promise.all(['reports', 'contributors', 'bugrisk'].map(fetchFeed));
    if (!reports.status.ok) throw new FatalLoadError(reports.status.detail, reports.status.code);
    // The card renderers in app.js and its sibling modules read these globals.
    DATA = reports.data;
    CONTRIB = contributors.data;
    FixFirst.use(bugrisk.data);
    return {
      repos: DATA.targets.map(toRecord),
      contributors: contributors.data,
      bugrisk: bugrisk.data,
      feeds: { reports: reports.status, contributors: contributors.status, bugrisk: bugrisk.status },
    };
  }

  return { load };
})();
