// Router: the URL hash is the single source of truth for what is on screen.
// It turns a hash into a Route and back, sends old bookmarks to their new
// place, and tells subscribers when the route changes.

import type { Dataset } from './store';

export type ViewName = 'portfolio' | 'repo' | 'bugs' | 'team' | 'reference';
export type RepoTab = 'summary' | 'code' | 'apps' | 'live' | 'people' | 'history';
export type TeamTab = 'delivery' | 'contributors' | 'compare' | 'knowledge';
export type PortfolioFilters = { tiers?: string[]; query?: string; layout?: 'heatmap' | 'table' };
export type BugFilters = {
  repos?: string[];
  sources?: string[];
  confidence?: string[];
  status?: string[];
  query?: string;
};
export type Route =
  | { view: 'portfolio'; filters: PortfolioFilters }
  | { view: 'repo'; repo: string; tab: RepoTab; section?: string }
  | { view: 'bugs'; filters: BugFilters }
  | { view: 'team'; tab: TeamTab; person?: string; section?: string }
  | { view: 'reference'; anchor?: string };
/** One breadcrumb: its label and where it goes. */
export type Crumb = { label: string; route: Route };
export type RouteError =
  | { error: 'unknown-path'; hash: string }
  | { error: 'unknown-repo'; repo: string }
  | { error: 'unknown-person'; person: string };

const REPO_TABS: RepoTab[] = ['summary', 'code', 'apps', 'live', 'people', 'history'];
const TEAM_TABS: TeamTab[] = ['delivery', 'contributors', 'compare', 'knowledge'];
export const BUG_DEFAULTS = { confidence: ['high', 'medium'], status: ['open'] };

const dec = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const list = (q: URLSearchParams, key: string) => {
  if (!q.has(key)) return undefined;
  const v = q.get(key)!;
  return v === 'none' ? [] : v.split(',').map((x) => x.trim()).filter(Boolean);
};
const same = (a?: string[], b?: string[]) => (a || []).slice().sort().join() === (b || []).slice().sort().join();

/** Old links (before the redesign) → their new route, or null. */
export function fromLegacy(urlOrHash: string): Route | null {
  const s = String(urlOrHash || '');
  if (/bugrisk\.html/.test(s)) return { view: 'bugs', filters: { ...BUG_DEFAULTS, sources: ['likely'] } };
  const h = s.includes('#') ? s.slice(s.indexOf('#')) : '';
  let m: RegExpMatchArray | null;
  if (/^#\/contributors\b/.test(h)) return { view: 'team', tab: 'contributors' };
  if ((m = h.match(/^#\/person\/(.+)$/))) return { view: 'team', tab: 'contributors', person: dec(m[1]) };
  if (/^#\/compare\b/.test(h)) return { view: 'team', tab: 'compare' };
  if (/^#\/releases\b/.test(h)) return { view: 'team', tab: 'delivery' };
  if (/^#\/triage\b/.test(h)) return { view: 'bugs', filters: { ...BUG_DEFAULTS, sources: ['triage'] } };
  if (/^#\/about\b/.test(h)) return { view: 'reference' };
  return null;
}

export function parse(hash: string, data?: Dataset | null): Route | RouteError {
  const legacy = fromLegacy(hash);
  if (legacy) return legacy;
  const [path, qs = ''] = String(hash || '').replace(/^#/, '').split('?');
  const q = new URLSearchParams(qs);
  const seg = path.split('/').filter(Boolean).map(dec);
  if (!seg.length) {
    return { view: 'portfolio', filters: { tiers: list(q, 'tier'), query: q.get('q') || undefined, layout: q.get('layout') === 'table' ? 'table' : 'heatmap' } };
  }
  if (seg[0] === 'repo' && seg[1]) {
    if (data && !data.repos.some((r) => r.name === seg[1])) return { error: 'unknown-repo', repo: seg[1] };
    return { view: 'repo', repo: seg[1], tab: REPO_TABS.includes(seg[2] as RepoTab) ? (seg[2] as RepoTab) : 'summary', section: seg[3] || undefined };
  }
  if (seg[0] === 'bugs') {
    return { view: 'bugs', filters: {
      repos: list(q, 'repo'), sources: list(q, 'source'),
      confidence: list(q, 'conf') ?? BUG_DEFAULTS.confidence, status: list(q, 'status') ?? BUG_DEFAULTS.status,
      query: q.get('q') || undefined,
    } };
  }
  if (seg[0] === 'team') {
    if (seg[1] === 'person' && seg[2]) {
      if (data?.contributors && !data.contributors.people.some((p) => p.name === seg[2])) return { error: 'unknown-person', person: seg[2] };
      return { view: 'team', tab: 'contributors', person: seg[2], section: seg[3] || undefined };
    }
    return { view: 'team', tab: TEAM_TABS.includes(seg[1] as TeamTab) ? (seg[1] as TeamTab) : 'delivery' };
  }
  if (seg[0] === 'reference') return { view: 'reference', anchor: seg[1] || undefined };
  return { error: 'unknown-path', hash: String(hash) };
}

/** The standard hash for a route; defaults are left out so links stay short. */
export function format(route: Route): string {
  const enc = encodeURIComponent;
  const qs = (pairs: [string, string | string[] | null | undefined][]) => {
    const s = pairs.filter(([, v]) => v != null && v !== '')
      .map(([k, v]) => `${k}=${Array.isArray(v) ? (v.length ? v.map(enc).join(',') : 'none') : enc(v!)}`).join('&');
    return s ? `?${s}` : '';
  };
  switch (route.view) {
    case 'repo':
      return `#/repo/${enc(route.repo)}${route.tab !== 'summary' || route.section ? `/${route.tab}` : ''}${route.section ? `/${enc(route.section)}` : ''}`;
    case 'bugs': {
      const f = route.filters || {};
      return `#/bugs${qs([
        ['repo', f.repos?.length ? f.repos : null], ['source', f.sources?.length ? f.sources : null],
        ['conf', f.confidence && !same(f.confidence, BUG_DEFAULTS.confidence) ? f.confidence : null],
        ['status', f.status && !same(f.status, BUG_DEFAULTS.status) ? f.status : null], ['q', f.query]])}`;
    }
    case 'team':
      return route.person
        ? `#/team/person/${enc(route.person)}${route.section ? `/${enc(route.section)}` : ''}`
        : route.tab === 'delivery' ? '#/team' : `#/team/${route.tab}`;
    case 'reference':
      return `#/reference${route.anchor ? `/${enc(route.anchor)}` : ''}`;
    default: {
      const f = route.filters || {};
      return `#/${qs([['tier', f.tiers?.length ? f.tiers : null], ['q', f.query], ['layout', f.layout === 'table' ? 'table' : null]])}`;
    }
  }
}

/** Sends an old link (bugrisk.html, #/contributors, ...) to its new address. Returns true if it did. */
export function redirectLegacy(): boolean {
  const legacy = fromLegacy(location.href);
  if (!legacy) return false;
  history.replaceState(null, '', `${location.pathname.replace(/bugrisk\.html$/, '')}${format(legacy)}`);
  return true;
}

export function go(route: Route) {
  const h = format(route);
  if (location.hash === h) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = h;
}

// Updates the address bar for a filter or scroll position the view already shows, without re-rendering.
export function replace(route: Route) {
  history.replaceState(null, '', format(route));
}
