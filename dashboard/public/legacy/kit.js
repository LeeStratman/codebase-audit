// UI kit: the shared pieces every view draws numbers with, so grades, tiles,
// charts and findings look and explain themselves the same way everywhere.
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

  // ---- chart with table -----------------------------------------------------

  const niceMax = (v) => {
    if (!(v > 0)) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= v);
  };
  const fmtTick = (v) => num(v, v < 10 && v % 1 ? 1 : 0);

  function horizontalBars(spec) {
    const pts = spec.series[0].points;
    const W = 560, rowH = 28, L = 170, R = 56, T = 4;
    const H = T + pts.length * rowH + 4;
    const max = niceMax(Math.max(...pts.map((p) => p.y || 0)));
    const x = (v) => L + (W - L - R) * (v / max);
    return `<svg viewBox="0 0 ${W} ${H}" role="img">
      ${pts.map((p, i) => {
        const y = T + i * rowH;
        return `<g><title>${esc(p.x)}: ${num(p.y)}${spec.unit ? ` ${esc(spec.unit)}` : ''}</title>
          <text x="${L - 8}" y="${y + rowH / 2 + 4}" class="k-cat" text-anchor="end">${esc(p.x)}</text>
          <rect x="${L}" y="${y + 6}" width="${Math.max(0, x(p.y || 0) - L)}" height="${rowH - 12}" rx="3" class="k-s0"/>
          <text x="${x(p.y || 0) + 6}" y="${y + rowH / 2 + 4}" class="k-val">${num(p.y)}</text></g>`;
      }).join('')}
    </svg>`;
  }

  function chartSvg(spec) {
    const xs = [...new Set(spec.series.flatMap((s) => s.points.map((p) => String(p.x))))];
    if (!xs.length) return '<p class="note">No data yet.</p>';
    if (spec.kind === 'bar' && spec.series.length === 1 && xs.some((x) => x.length > 8)) return horizontalBars(spec);
    const val = (s, x) => s.points.find((p) => String(p.x) === x)?.y ?? null;
    const W = 560, H = 210, L = 40, R = 10, T = 10, B = 28;
    const stacked = spec.kind === 'stacked-bar';
    const tops = xs.map((x) => (stacked ? spec.series.reduce((a, s) => a + (val(s, x) || 0), 0) : Math.max(...spec.series.map((s) => val(s, x) || 0))));
    const max = niceMax(Math.max(...tops));
    const bw = (W - L - R) / xs.length;
    const cx = (i) => L + bw * (i + 0.5);
    const y = (v) => T + (H - T - B) * (1 - v / max);
    const grid = [0, max / 2, max].map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="k-grid"/><text x="${L - 6}" y="${y(v) + 4}" class="k-axis" text-anchor="end">${fmtTick(v)}</text>`).join('');
    const every = Math.ceil(xs.length / 8);
    const labels = xs.map((x, i) => ((xs.length - 1 - i) % every === 0 ? `<text x="${cx(i)}" y="${H - 8}" class="k-axis" text-anchor="middle">${esc(x)}</text>` : '')).join('');
    let marks = '';
    if (spec.kind === 'line') {
      spec.series.forEach((s, k) => {
        let d = '';
        xs.forEach((x, i) => { const v = val(s, x); if (v == null) return; d += `${d && val(s, xs[i - 1]) != null ? 'L' : 'M'}${cx(i).toFixed(1)},${y(v).toFixed(1)}`; });
        marks += `<path d="${d}" class="k-line k-s${k}"/>`;
        marks += xs.map((x, i) => { const v = val(s, x); return v == null ? '' : `<circle cx="${cx(i)}" cy="${y(v)}" r="3.5" class="k-dot k-s${k}"><title>${esc(x)} · ${esc(s.name)}: ${num(v, 1)}</title></circle>`; }).join('');
      });
    } else {
      const inner = bw * 0.7;
      xs.forEach((x, i) => {
        let base = 0;
        spec.series.forEach((s, k) => {
          const v = val(s, x) || 0;
          const w = stacked ? inner : inner / spec.series.length;
          const left = stacked ? cx(i) - inner / 2 : cx(i) - inner / 2 + k * w;
          const top = stacked ? y(base + v) : y(v);
          const h = stacked ? y(base) - y(base + v) : y(0) - y(v);
          if (h > 0) marks += `<rect x="${left.toFixed(1)}" y="${top.toFixed(1)}" width="${Math.max(1, w - 1).toFixed(1)}" height="${h.toFixed(1)}" rx="2" class="k-s${k}"><title>${esc(x)} · ${esc(s.name)}: ${num(v)}</title></rect>`;
          if (stacked) base += v;
        });
      });
    }
    return `<svg viewBox="0 0 ${W} ${H}" role="img">${grid}${marks}${labels}</svg>`;
  }

  const cellOf = (v) => (v == null ? '—' : typeof v === 'number' ? num(v) : esc(v));

  /** @param {{ title: string, explanation?: string, chart: ChartSpec, table: TableSpec }} c */
  function chartTable(c) {
    const legend = c.chart.series.length > 1
      ? `<div class="k-legend">${c.chart.series.map((s, k) => `<span><i class="k-sw k-s${k}"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
    return `<section class="card chart-card"><h2>${esc(c.title)}</h2>
      ${c.explanation ? `<p class="cmp-explain">${esc(c.explanation)}</p>` : ''}
      ${legend}
      <div class="kchart" aria-label="${esc(c.title)}">${chartSvg(c.chart)}</div>
      <details><summary class="note">Table view</summary>${table(c.table.columns, c.table.rows.map((r) => r.map(cellOf)))}</details>
    </section>`;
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

  // ---- health heatmap -------------------------------------------------------

  /** @param {RepoHealth[]} rows @param {string[]} categories */
  function healthHeatmap(rows, categories) {
    const cats = categories.map((id) => CATEGORIES.find((c) => c.id === id)).filter(Boolean);
    const tiers = TIER_ORDER.filter((t) => rows.some((r) => r.tier === t));
    const cols = cats.length + 3;
    const body = tiers.map((tier) => {
      const list = rows.filter((r) => r.tier === tier);
      return `<tr class="hm-group"><th colspan="${cols}" class="text">${esc(tier)} <span class="note">${list.length}</span></th></tr>
        ${list.map((r) => {
          const t = DATA.targets.find((x) => x.target === r.name);
          return `<tr>
            <td class="text hm-name"><a href="${esc(Router.format({ view: 'repo', repo: r.name, tab: 'summary' }))}">${esc(r.name)}</a></td>
            <td>${gradeChip(r.overall, { gpa: r.gpa, label: `${r.name} overall` })}</td>
            <td class="text">${t ? Trend.cell(t) : ''}</td>
            ${cats.map((c) => {
              const g = toGrade(r.categories[c.id]);
              return g ? `<td><a class="hm-cell g-${g}" href="${esc(Router.format(RepoView.categoryRoute(r.name, c.id)))}" aria-label="${esc(`${r.name}, ${c.label}: ${g}`)}" title="${esc(`${c.label}: ${g}`)}">${g}</a></td>` : '<td><span class="hm-cell g-na" title="Not graded">·</span></td>';
            }).join('')}
          </tr>`;
        }).join('')}`;
    }).join('');
    return `<div class="table-wrap hm-wrap"><table class="hm">
      <thead><tr><th class="text">Repository</th><th>Overall ${explainBtn('overall', 'Overall')}</th><th class="text">Trend ${explainBtn('trend', 'Trend')}</th>
        ${cats.map((c) => `<th><span class="hm-col">${esc(c.label)}</span>${explainBtn(c.id, c.label)}</th>`).join('')}</tr></thead>
      <tbody>${body || `<tr><td colspan="${cols}" class="empty">No repositories match.</td></tr>`}</tbody>
    </table></div>`;
  }

  // ---- section index --------------------------------------------------------

  /** @param {SectionRef[]} sections */
  function sectionIndex(sections) {
    return `<nav class="secidx" aria-label="On this page"><div class="secidx-title">On this page</div>
      ${sections.map((s) => `<a href="#" data-section="${esc(s.id)}">${esc(s.label)}${s.count != null ? ` <span class="note">${num(s.count)}</span>` : ''}</a>`).join('')}
    </nav>`;
  }

  return { gradeChip, metricTile, chartTable, findingsList, healthHeatmap, sectionIndex, explain };
})();
