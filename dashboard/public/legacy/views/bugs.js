// Bugs view: one queue for every bug lead. Likely bugs come from the code on
// each production branch (bin/bugrisk); Jira candidates are issues that look
// like production bugs and wait for a decision (bin/contributors). Each lead
// is checked by a person and the decision recorded, so the list shrinks.
'use strict';

/**
 * @typedef {'likely'|'triage'} BugSource
 * @typedef {'high'|'medium'|'low'} Confidence
 * @typedef {'open'|'closed'} BugStatusGroup
 * @typedef {{ id: string, source: BugSource, repo: string|null, title: string, confidence: Confidence|null, status: string,
 *   statusGroup: BugStatusGroup, location: { path: string, line?: number }|{ jiraKey: string }|null, detector?: string, created?: string }} BugItem
 * @typedef {{ detectorPrecision: object, hotspotBacktest: object|null }} BugReliability
 */

const BugsView = (() => {
  const SHOW = 300;
  const DETECTORS = {
    'clone-divergence': 'Copy missed a fix',
    'fix-propagation': 'Fixed code still elsewhere',
    convention: 'Breaks a convention',
    analysis: 'Static analysis',
  };
  const detectorOf = (kind) => (kind.startsWith('convention') ? 'convention' : kind.startsWith('analysis') ? 'analysis' : kind);
  const share = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);
  let RAW = new Map();

  /** @returns {BugItem[]} */
  function items(data) {
    RAW = new Map();
    const leads = (data.bugrisk?.leads || []).map((l) => {
      RAW.set(`likely:${l.id}`, l);
      return {
        id: l.id, source: 'likely', repo: l.target, title: l.title, confidence: l.confidence,
        status: l.triage || 'not checked', statusGroup: ['not_a_bug', 'fixed'].includes(l.triage) ? 'closed' : 'open',
        location: { path: l.path, line: l.line }, detector: l.kind,
      };
    });
    const candidates = (data.contributors?.triage?.candidates || []).map((c) => {
      RAW.set(`triage:${c.key}`, c);
      return {
        id: c.key, source: 'triage', repo: null, title: c.summary, confidence: null,
        status: c.status, statusGroup: c.linked_to_code || c.recent ? 'open' : 'closed',
        location: { jiraKey: c.key }, detector: c.reason, created: c.created,
      };
    });
    // One queue, most worth checking first.
    const rank = (b) => (b.source === 'likely' ? { high: 0, medium: 2, low: 4 }[b.confidence] : RAW.get(`triage:${b.id}`).linked_to_code ? 1 : 3);
    return [...leads, ...candidates].sort((a, b) => (a.statusGroup === b.statusGroup ? 0 : a.statusGroup === 'open' ? -1 : 1)
      || rank(a) - rank(b) || (b.created || '').localeCompare(a.created || '') || (a.repo || '').localeCompare(b.repo || ''));
  }

  /** @param {BugItem[]} list @param {BugFilters} f */
  function filter(list, f) {
    const q = (f.query || '').toLowerCase();
    return list.filter((b) => (!f.sources?.length || f.sources.includes(b.source))
      && (!f.repos?.length || f.repos.includes(b.repo))
      && (b.source !== 'likely' || !f.confidence || f.confidence.includes(b.confidence))
      && (!f.status || f.status.includes(b.statusGroup))
      && (!q || `${b.id} ${b.title} ${b.repo || ''} ${b.location?.path || ''}`.toLowerCase().includes(q)));
  }

  /** @returns {BugReliability|null} */
  function reliability(data) {
    if (!data.bugrisk) return null;
    return { detectorPrecision: data.bugrisk.precision, hotspotBacktest: data.bugrisk.hotspots?.status === 'ok' ? data.bugrisk.hotspots : null };
  }

  // ---- rendering ----------------------------------------------------------

  function evidence(l) {
    const e = l.evidence;
    const code = (lines) => `<pre>${esc(lines.filter((x) => x != null).join('\n'))}</pre>`;
    let h = '';
    if (e.fix) {
      const bugs = (e.fix.bugs || []).map((b) => `${esc(b.key)} ${esc(b.summary)}`).join('; ');
      h += `<div class="row">Fix <code>${esc(e.fix.sha.slice(0, 8))}</code> on ${esc(e.fix.date)}: ${esc(e.fix.subject)}${bugs ? ` <span class="note">(${bugs})</span>` : ''}${e.fix.squash ? ' <span class="note">· squashed PR, weaker evidence</span>' : ''}</div>`;
    }
    if (l.kind === 'clone-divergence') {
      h += `<div class="row">The fixed copy is <code>${esc(e.fixed_copy.path)}:${e.fixed_copy.start}</code>. Lines the fix wrote there, missing from this copy:</div>${code(e.fix_lines.map((x) => `${x.line}: ${x.code}`))}`;
      if (e.differs_only_in_names) h += '<div class="row note">This copy has the same lines with different names: maybe only a rename.</div>';
      h += `<div class="row">This copy (<code>${esc(e.copy.path)}:${e.copy.start}–${e.copy.end}</code>):</div>${code(e.copy_code)}`;
    } else if (l.kind === 'fix-propagation') {
      h += `<div class="row">The fix changed <code>${esc(e.fixed_paths.join(', '))}</code>. Lines it removed, still here at line ${esc(e.lines.join(', '))}:</div>${code(e.removed_by_fix)}`;
      if (e.fix_replaced_with?.length) h += `<div class="row">The fix replaced them with:</div>${code(e.fix_replaced_with)}`;
    } else if (l.kind.startsWith('convention')) {
      h += `<div class="row">Convention: ${esc(e.convention)}. Kept at <b>${e.kept} of ${e.sites}</b> sites in ${e.targets} repositories.</div>${code(e.code || [])}`;
      if (e.examples_kept?.length) h += `<div class="row note">Places that keep it: ${e.examples_kept.map((x) => `<code>${esc(x)}</code>`).join(', ')}</div>`;
    } else {
      h += `<div class="row">${esc(e.tool)} <code>${esc(e.rule)}</code>: ${esc(e.message)}${e.lines?.length > 1 ? ` <span class="note">(lines ${esc(e.lines.join(', '))})</span>` : ''}</div>${e.code ? code([e.code]) : ''}`;
    }
    return h;
  }

  const recordLine = (file, line, others) => `<div class="record">Record what you find in <code>${file}</code>: <code>${esc(line)}</code>
    <button type="button" class="link-btn" data-copy="${esc(line)}">Copy</button> <span class="note">(${others})</span></div>`;

  function itemRow(b) {
    if (b.source === 'likely') {
      const l = RAW.get(`likely:${b.id}`);
      const conf = { high: 'bad', medium: 'warn', low: 'info' }[b.confidence];
      return `<details class="lead"><summary>
          <span class="badge ${conf}">${esc(b.confidence)}</span>
          <span class="lead-title">${esc(b.title)}</span>
          <span class="lead-where"><a href="${esc(Router.format({ view: 'repo', repo: b.repo, tab: 'summary' }))}">${esc(b.repo)}</a> · ${path(b.location.path, b.location.line, { ctx: { target: b.repo, run: DATA.targets.find((t) => t.target === b.repo)?.runs.at(-1).run } })} · ${esc(DETECTORS[detectorOf(b.detector)] || b.detector)}${l.triage ? ` · <b>${esc(l.triage)}</b>` : ''}</span>
        </summary><div class="lead-body">${evidence(l)}${recordLine('data/bugrisk-triage.json', `"${b.id}": "bug",`, 'or "not_a_bug", "fixed"; then run bin/bugrisk')}</div></details>`;
    }
    const c = RAW.get(`triage:${b.id}`);
    return `<details class="lead"><summary>
        <span class="badge info">Jira</span>
        <span class="lead-title"><span class="mono">${esc(b.id)}</span> ${esc(b.title)}</span>
        <span class="lead-where">${esc(c.reason)} · created ${esc(c.created)} · Jira status ${esc(c.status)}${c.linked_to_code ? ' · <b>has code in these repositories</b>' : ''}</span>
      </summary><div class="lead-body">
        <p class="row">${c.linked_to_code ? 'Commits in these repositories carry this key, so the decision changes defect attribution.' : 'No code here carries this key yet.'} Decide whether it was a production bug.</p>
        ${recordLine('data/triage.json', `"${b.id}": "confirmed",`, 'or "not_a_bug"; then run bin/contributors analyze')}</div></details>`;
  }

  function counts(all) {
    const open = all.filter((b) => b.statusGroup === 'open');
    const n = (fn) => open.filter(fn).length;
    return {
      high: n((b) => b.confidence === 'high'), medium: n((b) => b.confidence === 'medium'), low: n((b) => b.confidence === 'low'),
      triage: n((b) => b.source === 'triage'), likely: all.filter((b) => b.source === 'likely').length, triageAll: all.filter((b) => b.source === 'triage').length,
    };
  }

  function listHtml(all, f) {
    const rows = filter(all, f);
    const shown = rows.slice(0, SHOW);
    const triageHidden = f.repos?.length && (!f.sources?.length || f.sources.includes('triage'));
    return `<p class="note list-count">${num(rows.length)} lead${rows.length === 1 ? '' : 's'}${rows.length > shown.length ? `, showing the first ${shown.length}` : ''}${triageHidden ? '. Jira candidates aren’t tied to a repository, so a repository filter hides them' : ''}.</p>
      ${shown.length ? `<div class="lead-list">${shown.map(itemRow).join('')}</div>` : '<p class="empty">No leads match these filters.</p>'}`;
  }

  function verdict(b) {
    const names = { churn_only: 'churn', past_fixes_only: 'past fixes', size_only: 'size' };
    const best = Object.keys(names).sort((x, y) => (b[y].auc || 0) - (b[x].auc || 0))[0];
    const few = b.test_fixed < 50 ? ` Only ${b.test_fixed} fixed files to test against, so read this loosely.` : '';
    return (b.model.auc || 0) > (b[best].auc || 0) + 0.02
      ? `<b>The combined model beats every single signal</b> (best alone: ${names[best]}).${few}`
      : `<b>The combined model doesn't beat ${names[best]} alone</b>, so ranking files by ${names[best]} is as good and simpler to explain.${few}`;
  }

  function reliabilityHtml(data) {
    const r = reliability(data);
    if (!r) return '';
    const D = data.bugrisk;
    const h = r.hotspotBacktest;
    const b = h?.backtest;
    const prec = Object.entries(r.detectorPrecision || {}).filter(([, p]) => p.checked);
    const checked = prec.reduce((a, [, p]) => a + p.checked, 0), real = prec.reduce((a, [, p]) => a + p.real, 0);
    return `<details class="card wide reliability"><summary><h2>How reliable are these leads?</h2>
        <span class="note">${checked ? `${real} of ${checked} checked so far were real bugs.` : 'No leads checked yet.'} Open for each detector’s hit rate and the file-risk model.</span></summary>
      <div class="grid inner">
        <div><h3>Detector hit rate</h3>${prec.length ? table(['Detector', 'Checked', 'Real', 'Not a bug', 'Precision'], prec.map(([k, p]) => [esc(DETECTORS[k] || k), num(p.checked), num(p.real), num(p.not_a_bug), p.precision == null ? '–' : share(p.precision)]))
          : '<p class="note">Record leads in <code>data/bugrisk-triage.json</code> to measure this.</p>'}</div>
        <div><h3>Does the file-risk ranking predict fixes?</h3>${b ? `<p class="note">${verdict(b)}</p>${table(['Ranking', 'AUC', 'Top 10% hold', 'Top 20% hold'], [['Risk model', 'model'], ['Past fixes only', 'past_fixes_only'], ['Churn only', 'churn_only'], ['Size only', 'size_only']].map(([n, k]) => [n, b[k].auc ?? '–', share(b[k].top10_captures), share(b[k].top20_captures)]))}
          <p class="note">AUC 0.5 is chance, 1.0 perfect. Fitted on production snapshots ${(b.train_snapshots || []).map((x) => x.slice(1)).join(', ')} ago; tested on ${(b.test_snapshots || []).map((x) => x.slice(1)).join(', ')} ago (${b.test_fixed} of ${b.test_files} file-snapshots later fixed).</p>` : `<p class="note">${esc(D.hotspots?.reason || 'Not run.')}</p>`}</div>
      </div>
      ${h ? `<h3>Riskiest files now</h3>${table(['Repository', 'File', 'Risk', 'Churn 12m', 'Fixes 24m', 'Complexity', 'Open leads'], h.top.map((x) => [esc(x.target), `<code>${esc(x.path)}</code>`, share(x.risk), num(x.churn_12m), num(x.fixes_24m), num(x.ccn_sum), Object.values(x.leads || {}).reduce((s, v) => s + v, 0) || '']), { text: [1] })}
        <p class="note">Risk is the model’s chance that a fix touches the file in the next ${esc(D.config?.hotspots?.horizon_months)} months.</p>` : ''}
    </details>`;
  }

  function byRepoHtml(data) {
    const ts = [...(data.bugrisk?.targets || [])].sort((x, y) => ((y.leads.high || 0) * 1000 + (y.leads.medium || 0)) - ((x.leads.high || 0) * 1000 + (x.leads.medium || 0)));
    if (!ts.length) return '';
    return `<details class="card wide"><summary><h2>Leads by repository</h2> <span class="note">Click a name to filter the queue to it.</span></summary>
      ${table(['Repository', 'kloc', 'High', 'Medium', 'Low', 'Likely per kloc'], ts.map((t) => [`<a href="#" data-repo="${esc(t.target)}">${esc(t.target)}</a>`, num(t.kloc), num(t.leads.high || 0), num(t.leads.medium || 0), num(t.leads.low || 0), t.likely_per_kloc ?? '–']))}
    </details>`;
  }

  function suggestionsHtml(data) {
    const s = data.contributors?.triage?.fix_suggestions || [];
    if (!s.length) return '';
    return `<details class="card wide"><summary><h2>Possible fixes for bugs with no linked commit</h2> <span class="note">${num(new Set(s.map((x) => x.bug_key)).size)} bugs</span></summary>
      ${table(['Bug', 'Bug summary', 'Repository', 'Commit', 'Date', 'Subject', 'Match'], s.map((x) => [`<span class="mono">${esc(x.bug_key)}</span>`, esc(x.bug_summary || ''), esc(x.target), `<span class="mono">${esc(x.sha.slice(0, 8))}</span>`, esc(x.date), esc(x.subject), num(x.score, 2)]), { text: [1, 5], wrap: [1, 5] })}
      <p class="note">Unkeyed fix-like commits made while the bug was open whose subject shares words with its summary. Confirm by adding the Jira key to the commit or branch going forward.</p>
    </details>`;
  }

  function render(route, data) {
    if (!data.bugrisk && !data.contributors) {
      return { title: 'Bugs', crumbs: [], html: '<header class="page-head"><h1 tabindex="-1">Bugs</h1></header><p class="callout">No bug data yet. Run <code>bin/bugrisk</code> and <code>bin/contributors run</code>, then refresh.</p>' };
    }
    const all = items(data);
    const c = counts(all);
    const f = route.filters;
    const repos = [...new Set(all.map((b) => b.repo).filter(Boolean))].sort();
    const chip = (attr, val, label, on) => `<button class="chip" ${attr}="${esc(val)}" aria-pressed="${on}">${label}</button>`;
    const srcOn = (s) => !f.sources?.length ? s === '' : f.sources.includes(s);
    return {
      title: 'Bugs',
      crumbs: [],
      html: `
        <header class="page-head"><h1 tabindex="-1">Bugs</h1>
          <p class="sub">Every bug lead in one queue. <b>Likely bugs</b> come from the code on each production branch; <b>Jira candidates</b> are issues that look like production bugs. Neither is confirmed: open one, check it, and record what you find so the list shrinks.</p></header>
        <div class="tiles mtiles">
          ${Kit.metricTile({ label: 'High confidence', metric: { id: 'high', value: c.high, band: c.high ? 'bad' : 'good' }, meaning: 'open likely bugs' })}
          ${Kit.metricTile({ label: 'Medium confidence', metric: { id: 'medium', value: c.medium, band: c.medium ? 'warn' : 'na' }, meaning: 'open likely bugs' })}
          ${Kit.metricTile({ label: 'Low confidence', metric: { id: 'low', value: c.low, band: 'na' }, meaning: 'open likely bugs, hidden by default' })}
          ${data.contributors ? Kit.metricTile({ label: 'Jira candidates', metric: { id: 'triage', value: c.triage, band: c.triage ? 'warn' : 'good' }, meaning: 'need a decision: bug or not' }) : ''}
        </div>
        <section class="queue card wide">
          <div class="filter-rows">
            <div class="frow"><span class="flabel">Source</span>${chip('data-src', '', 'All', srcOn(''))}${chip('data-src', 'likely', `Likely bugs <span class="note">${num(c.likely)}</span>`, srcOn('likely'))}${chip('data-src', 'triage', `Jira candidates <span class="note">${num(c.triageAll)}</span>`, srcOn('triage'))}</div>
            <div class="frow"><span class="flabel">Confidence</span>${['high', 'medium', 'low'].map((k) => chip('data-conf', k, k, !!f.confidence?.includes(k))).join('')}<span class="note">likely bugs only</span></div>
            <div class="frow"><span class="flabel">Status</span>${chip('data-status', 'open', 'Needs review', !!f.status?.includes('open'))}${chip('data-status', 'closed', 'Resolved or set aside', !!f.status?.includes('closed'))}</div>
            <div class="frow"><span class="flabel">Find</span>
              <select class="search" id="bug-repo" aria-label="Repository"><option value="">All repositories</option>${repos.map((r) => `<option ${f.repos?.includes(r) ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select>
              <input class="search" id="bug-q" type="search" placeholder="File, title or id" value="${esc(f.query || '')}" aria-label="Search leads"></div>
          </div>
          <div id="bug-list">${listHtml(all, f)}</div>
        </section>
        <div class="grid">${byRepoHtml(data)}${suggestionsHtml(data)}${reliabilityHtml(data)}</div>`,
      mount(root) {
        let state = { ...f };
        const redraw = () => { Router.replace({ view: 'bugs', filters: state }); root.querySelector('#bug-list').innerHTML = listHtml(all, state); };
        const toggle = (key, val) => { const s = new Set(state[key] || []); if (s.has(val)) s.delete(val); else s.add(val); return [...s]; };
        root.querySelectorAll('[data-src]').forEach((b) => b.addEventListener('click', () => {
          const v = b.dataset.src;
          state = { ...state, sources: v ? [v] : undefined };
          root.querySelectorAll('[data-src]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
          redraw();
        }));
        root.querySelectorAll('[data-conf]').forEach((b) => b.addEventListener('click', () => {
          state = { ...state, confidence: toggle('confidence', b.dataset.conf) };
          b.setAttribute('aria-pressed', String(state.confidence.includes(b.dataset.conf)));
          redraw();
        }));
        root.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => {
          state = { ...state, status: toggle('status', b.dataset.status) };
          b.setAttribute('aria-pressed', String(state.status.includes(b.dataset.status)));
          redraw();
        }));
        const sel = root.querySelector('#bug-repo');
        sel.addEventListener('change', () => { state = { ...state, repos: sel.value ? [sel.value] : undefined }; redraw(); });
        root.querySelector('#bug-q').addEventListener('input', (e) => { state = { ...state, query: e.target.value || undefined }; redraw(); });
        root.querySelectorAll('[data-repo]').forEach((a) => a.addEventListener('click', (e) => {
          e.preventDefault();
          sel.value = a.dataset.repo;
          state = { ...state, repos: [a.dataset.repo] };
          redraw();
          root.querySelector('.queue').scrollIntoView({ block: 'start' });
        }));
        root.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-copy]');
          if (!btn) return;
          navigator.clipboard?.writeText(btn.dataset.copy).then(() => { btn.textContent = 'Copied'; });
        });
      },
    };
  }

  return { render, items, filter, reliability };
})();
