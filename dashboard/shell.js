// App shell: the sidebar, repository search, breadcrumbs and the page area.
// It loads the data once, then shows whichever view the URL names.
'use strict';

/**
 * @typedef {{ name: string, tier: string, grade: Grade }} RepoMatch
 * @typedef {{ label: string, route: Route }} Crumb
 * @typedef {{ active: ViewName, crumbs: Crumb[], bugCount: number, lastAudit: string }} NavState
 * @typedef {{ title: string, crumbs: Crumb[], html: string, mount?: (root: HTMLElement, go: (r: Route) => void) => void }} ViewOutput
 */

const Shell = (() => {
  const VIEWS = { portfolio: PortfolioView, repo: RepoView, bugs: BugsView, team: TeamView, reference: ReferenceView };
  const app = document.getElementById('app');
  let data = null;
  let index = [];
  let first = true;

  /** @returns {RepoMatch[]} */
  function search(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return index
      .map((r) => ({ r, at: r.name.toLowerCase().indexOf(q) }))
      .filter((x) => x.at >= 0)
      .sort((a, b) => a.at - b.at || a.r.name.localeCompare(b.r.name))
      .slice(0, 8)
      .map((x) => x.r);
  }

  /** @returns {NavState} */
  function navState(route, out) {
    const open = (data.bugrisk?.leads || []).filter((l) => ['high', 'medium'].includes(l.confidence) && !['not_a_bug', 'fixed'].includes(l.triage)).length
      + (data.contributors?.triage?.candidates || []).filter((c) => c.linked_to_code || c.recent).length;
    return { active: route.view, crumbs: out.crumbs || [], bugCount: open, lastAudit: data.repos.map((r) => r.latest.audited_on).sort().pop() };
  }

  function paintNav(nav) {
    document.querySelectorAll('[data-nav]').forEach((a) => {
      const on = a.dataset.nav === nav.active;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    const badge = document.getElementById('bug-count');
    badge.textContent = nav.bugCount ? num(nav.bugCount) : '';
    badge.title = `${nav.bugCount} open leads to review (high and medium confidence, plus Jira candidates)`;
    document.getElementById('crumbs').innerHTML = nav.crumbs.length > 1
      ? nav.crumbs.map((c, i) => (i < nav.crumbs.length - 1 ? `<a href="${esc(Router.format(c.route))}">${esc(c.label)}</a><span aria-hidden="true">›</span>` : `<span aria-current="page">${esc(c.label)}</span>`)).join('')
      : '';
  }

  function paintFooter() {
    const warn = Object.entries(data.feeds).filter(([, s]) => !s.ok)
      .map(([name, s]) => `<li title="${esc(s.detail)}">${esc({ contributors: 'Contributor data', bugrisk: 'Likely-bug data' }[name] || name)} missing</li>`).join('');
    const audited = data.repos.map((r) => r.latest.audited_on).sort().pop();
    document.getElementById('sb-foot').innerHTML = `<div>${num(data.repos.length)} repositories</div><div>Last audit ${esc(audited || '—')}</div>${warn ? `<ul class="sb-warn">${warn}</ul>` : ''}`;
  }

  function notFound(err) {
    const what = err.error === 'unknown-repo' ? `No report for “${esc(err.repo)}”.` : err.error === 'unknown-person' ? `No profile for “${esc(err.person)}”.` : 'There’s no page at this address.';
    return { title: 'Not found', crumbs: [], html: `<header class="page-head"><h1 tabindex="-1">Not found</h1></header><p class="callout">${what} <a href="#/">Go to the portfolio</a> or search for a repository.</p>` };
  }

  function show(route) {
    setFileContext(null);
    let out = route.error ? notFound(route) : VIEWS[route.view].render(route, data);
    if (out.error) out = notFound(out);
    app.innerHTML = out.html;
    document.title = `${out.title} · Code quality`;
    paintNav(navState(route.error ? { view: null } : route, out));
    document.getElementById('sidebar').classList.remove('open');
    document.querySelector('.sb-toggle')?.setAttribute('aria-expanded', 'false');
    window.scrollTo(0, 0);
    out.mount?.(app, Router.go);
    if (!first) app.querySelector('h1')?.focus({ preventScroll: true });
    first = false;
  }

  function bindSearch() {
    const input = document.getElementById('repo-search');
    const list = document.getElementById('repo-results');
    let matches = [];
    let at = -1;
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); at = -1; input.removeAttribute('aria-activedescendant'); };
    const paint = () => {
      list.innerHTML = matches.length
        ? matches.map((m, i) => `<li role="option" id="rs-${i}" data-i="${i}" aria-selected="${i === at}">${Kit.gradeChip(m.grade)}<span>${esc(m.name)}</span><span class="note">${esc(m.tier)}</span></li>`).join('')
        : '<li class="note rs-none">No repository matches.</li>';
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      if (at >= 0) input.setAttribute('aria-activedescendant', `rs-${at}`);
    };
    const pick = (m) => { input.value = ''; close(); Router.go({ view: 'repo', repo: m.name, tab: 'summary' }); };
    input.addEventListener('input', () => { matches = search(input.value); at = matches.length ? 0 : -1; if (input.value.trim()) paint(); else close(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && matches.length) { at = (at + 1) % matches.length; paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp' && matches.length) { at = (at - 1 + matches.length) % matches.length; paint(); e.preventDefault(); }
      else if (e.key === 'Enter' && matches[at]) { pick(matches[at]); e.preventDefault(); }
      else if (e.key === 'Escape') { input.value = ''; close(); }
    });
    list.addEventListener('mousedown', (e) => { const li = e.target.closest('[data-i]'); if (li) { e.preventDefault(); pick(matches[Number(li.dataset.i)]); } });
    input.addEventListener('blur', () => setTimeout(close, 100));
    document.addEventListener('keydown', (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.target.closest('input, textarea, select, [contenteditable]')) return;
      e.preventDefault();
      document.getElementById('sidebar').classList.add('open');
      input.focus();
    });
  }

  function bindMenu() {
    const btn = document.querySelector('.sb-toggle');
    btn.addEventListener('click', () => {
      const open = document.getElementById('sidebar').classList.toggle('open');
      btn.setAttribute('aria-expanded', String(open));
    });
  }

  async function start() {
    initTips();
    bindMenu();
    try {
      data = await Store.load();
    } catch (e) {
      app.innerHTML = `<header class="page-head"><h1>Couldn’t load the reports</h1></header><p class="callout">${esc(e.message)}. Start the dashboard with <code>bin/dashboard</code>.</p>`;
      return;
    }
    index = data.repos.map((r) => { const rc = reportCard(r.latest); return { name: r.name, tier: r.tier, grade: rc.gpa == null ? null : rc.overall }; })
      .sort((a, b) => a.name.localeCompare(b.name));
    paintFooter();
    bindSearch();
    Router.onChange((route) => show(route.error ? route : Router.parse(location.hash, data)));
    const legacy = Router.fromLegacy(location.href);
    if (legacy) history.replaceState(null, '', Router.format(legacy));
    show(Router.parse(location.hash, data));
  }

  return { start, search };
})();

Shell.start();
