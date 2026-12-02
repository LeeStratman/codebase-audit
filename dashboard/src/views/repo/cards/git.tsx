// The commit-health card on the People tab: activity, commit habits, authors,
// hotspots and work waiting on other branches.
import { H3, Mono, Note, num, pct } from '@/components/kit';
import { SimpleTable } from '@/components/simple-table';

import { type CardBody, Path, Stat, Stats, kv } from '../parts';

export const GitCard: CardBody = ({ r }) => {
  const w = r.window_stats || {};
  const all = r.all_time || {};
  const authors = kv(w.authors).map(([name, commits]) => [name, num(commits), num(w.lines_changed_by_author?.[name]), num(all.authors?.[name])]);
  const unreleased = Object.entries(r.unreleased || {}).map(([b, v]: [string, any]) => [<Mono>{b}</Mono>, num(v.commits_not_in_audited_ref), v.last_commit]);
  return (
    <>
      <Note className="mt-0 mb-2">{r.window || ''} · {r.history_scope || ''} · all time: {num(all.commits)} commits, {all.first} to {all.last}</Note>
      <Stats>
        <Stat label="Commits (12 mo)">{num(w.commits)}</Stat>
        <Stat label="Active weeks">{num(w.active_weeks)}</Stat>
        <Stat label="Bus factor">{num(w.bus_factor_lines)}</Stat>
        <Stat label="Top author share">{pct(w.top_author_commit_share_pct)}</Stat>
        <Stat label="Median commit size">{num(w.commit_size_lines_median)} lines</Stat>
        <Stat label="Commits over 400 lines">{pct(w.commits_over_400_lines_pct)}</Stat>
        <Stat label="Jira key in message">{pct(w.ticket_ref_pct)}</Stat>
        <Stat label="Message has body">{pct(w.has_body_pct)}</Stat>
        <Stat label="Subject ≤ 72 chars">{pct(w.subject_le_72_chars_pct)}</Stat>
        <Stat label="Fix commits">{pct(w.fix_commit_pct)}</Stat>
        <Stat label="Reverts">{pct(w.revert_commit_pct)}</Stat>
        <Stat label="Merge commits">{pct(w.merge_commit_pct)}</Stat>
      </Stats>
      <div className="mt-2 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="min-w-0">
          <H3>Authors</H3>
          <SimpleTable headers={['Author', 'Commits (12 mo)', 'Lines changed (12 mo)', 'Commits (all time)']} rows={authors} />
        </div>
        <div className="min-w-0">
          <H3>Hotspots (changed often and complex)</H3>
          <SimpleTable
            headers={['File', 'Changes', 'Total CCN', 'Score']}
            rows={(r.hotspots || []).map((h: any) => [<Path file={h.file} />, num(h.changes), num(h.ccn_total), num(h.score)])}
          />
        </div>
      </div>
      {unreleased.length > 0 && (
        <>
          <H3>Unreleased work</H3>
          <SimpleTable headers={['Branch', 'Commits not in audited branch', 'Last commit']} rows={unreleased} />
        </>
      )}
      {r.notes && <Note>{r.notes}</Note>}
    </>
  );
};
