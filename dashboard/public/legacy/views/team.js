// Team view: how the team delivers and who knows what. Delivery (DORA and the
// release log), contributor profiles, the side-by-side comparison and
// knowledge risk. The page bodies come from app.js and compare.js.
'use strict';

const TeamView = (() => {
  const TABS = [
    ['delivery', 'Delivery'],
    ['contributors', 'Contributors'],
    ['compare', 'Compare'],
    ['knowledge', 'Knowledge risk'],
  ];
  const CALLOUT = '<div class="callout">Team figures are for everyone. Profiles and comparisons are evidence for a conversation, not a verdict: each measure is a narrow slice of the work.</div>';

  function knowledgeTab(data) {
    const t = data.contributors.team;
    const repos = data.repos
      .filter((r) => !['archived', 'dormant'].includes(r.tier))
      .map((r) => ({ r, w: step(r.latest, 'git_health')?.window_stats }))
      .filter(({ w }) => w?.commits > 0)
      .sort((a, b) => (a.w.bus_factor_lines ?? 9) - (b.w.bus_factor_lines ?? 9) || (b.w.top_author_commit_share_pct ?? 0) - (a.w.top_author_commit_share_pct ?? 0));
    const ones = repos.filter(({ w }) => w.bus_factor_lines === 1);
    const people = data.contributors.people.filter((p) => (p.knowledge_areas || []).length);
    return `
      <div class="tiles mtiles">
        ${Kit.metricTile({ label: 'Repositories one person carries', metric: { id: 'bus', value: ones.length, band: ones.length ? 'warn' : 'good' }, meaning: `of ${repos.length} with commits in the last year` })}
        ${Kit.metricTile({ label: 'Areas only one person knows', metric: { id: 'areas', value: t.single_owner_areas.length, band: t.single_owner_areas.length ? 'warn' : 'good' }, meaning: '80%+ of changes in 24 months from one person' })}
        ${Kit.metricTile({ label: 'People who are a go-to somewhere', metric: { id: 'gotos', value: people.length, band: 'na' }, meaning: '40%+ of a folder’s changes' })}
      </div>
      <div class="grid">
        <section class="card"><h2>Repositories by how many people carry them</h2>
          <p class="card-lead">Bus factor: the fewest people who wrote half the changed lines in the last year. 1 means one person’s absence stalls the repository.</p>
          ${table(['Repository', 'Bus factor', 'Top author’s share', 'Commits (12 mo)'], repos.map(({ r, w }) => [
            `<a href="${esc(Router.format({ view: 'repo', repo: r.name, tab: 'people' }))}">${esc(r.name)}</a>`,
            `<span class="badge ${w.bus_factor_lines === 1 ? 'warn' : w.bus_factor_lines >= 3 ? 'good' : 'info'}">${num(w.bus_factor_lines)}</span>`,
            pct(w.top_author_commit_share_pct), num(w.commits)]), { empty: 'No repository had commits in the last year.' })}
        </section>
        <section class="card"><h2>Areas only one person knows</h2>
          <p class="card-lead">A team risk, not a score. Pair on these or write them down.</p>
          ${table(['Area', 'One person’s share', 'Lines changed (24 mo)'], t.single_owner_areas.map((a) => [`<span class="mono">${esc(a.area)}</span>`, pct(a.person_share_pct), num(a.lines)]), { empty: 'None.' })}
        </section>
      </div>`;
  }

  function personRender(route, data) {
    const p = data.contributors.people.find((x) => x.name === route.person);
    if (!p) return { error: 'unknown-person', person: route.person };
    return {
      title: p.name,
      crumbs: [{ label: 'Team', route: { view: 'team', tab: 'delivery' } }, { label: 'Contributors', route: { view: 'team', tab: 'contributors' } }, { label: p.name, route }],
      html: `<header class="page-head"><h1 tabindex="-1">${esc(p.name)}</h1>
          <p class="sub">${esc(p.status)} · first commit ${esc(p.first_commit || '—')} · latest ${esc(p.last_commit || '—')}</p></header>
        ${personPage(p)}`,
      mount() { wireCharts(); bindContributions(p); },
    };
  }

  function render(route, data) {
    if (!data.contributors) {
      return { title: 'Team', crumbs: [], html: '<header class="page-head"><h1 tabindex="-1">Team</h1></header><p class="callout">No contributor data yet. Run <code>bin/contributors run</code>, then refresh.</p>' };
    }
    if (route.person) return personRender(route, data);
    const body = {
      delivery: () => releasesPage(),
      contributors: () => teamPage(),
      compare: () => Compare.page(data.contributors),
      knowledge: () => knowledgeTab(data),
    }[route.tab]();
    const label = TABS.find(([id]) => id === route.tab)[1];
    return {
      title: `${label} · Team`,
      crumbs: [{ label: 'Team', route: { view: 'team', tab: 'delivery' } }, { label, route }],
      html: `<header class="page-head"><h1 tabindex="-1">Team</h1>
          <p class="sub">How the team ships, who works where, and where knowledge sits with one person.</p></header>
        <nav class="tabs" aria-label="Team sections">${TABS.map(([id, l]) => `<a href="${esc(Router.format({ view: 'team', tab: id }))}"${id === route.tab ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
        ${route.tab === 'compare' ? '' : CALLOUT}
        <div class="tab-body">${body}</div>`,
      mount() {
        if (route.tab === 'compare') Compare.bind();
      },
    };
  }

  return { render };
})();

// Reference: how every number is measured, and what it can't tell you.
const ReferenceView = (() => {
  function render(route) {
    return {
      title: 'Reference',
      crumbs: [],
      html: `<header class="page-head"><h1 tabindex="-1">Reference</h1></header>${Methodology.page()}`,
      mount(root) {
        if (!route.anchor) return;
        const el = root.querySelector(`#${CSS.escape(route.anchor)}`) || root.querySelector(`#about-${CSS.escape(route.anchor)}`);
        if (el) el.scrollIntoView({ block: 'start' });
      },
    };
  }
  return { render };
})();
