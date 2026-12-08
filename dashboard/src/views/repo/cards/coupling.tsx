// Class coupling, inside the Architecture card: each pair of classes scored on how it
// is linked in code (information sharing) and on how often it changed together in
// the history window (lifecycle). The audit's architecture step carries it as
// `coupling` (lib/audit.py coupling_facts).
import { Fold, H3, Mono, Muted, Note, Tiles, num, plural } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import type { Summary } from '@/lib/store';

/** Loosest to tightest, as the viewer ranks them (information-sharing.ts LINK_KINDS). */
const LINK_LABEL: Record<string, string> = {
  'names-type': 'names its type', event: 'event', calls: 'calls', 'calls-route': 'calls its REST route', creates: 'creates', 'shares-data': 'shares a table', inherits: 'inherits',
};
const CATEGORY_LABEL: Record<string, string> = { hidden: 'Hidden', confirmed: 'Linked', stable: 'Stable' };

/** The class's own name, with its namespace and file on hover: full PHP namespaces would push the numbers off the
 *  table. A name with no namespace (a TS interface such as `Props`) shows its file, to tell it apart. */
const Unit = ({ name, file }: { name: string; file?: string }) => {
  const short = (name === file ? name.split('/') : name.split('\\')).pop() || name;
  return (
    <span title={[name, file].filter((x, i) => x && (i === 0 || x !== name)).join('\n')}>
      <Mono>{short}</Mono>
      {file && file !== name && short === name && <Muted> ({file.split('/').pop()})</Muted>}
    </span>
  );
};

/** "calls 3 · creates 1": every kind of link between the pair, tightest last as ranked */
function Links({ links }: { links?: Record<string, number> }) {
  const kinds = Object.keys(LINK_LABEL).filter((k) => links?.[k]);
  if (!kinds.length) return <Muted>none</Muted>;
  return <>{kinds.map((k) => `${LINK_LABEL[k]} ${num(links![k])}`).join(' · ')}</>;
}

export function CouplingSection({ c }: { c: Summary | undefined }) {
  if (!c) return null;
  if (c.not_measured) return (<><H3>Coupling</H3><Note>Coupling not measured: {c.not_measured.coupling}</Note></>);
  if (!c.commits) return (<><H3>Coupling</H3><Note>No code changed between {c.window?.since} and {c.window?.until}, so there is no history to compare classes by.</Note></>);
  const pairs = (c.top_pairs || []) as Summary[];
  const together = pairs.filter((p) => p.category !== 'stable');
  const stable = pairs.filter((p) => p.category === 'stable');
  const t = c.thresholds || {};
  const pairRow = (p: Summary) => [
    CATEGORY_LABEL[p.category] || p.category,
    <><Unit name={p.a} file={p.a_file} /> <Muted>↔</Muted> <Unit name={p.b} file={p.b_file} /></>,
    num(p.together), `${num(p.share_pct, 0)}%`, <Links links={p.links} />,
  ];
  return (
    <>
      <H3>Coupling</H3>
      <Tiles>
        <MetricTile label="Hidden coupling" value={num(c.hidden)} band={c.hidden ? 'warn' : 'na'}
          meaning="change together, no link in code: an unwritten rule they share" />
        <MetricTile label="Linked and changing together" value={num(c.confirmed)} meaning="the code shows why; check the link is needed" />
        <MetricTile label="Stable links" value={num(c.stable)} meaning="linked, but rarely change together: cheap coupling" />
      </Tiles>
      <SimpleTable
        headers={['', 'Classes', 'Together', 'Share', 'Links in code']}
        rows={together.map(pairRow)}
        text={[1, 4]} wrap={[1, 4]} empty="No pairs of classes change together often enough to count."
      />
      {stable.length > 0 && (
        <Fold label={`${num(c.stable)} ${plural(c.stable, 'stable link')} (tightest first)`}>
          <SimpleTable headers={['', 'Classes', 'Together', 'Share', 'Links in code']} rows={stable.map(pairRow)} text={[1, 4]} wrap={[1, 4]} />
        </Fold>
      )}
      {(c.top_units || []).length > 0 && (
        <Fold label="Most coupled classes">
          <SimpleTable
            headers={['Class', 'Changes', 'Changes with', 'Linked to']}
            rows={(c.top_units as Summary[]).map((u) => [<Unit name={u.unit} file={u.file} />, num(u.changes), num(u.change_partners), num(u.code_partners)])}
            text={[0]}
          />
        </Fold>
      )}
      <Note>
        Over {num(c.commits)} commits from {c.window?.since} to {c.window?.until}. Two classes change together when they changed in the same
        commit {num(t.minTogether)}+ times, in {num(100 * (t.minShare ?? 0), 0)}%+ of the less-changed one's commits; stable means linked, both
        changed {num(t.stableMinChanges)}+ times, together under {num(100 * (t.stableMaxShare ?? 0), 0)}%.
        {c.shared_files ? ` ${num(c.shared_files)} ${plural(c.shared_files, 'file')} with several classes ${c.shared_files === 1 ? 'is' : 'are'} measured as one unit each, since history only shows which files changed.` : ''}
        {(c.hub_files || []).length ? ` Left out as hub files: ${(c.hub_files as string[]).join(', ')}.` : ''}
      </Note>
    </>
  );
}
