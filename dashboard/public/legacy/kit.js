// UI kit: the shared pieces every view draws numbers with, so grades, tiles
// and findings look and explain themselves the same way everywhere.
// Each function returns an HTML string; the explainer popover is wired once.
// Uses app.js helpers (esc, num, table, METRICS, CATEGORIES, COLUMN_TIPS) at
// render time.
'use strict';

/**
 * @typedef {'A'|'B'|'C'|'D'|'F'|null} Grade
 * @typedef {'good'|'warn'|'bad'|'na'} Band
 * @typedef {{ id: string, value: number|null, band: Band, previous?: number|null }} MetricRef
 * @typedef {{ title: string, meaning: string, threshold?: string, howMeasured: string, referenceAnchor: string }} Explanation
 * @typedef {{ kind: 'bar'|'line'|'stacked-bar'|'sparkline', series: { name: string, points: { x: string|number, y: number|null }[] }[], unit?: string }} ChartSpec
 * @typedef {{ columns: string[], rows: (string|number|null)[][] }} TableSpec
 * @typedef {'fix-now'|'fix-soon'|'improve'|'minor'} Severity
 * @typedef {{ id: string, severity: Severity, title: string, where?: string, bodyHtml?: string, route?: Route }} Finding
 * @typedef {{ id: string, label: string, count?: number }} SectionRef
 */

const Kit = (() => {
  const toGrade = (g) => (['A', 'B', 'C', 'D', 'F'].includes(g) ? g : null);

  // ---- explainers ---------------------------------------------------------

  /** @returns {Explanation|null} */
  function explain(id) {
    if (id === 'overall' || id === 'trend') {
      const [title, body] = COLUMN_TIPS[id];
      return { title: id === 'overall' ? 'Overall grade' : 'Trend', meaning: body, howMeasured: id === 'overall' ? 'Categories that don’t apply are left out.' : 'Quarter-end snapshots from bin/trend plus each regular audit.', referenceAnchor: id === 'overall' ? 'about-grades' : 'about-trends' };
    }
    const c = CATEGORIES.find((x) => x.id === id);
    if (c) {
      const caps = c.measures.filter((m) => m.cap).map((m) => m.label.toLowerCase());
      return {
        title: `${c.label} grade`,
        meaning: c.what,
        threshold: c.measures.map((m) => `${m.label}: A at ${target(m)}`).join('\n'),
        howMeasured: `The average of ${c.measures.length === 1 ? 'one measure' : `its ${c.measures.length} measures`}, counting A as 4 down to F as 0${caps.length ? `. It can be no better than the grade for ${caps.join(', ')}` : ''}.`,
        referenceAnchor: 'about-grades',
      };
    }
    const m = METRICS.find((x) => x.id === id);
    if (m) return { title: m.label, meaning: m.why, threshold: m.band?.desc, howMeasured: `${m.help}.`, referenceAnchor: 'about-tools' };
    return null;
  }

  // Which way is better for a metric, read from its colour band: 'low', 'high' or null.
  function betterDir(id) {
    const m = METRICS.find((x) => x.id === id);
    if (!m?.band) return null;
    return m.band(0) === 'good' ? 'low' : m.band(1e9) === 'good' ? 'high' : null;
  }

  const explainBtn = (id, label) => (explain(id) ? `<button type="button" class="ex-btn" data-explain="${esc(id)}" aria-label="What ${esc(label)} means">?</button>` : '');

  let pop = null;
  let opener = null;
  function closeExplainer() {
    if (!pop) return;
    pop.remove();
    pop = null;
    opener?.setAttribute('aria-expanded', 'false');
    opener?.focus({ preventScroll: true });
    opener = null;
  }
  function openExplainer(btn) {
    const e = explain(btn.dataset.explain);
    if (!e) return;
    const again = opener === btn;
    closeExplainer();
    if (again) return;
    opener = btn;
    btn.setAttribute('aria-expanded', 'true');
    pop = document.createElement('div');
    pop.id = 'explainer';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', e.title);
    pop.tabIndex = -1;
    pop.innerHTML = `<div class="ex-title">${esc(e.title)}</div>
      <p>${esc(e.meaning)}</p>
      ${e.threshold ? `<div class="ex-label">Targets</div><p class="ex-pre">${esc(e.threshold)}</p>` : ''}
      <div class="ex-label">How it’s measured</div><p>${esc(e.howMeasured)}</p>
      <a href="#/reference/${esc(e.referenceAnchor)}">More in Reference →</a>`;
    document.getElementById('legacy-layer').appendChild(pop);
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth;
    pop.style.left = `${Math.max(8, Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - w - 8))}px`;
    pop.style.top = `${r.bottom + window.scrollY + 6}px`;
    pop.focus({ preventScroll: true });
  }
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-explain]');
    if (btn) { ev.preventDefault(); ev.stopPropagation(); openExplainer(btn); return; }
    if (pop && !ev.target.closest('#explainer')) closeExplainer();
    if (ev.target.closest('#explainer a')) closeExplainer();
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeExplainer(); });
  window.addEventListener('hashchange', () => { if (pop) { pop.remove(); pop = null; opener = null; } });

  // ---- grade chip -----------------------------------------------------------

  /** @param {Grade|string} grade */
  function gradeChip(grade, opts = {}) {
    const g = toGrade(grade);
    const name = `${opts.label ? `${opts.label}: ` : ''}${g ? `grade ${g}` : 'not graded'}${opts.gpa != null ? `, GPA ${opts.gpa.toFixed(2)}` : ''}`;
    const cls = `gchip g-${g || 'na'}${opts.size ? ` gchip-${opts.size}` : ''}`;
    if (opts.metric && explain(opts.metric)) {
      return `<button type="button" class="${cls}" data-explain="${esc(opts.metric)}" aria-expanded="false" aria-label="${esc(name)}. What this means" title="${esc(name)}">${g || '—'}</button>`;
    }
    return `<span class="${cls}" role="img" aria-label="${esc(name)}" title="${esc(name)}">${g || '—'}</span>`;
  }

  // ---- metric tile ----------------------------------------------------------

  function spark(series) {
    const v = series.filter((x) => x != null);
    if (v.length < 2) return '';
    const W = 64, H = 22, P = 2;
    const lo = Math.min(...v), hi = Math.max(...v);
    const x = (i) => P + i * (W - 2 * P) / (series.length - 1);
    const y = (n) => P + (H - 2 * P) * (hi === lo ? 0.5 : 1 - (n - lo) / (hi - lo));
    let d = '';
    series.forEach((n, i) => { if (n != null) d += `${d && series[i - 1] != null ? 'L' : 'M'}${x(i).toFixed(1)},${y(n).toFixed(1)}`; });
    const last = series.length - 1;
    return `<svg class="mt-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><path d="${d}"/>${series[last] != null ? `<circle cx="${x(last)}" cy="${y(series[last])}" r="2.2"/>` : ''}</svg>`;
  }

  /** @param {{ label: string, metric: MetricRef, series?: number[], meaning?: string }} t */
  function metricTile(t) {
    const m = t.metric;
    const def = METRICS.find((x) => x.id === m.id);
    const fmt = (v) => (v == null ? '—' : def ? (def.fmt ? def.fmt(v) : num(v, def.digits)) : num(v, 2));
    let delta = '';
    if (m.previous != null && m.value != null && Math.abs(m.value - m.previous) > 1e-9) {
      const up = m.value > m.previous;
      const dir = betterDir(m.id);
      const tone = dir == null ? '' : (dir === 'high') === up ? 'good' : 'bad';
      delta = `<span class="mt-delta ${tone}" title="Since the previous audit">${up ? '▲' : '▼'} ${fmt(Math.abs(m.value - m.previous))}</span>`;
    }
    return `<div class="mtile band-${m.band || 'na'}">
      <div class="mt-label">${esc(t.label)}${explainBtn(m.id, t.label)}</div>
      <div class="mt-row"><span class="mt-value">${fmt(m.value)}</span>${delta}${t.series ? spark(t.series) : ''}</div>
      ${t.meaning ? `<div class="mt-meaning">${esc(t.meaning)}</div>` : ''}
    </div>`;
  }

  // ---- findings list --------------------------------------------------------

  const SEVERITY = {
    'fix-now': { label: 'Fix now', cls: 'bad', rank: 0 },
    'fix-soon': { label: 'Fix soon', cls: 'warn', rank: 1 },
    improve: { label: 'Improve', cls: 'info', rank: 2 },
    minor: { label: 'Minor', cls: 'info', rank: 3 },
  };

  /** @param {Finding[]} items */
  function findingsList(items, opts = {}) {
    if (!items.length) return '<p class="note">Nothing here.</p>';
    const sorted = items.slice().sort((a, b) => SEVERITY[a.severity].rank - SEVERITY[b.severity].rank);
    const limit = opts.limit ?? Infinity;
    const row = (f, i) => {
      const s = SEVERITY[f.severity];
      const title = f.route ? `<a href="${esc(Router.format(f.route))}">${esc(f.title)}</a>` : esc(f.title);
      return `<li class="fl-item${i >= limit ? ' fl-more' : ''}"${i >= limit ? ' hidden' : ''}>
        <span class="badge ${s.cls}">${s.label}</span>
        <div class="fl-main"><div class="fl-title">${title}${f.where ? ` <span class="note">${esc(f.where)}</span>` : ''}</div>
        ${f.bodyHtml ? `<div class="fl-body">${f.bodyHtml}</div>` : ''}</div></li>`;
    };
    const more = sorted.length > limit ? `<button type="button" class="link-btn" data-fl-toggle>Show all ${sorted.length}</button>` : '';
    if (opts.groupBy === 'severity') {
      let i = 0;
      return Object.keys(SEVERITY).map((k) => {
        const g = sorted.filter((f) => f.severity === k);
        return g.length ? `<h3>${SEVERITY[k].label} <span class="note">${g.length}</span></h3><ul class="fl">${g.map((f) => row(f, i++)).join('')}</ul>` : '';
      }).join('') + more;
    }
    return `<ul class="fl">${sorted.map(row).join('')}</ul>${more}`;
  }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-fl-toggle]');
    if (!b) return;
    const items = b.parentElement.querySelectorAll('.fl-more');
    const show = items[0]?.hidden;
    items.forEach((li) => { li.hidden = !show; });
    b.textContent = show ? 'Show fewer' : `Show all ${b.parentElement.querySelectorAll('.fl-item').length}`;
  });

  // ---- section index --------------------------------------------------------

  /** @param {SectionRef[]} sections */
  function sectionIndex(sections) {
    return `<nav class="secidx" aria-label="On this page"><div class="secidx-title">On this page</div>
      ${sections.map((s) => `<a href="#" data-section="${esc(s.id)}">${esc(s.label)}${s.count != null ? ` <span class="note">${num(s.count)}</span>` : ''}</a>`).join('')}
    </nav>`;
  }

  return { gradeChip, metricTile, findingsList, sectionIndex, explain };
})();
