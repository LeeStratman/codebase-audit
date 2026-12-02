// Portfolio view: the health of every repository at a glance, what needs
// attention, what changed since the last audit, and the full list.
'use strict';

/**
 * @typedef {{ gpaDelta: number, direction: 'up'|'down'|'steady', since: string }} GradeChange
 * @typedef {{ kind: 'secrets'|'critical-deps'|'grade-drop'|'failing-grade'|'high-bugs', text: string, route: Route }} AttentionReason
 * @typedef {{ name: string, tier: string, overall: Grade, gpa: number|null, categories: Record<string, Grade>, change: GradeChange|null, attention: AttentionReason[] }} RepoHealth
 * @typedef {{ repo: string, change: GradeChange, driver: string }} Mover
 */

const PortfolioView = (() => {
  const STEADY = 0.15;
  const LIVE = new Set(['performance', 'accessibility']);
  const KIND = {
    secrets: { rank: 0, severity: 'fix-now' },
    'critical-deps': { rank: 1, severity: 'fix-now' },
    'failing-grade': { rank: 2, severity: 'fix-soon' },
    'high-bugs': { rank: 3, severity: 'fix-soon' },
    'grade-drop': { rank: 4, severity: 'improve' },
  };
  const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
  const monthLabel = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  const targetOf = (name) => DATA.targets.find((x) => x.target === name);

  function openHighLeads(data) {
    const out = {};
    for (const l of data.bugrisk?.leads || []) {
      if (l.confidence === 'high' && !['not_a_bug', 'fixed'].includes(l.triage)) out[l.target] = (out[l.target] || 0) + 1;
    }
    return out;
  }

  function reasons(r, rc, change, highLeads) {
    const s = r.latest;
    const code = (section) => ({ view: 'repo', repo: r.name, tab: 'code', section });
    const out = [];
    const secrets = metric('secrets')(s);
    if (secrets > 0) out.push({ kind: 'secrets', text: `${plural(secrets, 'secret')} in the current code`, route: code('secrets') });
    const npm = metric('npm')(s);
    if (npm > 0) out.push({ kind: 'critical-deps', text: `${plural(npm, 'critical or high npm advisory', 'critical or high npm advisories')}`, route: code('dependencies') });
    const libs = metric('libs')(s);
    if (libs > 0) out.push({ kind: 'critical-deps', text: `${plural(libs, 'copied-in library', 'copied-in libraries')} with known advisories`, route: code('vendored_libs') });
    const security = rc.cats.find((c) => c.id === 'security');
    if (rc.overall === 'F') out.push({ kind: 'failing-grade', text: 'Overall grade F', route: { view: 'repo', repo: r.name, tab: 'summary' } });
    else if (security?.letter === 'F' && !out.length) out.push({ kind: 'failing-grade', text: 'Security grade F', route: code('security') });
    if (highLeads[r.name]) out.push({ kind: 'high-bugs', text: `${plural(highLeads[r.name], 'high-confidence likely bug')}`, route: { view: 'bugs', filters: { repos: [r.name], sources: ['likely'], confidence: ['high'], status: ['open'] } } });
    if (change?.direction === 'down') out.push({ kind: 'grade-drop', text: `Code grade down ${Math.abs(change.gpaDelta).toFixed(2)} since ${monthLabel(change.since)}`, route: { view: 'repo', repo: r.name, tab: 'history' } });
    return out.sort((a, b) => KIND[a.kind].rank - KIND[b.kind].rank);
  }

  /** @returns {RepoHealth[]} */
  function health(data) {
    const highLeads = openHighLeads(data);
    return data.repos.map((r) => {
      const rc = reportCard(r.latest);
      const sm = Trend.summary(targetOf(r.name));
      const change = sm.delta == null ? null : { gpaDelta: sm.delta, direction: sm.delta >= STEADY ? 'up' : sm.delta <= -STEADY ? 'down' : 'steady', since: sm.base.date };
      return {
        name: r.name,
        tier: r.tier,
        overall: rc.gpa == null ? null : rc.overall,
        gpa: rc.gpa,
        categories: Object.fromEntries(rc.cats.map((c) => [c.id, c.pts == null ? null : c.letter])),
        change,
        attention: r.tier === 'archived' ? [] : reasons(r, rc, change, highLeads),
      };
    });
  }

  /** The repositories whose code grade moved most, with the category that moved most. @returns {Mover[]} */
  function movers(rows, limit) {
    return rows.filter((r) => r.change && r.change.direction !== 'steady' && r.tier !== 'archived')
      .sort((a, b) => Math.abs(b.change.gpaDelta) - Math.abs(a.change.gpaDelta))
      .slice(0, limit)
      .map((r) => {
        const sm = Trend.summary(targetOf(r.name));
        const moved = sm.last.rc.cats
          .filter((c) => !LIVE.has(c.id) && c.pts != null)
          .map((c) => ({ id: c.id, d: c.pts - (sm.base.rc.cats.find((b) => b.id === c.id)?.pts ?? c.pts) }))
          .sort((a, b) => (r.change.gpaDelta > 0 ? b.d - a.d : a.d - b.d))[0];
        return { repo: r.name, change: r.change, driver: moved && moved.d ? moved.id : null };
      });
  }

  // ---- rendering ----------------------------------------------------------

  const catLabel = (id) => CATEGORIES.find((c) => c.id === id)?.label || id;

  function attentionCard(rows) {
    const list = rows.filter((r) => r.attention.length)
      .sort((a, b) => KIND[a.attention[0].kind].rank - KIND[b.attention[0].kind].rank || b.attention.length - a.attention.length || (a.gpa ?? 9) - (b.gpa ?? 9));
    const findings = list.map((r) => ({
      id: r.name,
      severity: KIND[r.attention[0].kind].severity,
      title: r.name,
      where: r.tier,
      route: { view: 'repo', repo: r.name, tab: 'summary' },
      bodyHtml: `<ul class="reasons">${r.attention.map((a) => `<li><a href="${esc(Router.format(a.route))}">${esc(a.text)}</a></li>`).join('')}</ul>`,
    }));
    return `<section class="card attn-card"><h2>Needs attention <span class="note">${list.length} of ${rows.length} in use</span></h2>
      <p class="card-lead">Security exposures first, then failing grades, likely bugs and falling grades. Archived repositories are left out.</p>
      ${list.length ? Kit.findingsList(findings, { limit: 6 }) : '<p class="note">Nothing urgent across the repositories in use.</p>'}
    </section>`;
  }

  function moversCard(rows) {
    const ms = movers(rows, 10);
    const side = (dir, title, empty) => {
      const list = ms.filter((m) => m.change.direction === dir).slice(0, 5);
      return `<div class="mv-col"><h3>${title}</h3>${list.length ? `<ul class="mv-list">${list.map((m) => {
        const r = rows.find((x) => x.name === m.repo);
        return `<li><a href="${esc(Router.format({ view: 'repo', repo: m.repo, tab: 'history' }))}">${esc(m.repo)}</a>
          <span class="mv-delta ${dir === 'up' ? 'good' : 'bad'}">${dir === 'up' ? '▲' : '▼'} ${Math.abs(m.change.gpaDelta).toFixed(2)}</span>
          ${Kit.gradeChip(r.overall, { label: 'now' })}
          <div class="note">${m.driver ? `mostly ${esc(catLabel(m.driver).toLowerCase())}, ` : ''}since ${esc(monthLabel(m.change.since))}</div></li>`;
      }).join('')}</ul>` : `<p class="note">${empty}</p>`}</div>`;
    };
    return `<section class="card"><h2>What changed</h2>
      <p class="card-lead">Code grade now compared with about a year ago (or the oldest snapshot).</p>
      <div class="mv-grid">${side('up', 'Getting better', 'None moved up.')}${side('down', 'Getting worse', 'None moved down.')}</div>
      ${ms.length ? '' : '<p class="note">Run <code>bin/trend</code> to add past quarters.</p>'}
    </section>`;
  }

  function summaryTiles(rows, data) {
    const inUse = rows.filter((r) => r.tier !== 'archived');
    const graded = inUse.filter((r) => r.gpa != null);
    const avg = graded.length ? graded.reduce((a, r) => a + r.gpa, 0) / graded.length : null;
    const attention = inUse.filter((r) => r.attention.length).length;
    const up = inUse.filter((r) => r.change?.direction === 'up').length;
    const down = inUse.filter((r) => r.change?.direction === 'down').length;
    const leads = data.bugrisk ? data.bugrisk.leads.filter((l) => l.confidence === 'high' && !['not_a_bug', 'fixed'].includes(l.triage)).length : null;
    const grades = ['A', 'B', 'C', 'D', 'F'].map((g) => [g, graded.filter((r) => r.overall === g).length]);
    return `<div class="tiles mtiles">
      ${Kit.metricTile({ label: 'Repositories in use', metric: { id: 'repos', value: inUse.length, band: 'na' }, meaning: `${rows.length - inUse.length} archived, shown for reference` })}
      <div class="mtile band-${gradeCls(gpaLetter(avg))}">
        <div class="mt-label">Average grade</div>
        <div class="mt-row"><span class="mt-value">${gpaLetter(avg)}</span><span class="note">GPA ${avg == null ? '—' : avg.toFixed(2)}</span></div>
        <div class="grade-dist" role="img" aria-label="${esc(grades.map(([g, n]) => `${n} ${g}`).join(', '))}">${grades.map(([g, n]) => (n ? `<span class="g-${g}" style="flex:${n}" title="${n} graded ${g}">${n > 1 ? `${g} ${n}` : g}</span>` : '')).join('')}</div>
      </div>
      ${Kit.metricTile({ label: 'Need attention', metric: { id: 'attention', value: attention, band: attention ? 'bad' : 'good' }, meaning: 'security exposures, failing grades, likely bugs or falling grades' })}
      ${Kit.metricTile({ label: 'Getting better / worse', metric: { id: 'moves', value: null, band: 'na' }, meaning: 'code grade over about a year' }).replace('<span class="mt-value">—</span>', `<span class="mt-value"><span class="good">▲ ${up}</span> <span class="bad">▼ ${down}</span></span>`)}
      ${leads == null ? '' : `<a class="tile-link" href="${esc(Router.format({ view: 'bugs', filters: { sources: ['likely'], confidence: ['high'], status: ['open'] } }))}">${Kit.metricTile({ label: 'Likely bugs, high confidence', metric: { id: 'leads', value: leads, band: leads ? 'warn' : 'good' }, meaning: 'open leads to check → Bugs' })}</a>`}
    </div>`;
  }

  function filterRows(rows, f) {
    const q = (f.query || '').toLowerCase();
    return rows.filter((r) => (!f.tiers?.length || f.tiers.includes(r.tier)) && (!q || r.name.toLowerCase().includes(q)));
  }

  function listBody(rows, f) {
    if (f.layout === 'table') {
      view.tiers = f.tiers || [];
      view.q = f.query || '';
      return `<div class="table-wrap" id="scorecard">${scorecardTable()}</div>
        <div class="legend"><span><span class="swatch good"></span>good</span><span><span class="swatch warn"></span>watch</span><span><span class="swatch bad"></span>act</span>
          <span>— not applicable or skipped. Click a column to sort; hover a heading for what it measures.</span></div>`;
    }
    return `${Kit.healthHeatmap(filterRows(rows, f), CATEGORIES.map((c) => c.id))}
      <div class="legend"><span>${['A', 'B', 'C', 'D', 'F'].map((g) => `<span class="hm-cell g-${g} hm-key">${g}</span>`).join('')} A meets the target, F is far from it</span>
        <span>Click a grade to see the measures behind it, or <b>?</b> for what a column means.</span></div>`;
  }

  function render(route, data) {
    const rows = health(data);
    const f = route.filters || {};
    const tiers = TIER_ORDER.filter((t) => rows.some((r) => r.tier === t));
    const latestAudit = data.repos.map((r) => r.latest.audited_on).sort().pop();
    return {
      title: 'Portfolio',
      crumbs: [],
      html: `
        <header class="page-head"><h1 tabindex="-1">Portfolio</h1>
          <p class="sub">The latest audit of every repository, last run ${esc(latestAudit || '—')}. Start with what needs attention; every grade opens the measures behind it.</p></header>
        ${summaryTiles(rows, data)}
        <div class="grid two">${attentionCard(rows.filter((r) => r.tier !== 'archived'))}${moversCard(rows)}</div>
        <section class="list-section">
          <div class="list-head"><h2>All repositories</h2>
            <div class="seg" role="group" aria-label="Show">
              <button type="button" data-layout="heatmap" class="${f.layout !== 'table' ? 'on' : ''}" aria-pressed="${f.layout !== 'table'}">Grades</button>
              <button type="button" data-layout="table" class="${f.layout === 'table' ? 'on' : ''}" aria-pressed="${f.layout === 'table'}">Raw numbers</button>
            </div></div>
          <div class="toolbar">
            <button class="chip" data-tier="" aria-pressed="${!f.tiers?.length}">All tiers</button>
            ${tiers.map((t) => `<button class="chip" data-tier="${esc(t)}" aria-pressed="${!!f.tiers?.includes(t)}">${esc(t)}</button>`).join('')}
            <input class="search" type="search" placeholder="Filter repositories" value="${esc(f.query || '')}" aria-label="Filter repositories">
          </div>
          <div id="repo-list">${listBody(rows, f)}</div>
        </section>`,
      mount(root, go) {
        let state = { ...f };
        const redraw = () => {
          Router.replace({ view: 'portfolio', filters: state });
          root.querySelector('#repo-list').innerHTML = listBody(rows, state);
          if (state.layout === 'table') bindSort();
        };
        if (state.layout === 'table') bindSort();
        root.querySelectorAll('[data-tier]').forEach((b) => b.addEventListener('click', () => {
          const t = b.dataset.tier;
          const cur = new Set(state.tiers || []);
          if (!t) cur.clear(); else if (cur.has(t)) cur.delete(t); else cur.add(t);
          state = { ...state, tiers: [...cur] };
          root.querySelectorAll('[data-tier]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.tier ? cur.has(x.dataset.tier) : !cur.size)));
          redraw();
        }));
        root.querySelector('.search').addEventListener('input', (e) => { state = { ...state, query: e.target.value || undefined }; redraw(); });
        root.querySelectorAll('[data-layout]').forEach((b) => b.addEventListener('click', () => {
          state = { ...state, layout: b.dataset.layout };
          root.querySelectorAll('[data-layout]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
          redraw();
        }));
      },
    };
  }

  return { render, health, movers };
})();
