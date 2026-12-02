// Trends: each repository's report card over time. Points are the history
// snapshots bin/trend writes (quarter-end commits) plus the regular audits of
// the ref the repository is audited at now, graded with today's CATEGORIES
// and thresholds so every point is held to the same bar. Loaded before app.js
// and uses its helpers (reportCard, CATEGORIES, esc, num, gradeBadge, ...) at
// render time.
'use strict';

const Trend = (() => {
  // Only today's audit loads the live site, so these categories have no past
  // points; the trend's "code grade" leaves them out so it compares like with like.
  const LIVE = new Set(['performance', 'accessibility']);
  const STEADY = 0.15; // GPA change smaller than this reads as steady
  const DAY = 86400000;

  // Trend points, oldest first. A point that is a regular run is swapped for
  // the full run (the trend copy has its lists stripped).
  function points(t) {
    const full = new Map(t.runs.map((r) => [r.run, r]));
    return (t.trend || []).map((p) => (p.history ? p : full.get(p.run) || p))
      .map((s) => ({ s, rc: reportCard(s), date: s.commit_date }))
      .map((p) => ({ ...p, code: codeGpa(p.rc) }));
  }

  function codeGpa(rc) {
    const cats = rc.cats.filter((c) => !LIVE.has(c.id) && c.pts != null);
    return cats.length ? cats.reduce((a, c) => a + c.pts, 0) / cats.length : null;
  }

  // The point to compare today with: the newest one at least a year older
  // than the latest, else the oldest.
  function baseline(pts) {
    if (pts.length < 2) return null;
    const last = Date.parse(pts[pts.length - 1].date);
    const older = pts.slice(0, -1).filter((p) => last - Date.parse(p.date) >= 365 * DAY);
    return older.length ? older[older.length - 1] : pts[0];
  }

  const monthLabel = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  const shortLabel = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });

  function direction(delta) {
    if (delta == null) return { cls: 'na', word: '—', arrow: '' };
    if (delta >= STEADY) return { cls: 'good', word: 'better', arrow: '▲' };
    if (delta <= -STEADY) return { cls: 'bad', word: 'worse', arrow: '▼' };
    return { cls: 'steady', word: 'steady', arrow: '▶' };
  }

  // ---- overview column --------------------------------------------------------

  function summary(t) {
    const pts = points(t).filter((p) => p.code != null);
    const base = baseline(pts);
    if (!base) return { delta: null, pts };
    const last = pts[pts.length - 1];
    return { delta: last.code - base.code, base, last, pts };
  }

  function sparkline(pts) {
    const W = 72, H = 22, P = 3;
    const t0 = Date.parse(pts[0].date), t1 = Date.parse(pts[pts.length - 1].date);
    const x = (p) => P + (t1 === t0 ? (W - 2 * P) / 2 : (Date.parse(p.date) - t0) / (t1 - t0) * (W - 2 * P));
    const y = (v) => P + (H - 2 * P) * (1 - v / 4);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)},${y(p.code).toFixed(1)}`).join('');
    const end = pts[pts.length - 1];
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">
      <line x1="${P}" x2="${W - P}" y1="${y(2)}" y2="${y(2)}" class="mid"/>
      <path d="${d}"/><circle cx="${x(end)}" cy="${y(end.code)}" r="2.5"/></svg>`;
  }

  function cell(t) {
    const sm = summary(t);
    if (sm.delta == null) {
      const why = t.history_snapshots ? 'No commits in the snapshot window: every past quarter is the same code as today.' : 'Only one audit. Run bin/trend to add past quarters.';
      return `<span class="note" title="${esc(why)}">${t.history_snapshots ? 'unchanged' : '—'}</span>`;
    }
    const dir = direction(sm.delta);
    const tip = `Code grade ${gpaLetter(sm.base.code)} (${sm.base.code.toFixed(2)}) in ${monthLabel(sm.base.date)}, `
      + `${gpaLetter(sm.last.code)} (${sm.last.code.toFixed(2)}) now: ${dir.word}. ${sm.pts.length} points. `
      + 'Live-site categories are left out: only today\'s audit measures them.';
    return `<span class="trend-cell ${dir.cls}" title="${esc(tip)}">${sparkline(sm.pts)}<span class="delta">${dir.arrow} ${sm.delta > 0 ? '+' : ''}${sm.delta.toFixed(1)}</span></span>`;
  }

  // ---- repository page -------------------------------------------------------

  function chart(pts) {
    const W = 640, H = 190, L = 30, R = 16, T = 12, B = 26;
    const t0 = Date.parse(pts[0].date), t1 = Date.parse(pts[pts.length - 1].date);
    const x = (p) => L + (t1 === t0 ? (W - L - R) / 2 : (Date.parse(p.date) - t0) / (t1 - t0) * (W - L - R));
    const y = (v) => T + (H - T - B) * (1 - v / 4);
    const grid = LETTERS.map((l, i) => `<line x1="${L}" x2="${W - R}" y1="${y(i)}" y2="${y(i)}" class="grid"/><text x="${L - 8}" y="${y(i) + 4}" class="axis" text-anchor="end">${l}</text>`).join('');
    const drawn = pts.filter((p) => p.code != null);
    const path = drawn.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)},${y(p.code).toFixed(1)}`).join('');
    const dots = drawn.map((p) => `<circle class="pt" cx="${x(p).toFixed(1)}" cy="${y(p.code).toFixed(1)}" r="4"/>`).join('');
    const every = Math.ceil(pts.length / 7);
    const labels = pts.map((p, i) => ((pts.length - 1 - i) % every === 0 ? `<text x="${x(p).toFixed(1)}" y="${H - 7}" class="axis" text-anchor="middle">${esc(shortLabel(p.date))}</text>` : '')).join('');
    // Hover areas: from midway to the previous point to midway to the next.
    const xs = pts.map(x);
    const hits = pts.map((p, i) => {
      const a = i ? (xs[i - 1] + xs[i]) / 2 : L - 10, b = i < pts.length - 1 ? (xs[i] + xs[i + 1]) / 2 : W - R + 10;
      return `<rect class="hit" x="${a.toFixed(1)}" y="${T}" width="${(b - a).toFixed(1)}" height="${H - T - B}" data-i="${i}" data-x="${xs[i].toFixed(1)}"/>`;
    }).join('');
    return `<div class="chart trend-chart" data-w="${W}">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Code grade over time, ${esc(monthLabel(pts[0].date))} to ${esc(monthLabel(pts[pts.length - 1].date))}">
        ${grid}<path class="me" d="${path}"/>${dots}${labels}<line class="cross" y1="${T}" y2="${H - B}" x1="-10" x2="-10"/>${hits}</svg>
      <div class="tip" hidden></div></div>`;
  }

  const catTitle = (c) => c.measures.filter((m) => m.pts != null).map((m) => `${m.label}: ${m.fmt(m.value)} (${LETTERS[m.pts]})`).join('\n') || 'Not graded';

  // Latest vs baseline: ▲ better, ▼ worse, judged by which way the measure improves.
  // Changes under `eps` (grades: STEADY; raw measures: any) read as the same.
  function changeCell(a, b, better, eps = 1e-9) {
    if (a == null || b == null) return '<td class="note">—</td>';
    const d = b - a;
    if (Math.abs(d) < eps) return '<td class="chg steady">same</td>';
    const improved = better === 'low' ? d < 0 : d > 0;
    return `<td class="chg ${improved ? 'good' : 'bad'}" title="${improved ? 'Better' : 'Worse'} than at the baseline">${improved ? '▲' : '▼'}</td>`;
  }

  function section(t) {
    const pts = points(t);
    if (pts.length < 2 && t.history_snapshots) {
      return `<section class="card wide trend-card"><h2>Trend</h2>
        <p class="note">No commits on the audited branch in the last two years, so every quarter-end snapshot is the same code as today's audit. Nothing to compare yet.</p></section>`;
    }
    if (pts.length < 2) {
      return `<section class="card wide trend-card"><h2>Trend</h2>
        <p class="note">Only one audit of this repository so far. Run <code>bin/trend ${esc(t.target)}</code> to audit how it stood at the end of each of the last eight quarters, then refresh.</p></section>`;
    }
    const base = baseline(pts.filter((p) => p.code != null)) || pts[0];
    const last = pts[pts.length - 1];
    const delta = base.code != null && last.code != null ? last.code - base.code : null;
    const dir = direction(delta);
    const headDates = pts.map((p) => `<th title="${esc(`${p.date} · ${(p.s.sha || '').slice(0, 8)}${p.s.history ? ' · snapshot' : ' · audit'}`)}">${esc(shortLabel(p.date))}</th>`).join('');

    const catRows = CATEGORIES.map((c, ci) => {
      const cells = pts.map((p) => p.rc.cats[ci]);
      if (cells.every((x) => x.pts == null)) return '';
      const a = base.rc.cats[ci].pts, b = last.rc.cats[ci].pts;
      return `<tr><td class="text">${esc(c.label)}${LIVE.has(c.id) ? ' <span class="note">(live site, today only)</span>' : ''}</td>
        ${cells.map((x) => `<td>${x.pts == null ? '<span class="note">·</span>' : gradeBadge(x.letter, catTitle(x))}</td>`).join('')}
        ${changeCell(a, b, 'high', STEADY)}</tr>`;
    }).join('');
    const mmis = pts.map((p) => step(p.s, 'mmi')?.mmi);
    const mmiRow = mmis.some((v) => v != null)
      ? `<tr><td class="text">MMI <span class="note">0–10, reported, not graded</span></td>${mmis.map((v) => `<td>${v == null ? '<span class="note">·</span>' : `<span class="v ${v >= 8 ? 'good' : v >= 4 ? 'warn' : 'bad'}">${num(v, 1)}</span>`}</td>`).join('')}${changeCell(mmis[pts.indexOf(base)], mmis[mmis.length - 1], 'high', 0.05)}</tr>`
      : '';
    const codeRow = `<tr class="code-row"><td class="text"><b>Code grade</b></td>${pts.map((p) => `<td>${p.code == null ? '·' : gradeBadge(gpaLetter(p.code), `GPA ${p.code.toFixed(2)}`)}</td>`).join('')}${changeCell(base.code, last.code, 'high', STEADY)}</tr>`;

    const measureRows = CATEGORIES.filter((c) => !LIVE.has(c.id)).flatMap((c) => {
      const ci = CATEGORIES.indexOf(c);
      return c.measures.map((m, mi) => {
        const vals = pts.map((p) => p.rc.cats[ci].measures[mi]?.value);
        if (vals.every((v) => v == null)) return '';
        const a = base.rc.cats[ci].measures[mi]?.value, b = last.rc.cats[ci].measures[mi]?.value;
        return `<tr><td class="text wrap">${esc(m.label)} <span class="note">${esc(c.label)}</span></td>
          ${pts.map((p) => { const mm = p.rc.cats[ci].measures[mi]; return `<td>${mm?.value == null ? '<span class="note">·</span>' : `<span class="v ${mm.pts >= 3 ? 'good' : mm.pts === 2 ? 'warn' : 'bad'}">${m.fmt(mm.value)}</span>`}</td>`; }).join('')}
          ${changeCell(a, b, m.scale.dir)}</tr>`;
      });
    }).join('');
    const sizeRow = `<tr><td class="text">Production lines of code <span class="note">size, not graded</span></td>${pts.map((p) => `<td>${num(step(p.s, 'size')?.prod?.sloc_total)}</td>`).join('')}<td></td></tr>`;

    return `<section class="card wide trend-card"><h2>Trend <span class="trend-badge ${dir.cls}">${dir.arrow} ${esc(dir.word)}</span>
        <span class="note">code grade ${gpaLetter(base.code)} in ${esc(monthLabel(base.date))} → ${gpaLetter(last.code)} now${delta == null ? '' : ` (${delta > 0 ? '+' : ''}${delta.toFixed(2)})`}</span></h2>
      ${chart(pts)}
      <div class="table-wrap"><table class="trend-table"><thead><tr><th class="text">Category</th>${headDates}<th title="Latest compared with ${esc(monthLabel(base.date))}">Change</th></tr></thead>
        <tbody>${codeRow}${catRows}${mmiRow}</tbody></table></div>
      <details><summary class="note">Measures over time</summary>
        <div class="table-wrap"><table class="trend-table"><thead><tr><th class="text">Measure</th>${headDates}<th>Change</th></tr></thead>
        <tbody>${sizeRow}${measureRows}</tbody></table></div></details>
      <p class="note">Each point is the code on the audited branch at a quarter's end (from <code>bin/trend</code>) or a regular audit, graded with today's thresholds and the same pinned tools. The <b>code grade</b> averages every category except the live-site ones, which only today's audit measures. Advisory counts use today's vulnerability databases, so older code can look worse for flaws found since. Paths are today's <span class="mono">targets.json</span> paths: code that lived elsewhere then isn't counted. Change compares the latest point with ${esc(monthLabel(base.date))}.</p>
    </section>`;
  }

  function bind() {
    document.querySelectorAll('.trend-chart').forEach((el) => {
      const t = DATA.targets.find((x) => x.target === decodeURIComponent((location.hash.match(/^#\/repo\/([^/?]+)/) || [])[1] || ''));
      if (!t) return;
      const pts = points(t);
      const tip = el.querySelector('.tip'), cross = el.querySelector('.cross'), W = Number(el.dataset.w);
      el.querySelectorAll('.hit').forEach((h) => h.addEventListener('mouseenter', () => {
        const p = pts[Number(h.dataset.i)];
        const cx = h.dataset.x;
        cross.setAttribute('x1', cx); cross.setAttribute('x2', cx);
        const worst = p.rc.cats.filter((c) => !LIVE.has(c.id) && c.pts != null).sort((a, b) => a.pts - b.pts)[0];
        tip.innerHTML = `<b>${esc(p.date)}</b> <span class="mono note">${esc((p.s.sha || '').slice(0, 8))}</span>
          <div>Code grade ${p.code == null ? '—' : `${gradeBadge(gpaLetter(p.code))} ${p.code.toFixed(2)}`}</div>
          ${worst ? `<div class="note">Lowest: ${esc(worst.label)} ${esc(worst.letter)}</div>` : ''}
          <div class="note">${p.s.history ? 'Quarter-end snapshot' : 'Regular audit'}</div>`;
        tip.hidden = false;
        const box = el.getBoundingClientRect();
        tip.style.left = `${Math.max(0, Math.min(cx / W * box.width + 10, box.width - 170))}px`;
      }));
      el.addEventListener('mouseleave', () => { tip.hidden = true; cross.setAttribute('x1', -10); cross.setAttribute('x2', -10); });
    });
  }

  return { points, summary, cell, section, bind };
})();
