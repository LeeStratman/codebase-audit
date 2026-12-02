// "Comments" card on the repository page: commented-out code, TODO/FIXME/HACK
// markers and their age, and doc comments that don't match their function,
// from the audit's comments step (lib/comments.py). Shown for context, not
// graded. Loaded before app.js and uses its helpers (esc, num, stat, table,
// path, tipAttrs) at render time.
'use strict';

const Comments = (() => {
  const PROBLEMS = {
    renamed: 'a parameter was renamed',
    documented_not_in_signature: 'documents a parameter the function doesn\'t have',
    undocumented_parameter: 'leaves a parameter out',
  };
  const age = (days) => (days == null ? 'unknown' : days < 60 ? `${num(days)} days` : days < 730 ? `${num(days / 30.4, 0)} months` : `${num(days / 365.25, 1)} years`);
  const params = (names) => (names.length ? `<span class="mono">${esc(names.map((n) => (n === '*' ? '{…}' : n)).join(', '))}</span>` : '<span class="note">none</span>');

  function section(title, count, shown, why, body) {
    return `<div class="smell">
        <h3>${esc(title)} <span class="note">${num(count)}</span></h3>
        <p class="note smell-why">${esc(why)}</p>
        ${body}
        ${count > shown ? `<p class="note">Showing ${num(shown)} of ${num(count)}.</p>` : ''}
      </div>`;
  }

  function card(r) {
    const co = r.commented_out || {};
    const dm = r.doc_mismatches || {};
    const mk = r.markers || {};
    const ages = r.marker_ages || {};
    const top = r.top || {};
    const dated = !ages.status;
    const kinds = Object.entries(mk.by_kind || {}).filter(([, n]) => n);
    const kindNote = kinds.length > 1 ? kinds.map(([k, n]) => `${num(n)} ${k}`).join(', ') : '';

    const sections = [
      top.commented_out?.length ? section('Commented-out code', co.blocks, top.commented_out.length,
        'Old code kept in comments "just in case". Version control already keeps it; delete it so readers don\'t have to work out whether it still matters.',
        table(['Location', 'Lines'], top.commented_out.map((b) => [path(b.file, b.end_line > b.line ? `${b.line}–${b.end_line}` : b.line), num(b.lines)]))) : '',
      top.markers?.length ? section('Oldest TODO, FIXME and HACK markers', mk.total, top.markers.length,
        'A marker is a promise to come back. Old ones have usually been forgotten: do the work, open a ticket for it, or delete the note.',
        table(['Location', 'Kind', 'Written', 'Age'], top.markers.map((m) => [path(m.file, m.line), esc(m.kind), m.date ? esc(m.date) : '<span class="note">unknown</span>', age(m.age_days)]))) : '',
      top.doc_mismatches?.length ? section('Doc comments that don\'t match their function', dm.functions, top.doc_mismatches.length,
        'A doc comment that names the wrong parameters misleads every reader and editor tooltip. Update it to match the function.',
        table(['Function', 'File', 'Documented', 'Actual', 'Problem'], top.doc_mismatches.map((d) => [`<span class="mono">${esc(d.function)}</span>`, path(d.file, d.line),
          params(d.documented), params(d.actual), esc(d.problems.map((p) => PROBLEMS[p] || p).join('; '))]), { text: [1, 2, 3, 4], wrap: [4] })) : '',
    ].join('');

    const ageStats = !dated ? stat('Marker ages', '—')
      : `${stat('Median marker age', mk.total ? age(ages.median_days) : '—')}${stat('Under a year', num(ages.under_1_year))}${stat('1–3 years', num(ages.years_1_to_3))}${stat('Over 3 years', num(ages.over_3_years))}`;
    return `<div class="stats">
        ${stat('Commented-out lines', num(co.lines))}${stat('Per 1,000 lines', co.per_kloc == null ? '—' : num(co.per_kloc, 2))}
        ${stat('Mismatched doc comments', num(dm.functions))}${stat('Markers', `${num(mk.total)}${kindNote ? ` <span class="note">${esc(kindNote)}</span>` : ''}`)}
      </div>
      <div class="stats smell-stats">${ageStats}</div>
      ${sections || '<p class="note">No commented-out code, markers or mismatched doc comments found.</p>'}
      ${!dated ? `<p class="note">Marker ages not measured: ${esc(ages.reason || '')}.</p>` : ages.unknown ? `<p class="note">${num(ages.unknown)} marker${ages.unknown === 1 ? '' : 's'} couldn't be dated from git.</p>` : ''}
      <p class="note">Shown for context; none of this is graded. Heuristics: a comment line counts as code when it reads like a statement, and examples ("e.g.", "Usage:") and doc comments are left out. Marker ages are measured from the audited commit's date. The comments' wording isn't stored in the report: follow the file and line to read them.</p>`;
  }

  return { card };
})();
