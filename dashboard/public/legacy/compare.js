// Compare contributors: every current contributor, named, side by side on each
// measure. Report-card measures are drawn against the team's middle half and
// median; volume measures as a share of the team total (former colleagues and
// everyone without a profile combined); quarterly series as one line per person.
// Uses esc, num, pct and tipAttrs from app.js.

const Compare = (() => {
  const AREAS = ['Code quality', 'Reliability', 'Testing', 'Process'];
  const PERCENT = new Set(['rework', 'cleanup', 'tests', 'traceability']);
  const POSITION = { strength: 'Strength', typical: 'Typical', growth: 'Growth area' };
  const QUARTERS = 12;
  // Plain-English summary under each chart: what it shows and the catch.
  const EXPLAIN = {
    code_findings: 'How much the audit tools flag in the code this person has in production today, per 1,000 of their lines. Issues are weighted: correctness or security 3, maintainability 2, style 1. Whoever last edited a line owns its issues, so editing old code can inherit them.',
    change_added: 'When this person changes code, how many new issues the tools find afterwards that weren’t there before, per 1,000 lines changed (last 24 months). This is what their changes introduced, not what they inherited.',
    change_removed: 'The other side of the same changes: how many existing issues their changes cleaned up, per 1,000 lines changed. Higher means they tend to leave code better than they found it. Issues in files they deleted are counted under “retired” instead.',
    change_retired: 'Issues that went away because this person deleted the files they were in, per 1,000 lines changed. Retiring an old feature can clear a lot at once, so one change can drive this figure. It’s kept apart from “removed” because the code was deleted, not fixed.',
    defect_rate: 'For every 100 changes this person made, how many were traced to a production bug. Few bugs can be linked to the code that caused them, so this undercounts for everyone.',
    fixes_others: 'For every 100 changes this person made, how many fixed a production bug in code someone else wrote. Higher means more time spent fixing what others shipped.',
    rework: 'Of the code they added in the last 12 months, the share they rewrote themselves within 21 days. Some of this is normal iteration. A high share can mean work went out before it was settled.',
    cleanup: 'Of the code they added in the last 12 months, the share someone else rewrote or deleted within 90 days. Lower means their code tends to stay as written.',
    tests: 'The share of their changes in the last 12 months that also touched test files.',
    traceability: 'The share of their feature-sized changes (20+ lines) in the last 12 months that carry a Jira key, so the work can be traced back to a ticket.',
    prod: 'Of all the code running in production today, the share each person wrote, as git blame credits it. It shows who knows the code now, not who worked hardest. Imported and generated code is left out.',
    added: 'Of every line ever added across these repositories (vendor and build files left out), each person’s share. Lines later deleted or rewritten still count.',
    resolved: 'Each person’s share of all completed Jira issues, weighted by severity (3, 2 or 1) and split evenly when several people worked on one issue.',
    fixed: (spec) => `Each person’s share of the production bugs fixed in code someone else wrote. There are only ${num(spec.total)} such bugs in total, so a single bug moves a share a lot.`,
    'cmp-changes': 'How many changes each person made per quarter. A change is a merged feature branch, or a day’s direct commits on one repository, so one big feature and one small fix both count as one.',
    'cmp-resolved': 'Each line is one person’s severity-weighted Jira issues resolved per quarter. The grey band is where the middle half of the team landed that quarter, so a line above it means more resolved than most.',
    'cmp-defects': 'For each quarter, production defects traced to that person’s changes per 100 changes, averaged over the last four quarters so one bad quarter doesn’t spike the line. Lines falling to 0 near the right are partly because recent bugs haven’t been found yet.',
  };
  const explainFor = (spec) => {
    const e = EXPLAIN[spec.id];
    return e ? `<p class="cmp-explain">${esc(typeof e === 'function' ? e(spec) : e)}</p>` : '';
  };
  const trends = {};               // chart id -> { qs, people, band, digits }

  const fmt = (spec, v) => (v == null ? '—' : spec.format === 'percent' ? pct(v) : num(v, v < 10 ? 2 : 1));
  const basisText = (basis) => (basis || []).map((b) => `${num(b.count)} ${b.unit}`).join(', ');
  const link = (name) => `#/person/${encodeURIComponent(name)}`;

  // ---- one measure: a row per person on a shared scale ----------------------
  /** @param {MeasureSpec} spec @returns {string} */
  function measureChart(spec) {
    const W = 540, L = 170, R = 64, ROW = 26, T = 6;
    const H = T + spec.rows.length * ROW + 18;
    const vals = spec.rows.map((r) => r.value).filter((v) => v != null);
    if (spec.band) vals.push(spec.band.p75);
    const max = (spec.mode === 'share' ? Math.max(...vals, 0) : Math.max(...vals, 0) * 1.1) || 1;
    const x = (v) => L + (W - L - R) * Math.min(1, v / max);
    const y = (i) => T + i * ROW + ROW / 2;
    const top = T, bottom = T + spec.rows.length * ROW;
    const band = spec.mode === 'band' && spec.band
      ? `<rect class="band" x="${x(spec.band.p25)}" y="${top}" width="${Math.max(1, x(spec.band.p75) - x(spec.band.p25))}" height="${bottom - top}" rx="3"/>
         <line class="median" x1="${x(spec.band.median)}" x2="${x(spec.band.median)}" y1="${top}" y2="${bottom}"/>` : '';
    const axis = [0, max / 2, max].map((v) => `<line class="grid" x1="${x(v)}" x2="${x(v)}" y1="${top}" y2="${bottom}"/>
      <text class="axis" x="${x(v)}" y="${H - 4}" text-anchor="middle">${spec.mode === 'share' || spec.format === 'percent' ? `${num(v, 0)}%` : num(v, v < 10 ? 1 : 0)}</text>`).join('');
    const rows = spec.rows.map((r, i) => {
      const name = r.formerPeople != null ? `${r.name} (${r.formerPeople})` : r.name;
      const label = `<text class="cmp-name" x="${L - 10}" y="${y(i) + 4}" text-anchor="end">${esc(name)}</text>`;
      if (r.value == null) return `${label}<text class="cmp-na" x="${L}" y="${y(i) + 4}">not enough data</text>`;
      const tip = [
        spec.mode === 'share' ? `${fmt({}, r.raw)} of ${fmt({}, spec.total)} · ${pct(r.value)} of the team` : `${fmt(spec, r.value)}`,
        r.position ? `Position: ${POSITION[r.position]}` : '',
        r.basis?.length ? `Measured from ${basisText(r.basis)}` : '',
        spec.band ? `Team median ${fmt(spec, spec.band.median)}, middle half ${fmt(spec, spec.band.p25)}–${fmt(spec, spec.band.p75)} (${spec.band.n} people)` : '',
      ].filter(Boolean).join('\n');
      const mark = spec.mode === 'share'
        ? `<rect class="cmp-bar${r.formerPeople != null || r.other ? ' former' : ''}" x="${L}" y="${y(i) - 6}" width="${Math.max(2, x(r.value) - L)}" height="12" rx="4"/>`
        : `<circle class="cmp-dot" cx="${x(r.value)}" cy="${y(i)}" r="6"/>`;
      const end = spec.mode === 'share' ? x(r.value) : x(r.value) + 6;
      return `<g class="cmp-row"${tipAttrs(name, tip)}>
        <rect class="hit" x="0" y="${y(i) - ROW / 2}" width="${W}" height="${ROW}"/>
        ${label}${mark}<text class="cmp-val" x="${end + 6}" y="${y(i) + 4}">${spec.mode === 'share' ? pct(r.value) : fmt(spec, r.value)}</text></g>`;
    }).join('');
    const dir = spec.better === 'low' ? 'Lower is better' : spec.better === 'high' ? 'Higher is better' : 'Volume, not a score';
    const tableRows = spec.rows.map((r) => [
      r.formerPeople != null || !CONTRIB.people.some((p) => p.name === r.name) ? esc(r.name) : `<a href="${link(r.name)}">${esc(r.name)}</a>`,
      spec.mode === 'share' ? `${fmt({}, r.raw)} (${pct(r.value)})` : r.value == null ? 'not enough data' : fmt(spec, r.value),
      esc(r.position ? POSITION[r.position] : ''), esc(basisText(r.basis))]);
    return `<div class="cmp-chart">
      <h3>${esc(spec.label)}</h3>
      <p class="note cmp-dir">${dir}${spec.mode === 'band' && !spec.band ? ' · no team band: too few people with enough data' : ''}</p>
      ${explainFor(spec)}
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.label)}">${axis}${band}${rows}</svg>
      <details><summary class="note">Table view</summary>${table(['Contributor', spec.mode === 'share' ? 'Value (share)' : 'Value', 'Position', 'Measured from'], tableRows, { text: [3], wrap: [3] })}</details>
    </div>`;
  }

  // ---- one quarterly series: a line per person over the team band ----------
  /** @param {TrendSpec} spec @returns {string} */
  function trendChart(spec) {
    const W = 560, H = 230, L = 40, R = 110, T = 12, B = 28;
    const qs = [...new Set(spec.series.flatMap((s) => s.points.map((p) => p.quarter)))].sort().slice(-QUARTERS);
    const bmap = new Map((spec.band || []).map((b) => [b.quarter, b]));
    const get = (s, q) => s.points.find((p) => p.quarter === q)?.value;
    const vals = qs.flatMap((q) => [...spec.series.map((s) => get(s, q)), bmap.get(q)?.p75]).filter((v) => v != null);
    if (!qs.length || !vals.length) return `<section class="card"><h2>${esc(spec.label)}</h2><p class="note">Not enough data yet.</p></section>`;
    const max = Math.max(...vals) * 1.1 || 1;
    const x = (i) => L + (qs.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (qs.length - 1));
    const y = (v) => T + (H - T - B) * (1 - v / max);
    const ticks = [0, max / 2, max].map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" class="axis" text-anchor="end">${num(v, v < 10 ? 1 : 0)}</text>`).join('');
    const bq = qs.map((q, i) => [i, bmap.get(q)]).filter(([, b]) => b);
    const band = bq.length > 1
      ? `<path class="band" d="M${bq.map(([i, b]) => `${x(i)},${y(b.p75)}`).join('L')}L${bq.slice().reverse().map(([i, b]) => `${x(i)},${y(b.p25)}`).join('L')}Z"/>
         <path class="median" d="M${bq.map(([i, b]) => `${x(i)},${y(b.median)}`).join('L')}"/>` : '';
    const direct = spec.series.length <= 4;
    const ends = [];
    const lines = spec.series.map((s, k) => {
      const pts = qs.map((q, i) => [i, get(s, q)]).filter(([, v]) => v != null);
      if (!pts.length) return '';
      const [li, lv] = pts[pts.length - 1];
      ends.push({ k, name: s.name, y: y(lv), x: x(li) });
      return `<path class="cmp-line c${k + 1}" d="M${pts.map(([i, v]) => `${x(i)},${y(v)}`).join('L')}"/>
        <circle class="cmp-end c${k + 1}" cx="${x(li)}" cy="${y(lv)}" r="4"/>`;
    }).join('');
    // direct labels at the line ends, nudged apart so they don't collide
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
    const floor = H - B - 4;                   // keep labels above the quarter axis
    for (let i = ends.length - 1; i >= 0; i--) ends[i].y = Math.min(ends[i].y, i === ends.length - 1 ? floor : ends[i + 1].y - 13);
    const labels = direct ? ends.map((e) => `<text class="cmp-name" x="${W - R + 8}" y="${e.y + 4}">${esc(e.name)}</text>`).join('') : '';
    const qlabels = qs.map((q, i) => ((qs.length - 1 - i) % Math.ceil(qs.length / 6) === 0) ? `<text x="${x(i)}" y="${H - 8}" class="axis" text-anchor="middle">${esc(q)}</text>` : '').join('');
    const hits = qs.map((q, i) => `<rect class="hit" x="${x(i) - (W - L - R) / qs.length / 2}" y="${T}" width="${(W - L - R) / qs.length}" height="${H - T - B}" data-i="${i}"/>`).join('');
    trends[spec.id] = { qs, spec, get, bmap, W };
    const legend = spec.series.map((s, k) => `<span><i class="sw cmp-sw c${k + 1}"></i>${esc(s.name)}</span>`).join('')
      + (spec.band ? '<span><i class="sw med"></i>Team median</span><span><i class="sw band"></i>Middle half of the team</span>' : '');
    const d = spec.digits ?? 1;
    const head = ['Quarter', ...spec.series.map((s) => esc(s.name)), ...(spec.band ? ['Team median', 'Middle half'] : [])];
    const rows = qs.slice().reverse().map((q) => [esc(q), ...spec.series.map((s) => num(get(s, q), d)),
      ...(spec.band ? [bmap.get(q) ? num(bmap.get(q).median, d) : '—', bmap.get(q) ? `${num(bmap.get(q).p25, d)}–${num(bmap.get(q).p75, d)}` : '—'] : [])]);
    return `<section class="card chart-card"><h2>${esc(spec.label)}</h2>
      ${explainFor(spec)}
      <div class="legend">${legend}</div>
      <div class="chart cmp-trend" data-cmp="${spec.id}">
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.label)}">${ticks}${band}${lines}${labels}${qlabels}<line class="cross" y1="${T}" y2="${H - B}" x1="-10" x2="-10"/>${hits}</svg>
        <div class="tip" hidden></div>
      </div>
      <p class="note">${spec.note}</p>
      <details><summary class="note">Table view</summary>${table(head, rows)}</details>
    </section>`;
  }

  // ---- data: the specs the charts draw from ---------------------------------
  function bandSpecs(contrib) {
    const people = contrib.people;
    const first = people[0]?.report_card?.measures || [];
    return first.map((m) => ({
      id: m.id, label: m.label, area: m.area, better: m.better, mode: 'band', band: m.band, total: null,
      format: PERCENT.has(m.id) ? 'percent' : 'number',
      rows: people.map((p) => {
        const pm = p.report_card.measures.find((x) => x.id === m.id) || {};
        return { name: p.name, value: pm.value ?? null, basis: pm.basis || [], position: pm.position ?? null };
      }),
    }));
  }

  function shareSpec(id, label, rowsIn, total) {
    if (!total) return null;
    // one order on every chart: people by name, the combined group last
    rowsIn = rowsIn.slice().sort((a, b) => (a.formerPeople != null) - (b.formerPeople != null) || a.name.localeCompare(b.name));
    const named = rowsIn.filter((r) => r.formerPeople == null);
    const rows = rowsIn.map((r) => ({ ...r, value: Math.round(1000 * r.raw / total) / 10, basis: [], position: null }));
    if (!rowsIn.some((r) => r.formerPeople != null)) {
      const rest = total - named.reduce((a, r) => a + r.raw, 0);
      if (rest > 0.05) rows.push({ name: 'Everyone else', raw: rest, value: Math.round(1000 * rest / total) / 10, formerPeople: undefined, basis: [], position: null, other: true });
    }
    return { id, label, better: null, mode: 'share', band: null, total, format: 'number', rows };
  }

  function volumeSpecs(contrib) {
    const cc = contrib.team.code_contribution;
    const vt = contrib.team.volume_totals;
    const row = (r, key) => ({ name: r.people != null ? r.name : r.name, raw: r[key], formerPeople: r.people ?? undefined });
    const people = contrib.people;
    return [
      cc && shareSpec('prod', 'Lines in production today', cc.rows.map((r) => row(r, 'lines_in_production')), cc.lines_in_production),
      cc && shareSpec('added', 'Lines added (all time)', cc.rows.map((r) => row(r, 'lines_added')), cc.lines_added),
      vt ? shareSpec('resolved', 'Issues resolved (weighted, all time)', people.map((p) => ({ name: p.name, raw: p.issues_resolved_weighted })), vt.issues_resolved_weighted) : 'missing',
      vt ? shareSpec('fixed', 'Production bugs fixed in code others wrote (all time)', people.map((p) => ({ name: p.name, raw: p.production_bugs_fixed_in_others_code })), vt.production_bugs_fixed_in_others_code) : 'missing',
    ];
  }

  function trendSpecs(contrib) {
    const series = (key) => contrib.people.map((p) => ({ name: p.name, points: p.by_quarter.map((q) => ({ quarter: q.quarter, value: q[key] })) }));
    const bands = contrib.team.bands || {};
    return [
      { id: 'cmp-changes', label: 'Changes per quarter', better: null, series: series('changes'), band: null, digits: 0,
        note: 'Volume, not a score. No team band.' },
      { id: 'cmp-resolved', label: 'Issues resolved per quarter (weighted)', better: 'high', series: series('issues_resolved_weighted'), band: bands.issues_resolved_weighted || null,
        note: 'Severity 3/2/1, split across contributors. Band: everyone active that quarter, former colleagues included.' },
      { id: 'cmp-defects', label: 'Production defects per 100 changes (rolling 4 quarters)', better: 'low', series: series('defects_per_100_changes_4q'), band: bands.defects_per_100_changes_4q || null,
        note: 'Lower is better. Counted in the quarter the defect was introduced, so recent quarters can still rise.' },
    ];
  }

  // ---- the page ---------------------------------------------------------------
  function page(contrib) {
    const specs = bandSpecs(contrib);
    const groups = AREAS.map((area) => {
      const ms = specs.filter((s) => s.area === area);
      return ms.length ? `<section class="card wide"><h2>${esc(area)}</h2><div class="cmp-grid">${ms.map(measureChart).join('')}</div></section>` : '';
    }).join('');
    const vol = volumeSpecs(contrib).filter(Boolean).map((s) => s === 'missing'
      ? '<div class="cmp-chart"><p class="note">Re-run <code>bin/contributors analyze</code> to add issues resolved and bugs fixed.</p></div>' : measureChart(s));
    return `
      <p class="sub">${num(contrib.people.length)} current contributors · generated ${esc(new Date(contrib.generated).toLocaleString())}</p>
      <div class="callout">Every current contributor, named, side by side. These numbers start a conversation; they are not a verdict. Each one comes from a narrow slice of the work, and difficulty, reviews, mentoring and design work don’t show up here. Hover a value to see what it was measured from. A small basis is a weak signal.</div>
      <div class="legend cmp-legend"><span><i class="sw cmp-sw dot"></i>Contributor</span><span><i class="sw med"></i>Team median</span><span><i class="sw band"></i>Middle half of the team (everyone with enough data, former colleagues included)</span></div>
      <div class="grid">
        ${groups}
        <section class="card wide"><h2>Volume</h2>
          <div class="cmp-grid">${vol.join('')}</div>
          <p class="note">Share of the team total. Former colleagues and anyone without a profile are combined. Volume says nothing about difficulty or quality.</p>
        </section>
        ${trendSpecs(contrib).map(trendChart).join('')}
      </div>`;
  }

  function bind() {
    document.querySelectorAll('.cmp-trend').forEach((el) => {
      const c = trends[el.dataset.cmp];
      const tip = el.querySelector('.tip');
      const cross = el.querySelector('.cross');
      const d = c.spec.digits ?? 1;
      el.querySelectorAll('.hit').forEach((h) => {
        h.addEventListener('mouseenter', () => {
          const q = c.qs[Number(h.dataset.i)];
          const cx = Number(h.getAttribute('x')) + Number(h.getAttribute('width')) / 2;
          cross.setAttribute('x1', cx); cross.setAttribute('x2', cx);
          const b = c.bmap.get(q);
          tip.innerHTML = `<b>${esc(q)}</b>${c.spec.series.map((s, k) => `<div><i class="sw cmp-sw c${k + 1}"></i>${esc(s.name)} ${num(c.get(s, q), d)}</div>`).join('')}`
            + (b ? `<div><i class="sw med"></i>median ${num(b.median, d)}</div><div><i class="sw band"></i>middle half ${num(b.p25, d)}–${num(b.p75, d)}</div>` : '');
          tip.hidden = false;
          const box = el.getBoundingClientRect();
          tip.style.left = `${Math.min(cx / c.W * box.width + 10, box.width - 170)}px`;
        });
      });
      el.addEventListener('mouseleave', () => { tip.hidden = true; cross.setAttribute('x1', -10); cross.setAttribute('x2', -10); });
    });
  }

  return { page, bind };
})();
