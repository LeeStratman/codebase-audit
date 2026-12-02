// "Code smells" card on the repository page: Fowler and Beck's design
// smells from the audit's smells step (lib/smells.py). Loaded before app.js
// and uses its helpers (esc, num, pct, stat, table, path, tipAttrs) at render time.
'use strict';

const Smells = (() => {
  const KINDS = [
    { id: 'long_function', label: 'Long functions', why: 'Hard to read, test and reuse. Split into smaller functions that each do one thing.' },
    { id: 'large_class', label: 'Large classes', why: 'A class doing too many jobs. Every change touches it, and it is hard to test alone. Extract the separate responsibilities.' },
    { id: 'long_parameter_list', label: 'Long parameter lists', why: 'Callers have to know too much, and arguments get passed in the wrong order. Group them into a parameter object or pass the object they come from.' },
    { id: 'data_clump', label: 'Data clumps', why: 'The same values always travel together: a concept that has no name yet. Introduce a value object (e.g. a Donor or Address) and pass that.' },
    { id: 'mysterious_name', label: 'Mysterious names', why: 'A name that doesn\'t say what it holds makes the reader work it out, and makes the code harder to search. Rename it.' },
    { id: 'change_coupling', label: 'Change coupling', why: 'Files in different folders that nearly always change together (shotgun surgery): one change needs edits in several places. Move what they share together, or make one own it.' },
  ];

  const fn = (f) => `<span class="mono">${esc(f.function)}</span>`;
  const ROWS = {
    long_function: (r) => table(['Function', 'File', 'Lines'], r.map((f) => [fn(f), path(f.file, f.line), num(f.nloc)]), { text: [1] }),
    large_class: (r) => table(['Class', 'File', 'Lines', 'Methods'], r.map((c) => [`<span class="mono">${esc(c.class)}</span>`, path(c.file, c.line), num(c.nloc), num(c.methods)]), { text: [1] }),
    long_parameter_list: (r) => table(['Function', 'File', 'Parameters'], r.map((f) => [fn(f), path(f.file, f.line), `${num(f.params)} <span class="note">${esc(f.names.join(', '))}</span>`]), { text: [1, 2], wrap: [2] }),
    data_clump: (r) => table(['Parameters that travel together', 'Functions', 'For example'], r.map((c) => [`<span class="mono">${esc(c.params.join(', '))}</span>`,
      `${num(c.functions)} <span class="note">in ${num(c.files)} file${c.files === 1 ? '' : 's'}</span>`,
      c.examples.slice(0, 3).map((e) => `${fn(e)} ${path(e.file, e.line)}`).join('<br>')]), { text: [2], wrap: [0, 2] }),
    mysterious_name: (r) => table(['Function', 'File', 'Names'], r.map((m) => [fn(m), path(m.file, m.line), `<span class="mono">${esc(m.names.join(', '))}</span>`]), { text: [1, 2] }),
    change_coupling: (r) => table(['File', 'Changes with', 'Together', 'Share'], r.map((c) => [path(c.a), path(c.b), num(c.together), pct(c.share_pct)]), { text: [1] }),
  };

  function card(r) {
    const c = r.counts || {};
    const th = r.thresholds || {};
    const stats = KINDS.map((k) => `<div class="stat"${tipAttrs(k.label, `${th[k.id] ? `Counted: ${th[k.id]}.` : ''}\n\n${k.why}`)}><div class="label">${esc(k.label)}</div><div class="value">${num(c[k.id])}</div></div>`).join('');
    const sections = KINDS.filter((k) => (r.top?.[k.id] || []).length).map((k) => `<div class="smell">
        <h3>${esc(k.label)} <span class="note">${num(c[k.id])} · ${esc(th[k.id] || '')}</span></h3>
        <p class="note smell-why">${esc(k.why)}</p>
        ${ROWS[k.id](r.top[k.id])}
        ${c[k.id] > r.top[k.id].length ? `<p class="note">Showing ${r.top[k.id].length} of ${num(c[k.id])}.</p>` : ''}
      </div>`).join('');
    const hubs = r.top?.hub_files || [];
    const also = [
      r.also?.duplicated_code != null ? `Duplicated code (graded under Duplication): ${num(r.also.duplicated_code)} blocks.` : '',
      r.also?.lazy_class ? `${num(r.also.lazy_class)} lazy class${r.also.lazy_class === 1 ? '' : 'es'} (one method of ${'≤'}5 lines), listed but not counted.` : '',
      hubs.length ? `Left out of change coupling as hub files (in over a quarter of commits): ${hubs.map((h) => `<span class="mono">${esc(h.file)}</span> ${pct(h.share_pct)}`).join(', ')}.` : '',
      ...Object.entries(r.not_measured || {}).map(([k, v]) => `Not measured: ${esc(k.replace(/_/g, ' '))} (${esc(v)}).`),
    ].filter(Boolean);
    return `<div class="stats">
        ${stat('Smells per 1,000 lines', r.per_kloc == null ? '—' : num(r.per_kloc, 2))}${stat('Total', num(r.total))}
        ${stat('Functions with a smell', pct(r.functions_with_smell_pct))}
      </div>
      <div class="stats smell-stats">${stats}</div>
      ${sections || '<p class="note">No smells found by these heuristics.</p>'}
      ${also.length ? `<p class="note">${also.join(' ')}</p>` : ''}
      <p class="note">Smells are design weaknesses, not bugs (Fowler and Beck, <i>Refactoring</i>): each is a prompt to look, and some will be deliberate. Framework-imposed signatures (WordPress hooks, Slim handlers) are left out of data clumps; the list is in <code>config/smells.json</code>.</p>`;
  }

  return { KINDS, card };
})();
