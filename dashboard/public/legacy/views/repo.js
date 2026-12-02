// Repository view: everything about one repository, split into tabs.
// Summary answers "how is it and what do I do first"; the other tabs hold the
// tool detail, the live site, the people and the history. The card renderers
// themselves live in app.js and the sibling modules.
'use strict';

/**
 * @typedef {{ id: RepoTab, label: string, available: boolean, unavailableReason?: string, sections: SectionRef[] }} RepoTabSpec
 */

const RepoView = (() => {
  const jsLintCard = (r) => `<div class="tiles">${tile('Findings', num(r.findings), `${num(r.files)} files`)}${tile('Per 1,000 lines', r.per_kloc == null ? '—' : num(r.per_kloc, 1), 'JS/TS')}${tile('Security findings', r.security_findings == null ? '—' : num(r.security_findings), r.security_findings == null ? 'not measured in this run' : 'eslint-plugin-security', r.security_findings ? 'warn' : r.security_findings === 0 ? 'good' : '')}${tile('Files not parsed', num(r.files_not_parsed), '', r.files_not_parsed ? 'warn' : '')}</div>${table(['Rule', 'Findings'], (r.top_rules || []).map((x) => [`<span class="mono">${esc(x.rule)}</span>`, num(x.count)]))}`;

  const typecheckCard = (r) => `<div class="tiles">${tile('Type errors', num(r.errors), `${num(r.files_checked)} files checked`, r.errors ? 'warn' : 'good')}${tile('Per 1,000 lines', r.per_kloc == null ? '—' : num(r.per_kloc, 1), 'TypeScript')}${tile('Unresolved', num(r.unresolved), 'missing modules or types; not graded', r.unresolved ? 'warn' : '')}</div>
    <p class="note">${esc(r.tool)}${r.node_modules_linked ? '' : '. No node_modules in the checkout, so imported packages’ types were missing'}.</p>
    ${(r.config_errors || []).length ? `<p class="note">tsconfig: ${r.config_errors.map(esc).join('<br>')}</p>` : ''}
    ${table(['File', 'Errors'], (r.top_files || []).map((f) => [path(f.file), num(f.errors)]), { text: [0], empty: 'No type errors.' })}
    ${(r.top_codes || []).length ? table(['Error', 'Count'], r.top_codes.map((x) => [`<span class="mono">${esc(x.code)}</span>`, num(x.count)])) : ''}`;

  // The Code tab, grouped by report-card category so a grade leads straight to its evidence.
  // [step, title, renderer(r, s), wide]
  const CODE_GROUPS = [
    { id: 'security', steps: [['secrets', 'Secrets in git history', secretsCard, true], ['semgrep', 'Semgrep findings', semgrepCard, true], ['webroot', 'Reachable from the web', webrootCard, true], ['slim', 'Slim', slimCard, true], ['dependencies', 'Dependencies', dependenciesCard], ['vendored_libs', 'Copied-in libraries', vendoredCard]] },
    { id: 'correctness', steps: [['phpstan', 'PHP static analysis (PHPStan)', phpstanCard], ['js_lint', 'JavaScript lint', jsLintCard], ['typecheck', 'TypeScript type check (tsc)', typecheckCard]] },
    { id: 'maintainability', steps: [['complexity', 'Complexity', complexityCard, true], ['duplication', 'Duplication', duplicationCard, true], ['smells', 'Code smells', (r) => Smells.card(r), true], ['comments', 'Comments', (r) => Comments.card(r), true], ['phpmetrics', 'Maintainability (phpmetrics)', phpmetricsCard, true], ['architecture', 'Architecture', architectureCard, true], ['mmi', 'Modularity Maturity Index', mmiCard, true], ['design', 'Code organisation', designCard, true]] },
    { id: 'standards', steps: [['phpcs', 'PHP coding standards (PHPCS)', phpcsCard, true]] },
    { id: 'testing', steps: [['tests', 'Tests', testsCard, true]] },
    { id: 'delivery', steps: [['practices', 'Delivery and practices', practicesCard, true], ['guidance', 'AI steering and docs', guidanceCard, true]] },
    { id: 'size', label: 'Size', what: 'How much code there is, for context. Not graded.', steps: [['size', 'Size', sizeCard, true]] },
  ];
  const LIVE_STEPS = [['web', 'Performance and accessibility (Lighthouse)', webCard, true], ['a11y', 'Accessibility crawl', a11yCard, true]];

  const targetOf = (name) => DATA.targets.find((x) => x.target === name);
  const ran = (s, name) => s.results?.[name] && (!s.results[name].status || s.results[name].status === 'ok');

  /** Where a category's evidence lives. @returns {Route} */
  function categoryRoute(repo, categoryId) {
    if (categoryId === 'performance' || categoryId === 'accessibility') return { view: 'repo', repo, tab: 'live' };
    if (categoryId === 'team') return { view: 'repo', repo, tab: 'people' };
    return { view: 'repo', repo, tab: 'code', section: categoryId };
  }

  /** @returns {RepoTabSpec[]} */
  function tabs(repo, data) {
    const s = repo.latest;
    const groups = CODE_GROUPS.map((g) => ({ id: g.id, label: g.label || CATEGORIES.find((c) => c.id === g.id).label }));
    const live = LIVE_STEPS.some(([n]) => ran(s, n));
    const webReason = s.results?.web?.reason;
    const people = !!data.contributors?.projects?.[repo.name] || ran(s, 'git_health');
    return [
      { id: 'summary', label: 'Summary', available: true, sections: [] },
      { id: 'code', label: 'Code', available: true, sections: groups },
      { id: 'live', label: 'Live site', available: live, unavailableReason: webReason || 'No live-site URLs are set for this repository in targets.json.', sections: [] },
      { id: 'people', label: 'People & releases', available: people, unavailableReason: 'No contributor data yet. Run bin/contributors run.', sections: [] },
      { id: 'history', label: 'History', available: true, sections: [] },
    ];
  }

  // ---- tabs ---------------------------------------------------------------

  function worstMeasure(c) {
    const graded = c.measures.filter((m) => m.pts != null);
    if (!graded.length) return c.notGraded || 'Not measured in this audit.';
    const w = graded.slice().sort((a, b) => a.pts - b.pts)[0];
    if (w.pts === 4) return 'Every measure meets its target.';
    return `${w.label}: ${w.fmt(w.value)} (A needs ${target(w)})`;
  }

  function summaryTab(repo, data) {
    const s = repo.latest;
    const t = targetOf(repo.name);
    const rc = reportCard(s);
    const graded = rc.cats.filter((c) => c.pts != null);
    const best = graded.slice().sort((a, b) => b.pts - a.pts)[0];
    const worst = graded.slice().sort((a, b) => a.pts - b.pts)[0];
    const pts = Trend.points(t).filter((p) => p.code != null);
    const sm = Trend.summary(t);
    const leads = (data.bugrisk?.leads || []).filter((l) => l.target === repo.name && !['not_a_bug', 'fixed'].includes(l.triage));
    const high = leads.filter((l) => l.confidence === 'high').length;
    const medium = leads.filter((l) => l.confidence === 'medium').length;
    const prev = repo.previous;
    const tileFor = (id, label, meaning) => {
      const m = METRICS.find((x) => x.id === id);
      const v = m.get(s);
      return Kit.metricTile({ label, metric: { id, value: v ?? null, band: v == null || !m.band ? 'na' : m.band(v), previous: prev ? m.get(prev) ?? null : null }, meaning });
    };
    return `
      <div class="grid sum-grid">
        <section class="card grade-card">
          <div class="gc-head">${Kit.gradeChip(rc.overall, { size: 'xl', metric: 'overall', gpa: rc.gpa, label: 'Overall' })}
            <div><h2>Overall grade ${rc.overall}</h2>
            <p class="card-lead">${rc.gpa == null ? 'Not enough measured to grade.' : `GPA ${rc.gpa.toFixed(2)} of 4.`}${best && worst && best !== worst ? ` Strongest in ${esc(best.label.toLowerCase())} (${best.letter}), weakest in ${esc(worst.label.toLowerCase())} (${worst.letter}).` : ''}</p></div></div>
          <ul class="cat-list">${rc.cats.map((c) => `<li>
            ${Kit.gradeChip(c.pts == null ? null : c.letter, { metric: c.id, label: c.label })}
            <div class="cat-main"><a href="${esc(Router.format(categoryRoute(repo.name, c.id)))}"><b>${esc(c.label)}</b></a>${c.capped ? ` <span class="badge warn" title="${esc(`Held down by: ${c.cappedBy}`)}">capped</span>` : ''}
              <div class="note">${esc(worstMeasure(c))}</div></div></li>`).join('')}</ul>
        </section>
        <div class="side-stack">
          <div class="tiles mtiles stack">
            ${Kit.metricTile({ label: 'Code grade over time', metric: { id: 'trend', value: sm.last ? sm.last.code : null, band: sm.delta == null ? 'na' : sm.delta >= 0.15 ? 'good' : sm.delta <= -0.15 ? 'bad' : 'na', previous: sm.base ? sm.base.code : null }, series: pts.map((p) => p.code), meaning: sm.base ? `GPA, compared with ${new Date(`${sm.base.date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}` : 'Only one audit so far' })}
            ${data.bugrisk ? `<a class="tile-link" href="${esc(Router.format({ view: 'bugs', filters: { repos: [repo.name], sources: ['likely'], confidence: ['high', 'medium'], status: ['open'] } }))}">${Kit.metricTile({ label: 'Likely bugs to check', metric: { id: 'leads', value: high + medium, band: high ? 'bad' : medium ? 'warn' : 'good' }, meaning: `${high} high, ${medium} medium confidence → Bugs` })}</a>` : ''}
            ${tileFor('secrets', 'Secrets in current code', 'each one should be rotated')}
            ${tileFor('sloc', 'Production lines of code', 'size, for context')}
          </div>
          <p class="note"><a href="${esc(Router.format({ view: 'repo', repo: repo.name, tab: 'history' }))}">Full history →</a></p>
        </div>
      </div>
      <div class="grid">
        ${FixFirst.section(s)}
        ${s.results?.narrative ? card(s, 'narrative', 'Plain-language review', narrativeCard, true) : ''}
      </div>
      <details class="rc-details"><summary>Every measure behind the grade, with its target</summary>${repoReportCard(s)}</details>`;
  }

  function stepCards(s, steps) {
    // The MMI and Slim cards only for apps they apply to.
    const applies = (name) => s.results?.[name] && s.results[name].status !== 'skipped';
    return steps.filter(([name]) => (name !== 'mmi' && name !== 'slim') || applies(name))
      .map(([name, title, fn, wide]) => card(s, name, title, (r) => fn(r, s), wide)).join('');
  }

  function codeTab(repo, spec) {
    const s = repo.latest;
    const rc = reportCard(s);
    return `<div class="with-index">
      ${Kit.sectionIndex(spec.sections)}
      <div class="index-body">${CODE_GROUPS.map((g) => {
        const c = rc.cats.find((x) => x.id === g.id);
        const label = g.label || c.label;
        return `<section class="code-group" id="grp-${g.id}">
          <div class="group-head">${c ? Kit.gradeChip(c.pts == null ? null : c.letter, { metric: c.id, label }) : ''}<div><h2>${esc(label)}</h2><p class="note">${esc(g.what || c.what)}</p></div></div>
          <div class="grid">${stepCards(s, g.steps)}</div></section>`;
      }).join('')}</div></div>`;
  }

  function liveTab(repo) {
    const s = repo.latest;
    const rc = reportCard(s);
    const chips = ['performance', 'accessibility'].map((id) => { const c = rc.cats.find((x) => x.id === id); return `<span class="chip-grade">${Kit.gradeChip(c.pts == null ? null : c.letter, { metric: id, label: c.label })} ${esc(c.label)}</span>`; }).join('');
    return `<div class="callout">These numbers come from the site as it is deployed today, not from the commit the code checks audited (code as of ${esc(s.commit_date)}).</div>
      <div class="chip-row">${chips}</div>
      <div class="grid">${stepCards(s, LIVE_STEPS)}</div>`;
  }

  function peopleTab(repo) {
    const s = repo.latest;
    return `${projectSection(repo.name)}
      <h2 class="section">Commit health</h2>
      <div class="grid">${card(s, 'git_health', 'Commit health', gitCard, true)}</div>`;
  }

  function historyTab(repo) {
    const t = targetOf(repo.name);
    const s = repo.latest;
    return `<div class="grid">${Trend.section(t)}
      <section class="card wide" id="sec-runs"><h2>Audit runs</h2>${table(['Run', 'Code as of', 'Audited'], t.runs.slice().reverse().map((r) => [`<span class="mono">${esc(r.run)}</span>`, esc(r.commit_date), esc(r.audited_on)]))}
        <p class="note">Tools: ${esc(Object.entries(s.tools || {}).map(([k, v]) => `${k} ${(String(v).match(/v?\d+\.\d+(\.\d+)?/) || [v])[0]}`).join(' · '))}</p></section></div>`;
  }

  // ---- page ---------------------------------------------------------------

  function render(route, data) {
    const repo = data.repos.find((r) => r.name === route.repo);
    if (!repo) return { error: 'unknown-repo', repo: route.repo };
    const s = repo.latest;
    setFileContext({ target: repo.name, run: s.run });
    const specs = tabs(repo, data);
    const spec = specs.find((t) => t.id === route.tab);
    const active = spec.available ? spec : specs[0];
    const rc = reportCard(s);
    const body = { summary: summaryTab, code: codeTab, live: liveTab, people: peopleTab, history: historyTab }[active.id](repo, active.id === 'summary' ? data : active);
    return {
      title: repo.name,
      crumbs: [{ label: 'Portfolio', route: { view: 'portfolio', filters: {} } }, { label: repo.name, route: { view: 'repo', repo: repo.name, tab: 'summary' } }],
      html: `
        <header class="page-head repo-head">
          <div class="repo-title">${Kit.gradeChip(rc.overall, { size: 'lg', gpa: rc.gpa, label: 'Overall' })}
            <div><h1 tabindex="-1">${esc(repo.name)}</h1>
            <p class="sub"><span class="tier-pill">${esc(repo.tier)}</span> <span class="mono">${esc(s.ref)}</span> at <span class="mono">${esc((s.sha || '').slice(0, 8))}</span> · code as of ${esc(s.commit_date)} · audited ${esc(s.audited_on)}</p></div></div>
          ${(s.paths || []).length ? `<p class="note">Paths audited: <span class="mono">${esc(s.paths.join(', '))}</span></p>` : ''}
        </header>
        <nav class="tabs" aria-label="${esc(repo.name)} sections">${specs.map((t) => (t.available
          ? `<a href="${esc(Router.format({ view: 'repo', repo: repo.name, tab: t.id }))}"${t.id === active.id ? ' aria-current="page"' : ''}>${esc(t.label)}</a>`
          : `<span class="tab-off" title="${esc(t.unavailableReason)}" aria-disabled="true">${esc(t.label)}</span>`)).join('')}</nav>
        ${spec.available ? '' : `<p class="callout">${esc(spec.label)} isn’t available: ${esc(spec.unavailableReason)}</p>`}
        <div class="tab-body">${body}</div>`,
      mount(root) {
        FixFirst.bind();
        Trend.bind();
        Ownership.bind();
        const jump = (id) => {
          const el = root.querySelector(`#grp-${CSS.escape(id)}`) || root.querySelector(`#sec-${CSS.escape(id)}`);
          if (el) el.scrollIntoView({ block: 'start' });
          return !!el;
        };
        root.querySelectorAll('[data-section]').forEach((a) => a.addEventListener('click', (e) => {
          e.preventDefault();
          if (jump(a.dataset.section)) Router.replace({ ...route, tab: active.id, section: a.dataset.section });
        }));
        if (route.section) jump(route.section);
      },
    };
  }

  return { render, tabs, categoryRoute };
})();
