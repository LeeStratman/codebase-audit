// The cards below the queue: leads per repository, possible fixes for bugs
// with no linked commit, and how reliable the leads have proved.
import { FoldCard } from '@/components/fold-card';
import { SimpleTable } from '@/components/simple-table';
import type { Dataset, Summary } from '@/lib/store';

import { DETECTORS, share } from './model';

const n = (v: number | null | undefined, digits?: number) => (v == null ? '–' : v.toLocaleString(undefined, digits != null ? { maximumFractionDigits: digits } : {}));
const Note = ({ children }: { children: React.ReactNode }) => <p className="mt-2 text-fine text-muted-foreground">{children}</p>;
const H3 = ({ children }: { children: React.ReactNode }) => <h3 className="mt-4 mb-2 text-label font-semibold uppercase tracking-wide text-muted-foreground first:mt-0">{children}</h3>;

export function ByRepoCard({ data, onPick }: { data: Dataset; onPick: (repo: string) => void }) {
  const ts = [...(data.bugrisk?.targets || [])].sort((x, y) => ((y.leads.high || 0) * 1000 + (y.leads.medium || 0)) - ((x.leads.high || 0) * 1000 + (x.leads.medium || 0)));
  if (!ts.length) return null;
  return (
    <FoldCard title="Leads by repository" note="Click a name to filter the queue to it.">
      <SimpleTable
        headers={['Repository', 'kloc', 'High', 'Medium', 'Low', 'Likely per kloc']}
        rows={ts.map((t: Summary) => [
          <button type="button" className="cursor-pointer text-link underline-offset-4 hover:underline" onClick={() => onPick(t.target)}>{t.target}</button>,
          n(t.kloc), n(t.leads.high || 0), n(t.leads.medium || 0), n(t.leads.low || 0), t.likely_per_kloc ?? '–',
        ])}
      />
    </FoldCard>
  );
}

export function SuggestionsCard({ data }: { data: Dataset }) {
  const s: Summary[] = data.contributors?.triage?.fix_suggestions || [];
  if (!s.length) return null;
  return (
    <FoldCard title="Possible fixes for bugs with no linked commit" note={`${n(new Set(s.map((x) => x.bug_key)).size)} bugs`}>
      <SimpleTable
        headers={['Bug', 'Bug summary', 'Repository', 'Commit', 'Date', 'Subject', 'Match']}
        text={[1, 2, 3, 4, 5]}
        wrap={[1, 5]}
        rows={s.map((x) => [
          <span className="font-mono">{x.bug_key}</span>, x.bug_summary || '', x.target,
          <span className="font-mono">{x.sha.slice(0, 8)}</span>, x.date, x.subject, n(x.score, 2),
        ])}
      />
      <Note>Unkeyed fix-like commits made while the bug was open whose subject shares words with its summary. Confirm by adding the Jira key to the commit or branch going forward.</Note>
    </FoldCard>
  );
}

function verdict(b: Summary) {
  const names: Record<string, string> = { churn_only: 'churn', past_fixes_only: 'past fixes', size_only: 'size' };
  const best = Object.keys(names).sort((x, y) => (b[y].auc || 0) - (b[x].auc || 0))[0];
  const few = b.test_fixed < 50 ? ` Only ${b.test_fixed} fixed files to test against, so read this loosely.` : '';
  return (b.model.auc || 0) > (b[best].auc || 0) + 0.02
    ? <><b>The combined model beats every single signal</b> (best alone: {names[best]}).{few}</>
    : <><b>The combined model doesn’t beat {names[best]} alone</b>, so ranking files by {names[best]} is as good and simpler to explain.{few}</>;
}

export function ReliabilityCard({ data }: { data: Dataset }) {
  const D = data.bugrisk;
  if (!D) return null;
  const h = D.hotspots?.status === 'ok' ? D.hotspots : null;
  const b = h?.backtest;
  const prec = Object.entries((D.precision || {}) as Record<string, Summary>).filter(([, p]) => p.checked);
  const checked = prec.reduce((a, [, p]) => a + p.checked, 0);
  const real = prec.reduce((a, [, p]) => a + p.real, 0);
  return (
    <FoldCard
      title="How reliable are these leads?"
      note={<>{checked ? `${real} of ${checked} checked so far were real bugs.` : 'No leads checked yet.'} Open for each detector’s hit rate and the file-risk model.</>}
    >
      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <H3>Detector hit rate</H3>
          {prec.length ? (
            <SimpleTable
              headers={['Detector', 'Checked', 'Real', 'Not a bug', 'Precision']}
              rows={prec.map(([k, p]) => [DETECTORS[k] || k, n(p.checked), n(p.real), n(p.not_a_bug), p.precision == null ? '–' : share(p.precision)])}
            />
          ) : <Note>Record leads in <code className="font-mono">data/bugrisk-triage.json</code> to measure this.</Note>}
        </div>
        <div>
          <H3>Does the file-risk ranking predict fixes?</H3>
          {b ? (
            <>
              <p className="mb-2 text-fine text-muted-foreground">{verdict(b)}</p>
              <SimpleTable
                headers={['Ranking', 'AUC', 'Top 10% hold', 'Top 20% hold']}
                rows={[['Risk model', 'model'], ['Past fixes only', 'past_fixes_only'], ['Churn only', 'churn_only'], ['Size only', 'size_only']]
                  .map(([name, k]) => [name, b[k].auc ?? '–', share(b[k].top10_captures), share(b[k].top20_captures)])}
              />
              <Note>
                AUC 0.5 is chance, 1.0 perfect. Fitted on production snapshots {(b.train_snapshots || []).map((x: string) => x.slice(1)).join(', ')} ago;
                tested on {(b.test_snapshots || []).map((x: string) => x.slice(1)).join(', ')} ago ({b.test_fixed} of {b.test_files} file-snapshots later fixed).
              </Note>
            </>
          ) : <Note>{D.hotspots?.reason || 'Not run.'}</Note>}
        </div>
      </div>
      {h && (
        <>
          <H3>Riskiest files now</H3>
          <SimpleTable
            headers={['Repository', 'File', 'Risk', 'Churn 12m', 'Fixes 24m', 'Complexity', 'Open leads']}
            text={[1]}
            rows={h.top.map((x: Summary) => [
              x.target, <code className="font-mono">{x.path}</code>, share(x.risk), n(x.churn_12m), n(x.fixes_24m), n(x.ccn_sum),
              (Object.values(x.leads || {}) as number[]).reduce((s, v) => s + v, 0) || '',
            ])}
          />
          <Note>Risk is the model’s chance that a fix touches the file in the next {D.config?.hotspots?.horizon_months} months.</Note>
        </>
      )}
    </FoldCard>
  );
}
