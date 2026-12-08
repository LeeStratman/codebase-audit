// Live-site step cards: Lighthouse and the accessibility crawl.
import { Fold, Grid, H3, Mono, Muted, Note, type Tone, Tiles, ToneBadge, num, pct } from '@/components/kit';
import { type Band, MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import type { Summary } from '@/lib/store';

import type { CardBody } from '../parts';

const Ext = ({ href, children, mono }: { href: string; children: React.ReactNode; mono?: boolean }) => (
  <a href={href} target="_blank" rel="noopener" className={mono ? 'font-mono text-[0.92em] text-link underline-offset-4 hover:underline' : 'text-link underline-offset-4 hover:underline'}>{children}</a>
);

// ---- accessibility crawl ---------------------------------------------------------

const IMPACT: Record<string, Tone> = { critical: 'bad', serious: 'bad', moderate: 'warn', minor: 'info' };
const Impact = ({ v }: { v: string }) => <ToneBadge tone={IMPACT[v] ?? 'info'}>{v}</ToneBadge>;
const short = (u: string) => { try { return new URL(u).pathname; } catch { return u; } };
const Rule = ({ x }: { x: Summary }) => (x.help_url ? <Ext href={x.help_url}>{x.help}</Ext> : <>{x.help}</>);
const wcag = (x: Summary) => ((x.wcag || []) as string[]).filter((t) => /^wcag\d{3,}/.test(t)).map((t) => t.replace(/^wcag(\d)(\d)(\d+)$/, '$1.$2.$3')).join(', ')
  || (x.kind === 'axe' ? '' : 'keyboard');

export const A11yCard: CardBody = ({ r }) => (
  <>
    <Tiles>
      <MetricTile label="Pages scanned" value={num(r.pages_scanned)} meaning={`of ${num(r.sitemap_pages)} from the ${r.page_source}`} />
      <MetricTile label="Critical + serious" value={num(r.critical_serious)} band={r.critical_serious ? 'bad' : 'good'} meaning={`${num(r.critical_serious_per_page, 2)} per page`} />
      <MetricTile label="Moderate + minor" value={num((r.by_impact?.moderate || 0) + (r.by_impact?.minor || 0))} />
      <MetricTile label="Skip link" value={pct(r.pages_with_skip_link_pct)} band={r.pages_with_skip_link_pct >= 100 ? 'good' : 'warn'} meaning="of pages" />
      <MetricTile label="Keyboard traps" value={num(r.keyboard_traps)} band={r.keyboard_traps ? 'bad' : 'good'} />
    </Tiles>
    <H3>By rule</H3>
    <SimpleTable
      headers={['Issue', 'Impact', 'WCAG', 'Distinct', 'Pages']}
      rows={((r.rules || []) as Summary[]).map((x) => [<Rule x={x} />, <Impact v={x.impact} />, <Muted>{wcag(x)}</Muted>, num(x.issues), num(x.pages)])}
      text={[0, 2]} wrap={[0]} empty="No issues found."
    />
    <Fold label={`Each issue (${num((r.top_issues || []).length)} shown, worst first)`}>
      <SimpleTable
        headers={['Issue', 'Impact', 'Element', 'Seen', 'Pages']}
        rows={((r.top_issues || []) as Summary[]).map((i) => [
          <Rule x={i} />, <Impact v={i.impact} />,
          <><Mono className="break-all">{i.selector}</Mono>{i.label && <div className="text-[0.92em] text-muted-foreground">{i.label}</div>}{i.html && <div className="font-mono text-[0.92em] break-all text-muted-foreground">{i.html}</div>}</>,
          <><Muted>{i.state || 'keyboard walk'}</Muted><div><Ext href={i.example_page} mono>{short(i.example_page)}</Ext></div></>,
          num(i.pages),
        ])}
        text={[2, 3]} wrap={[0, 2, 3]}
      />
    </Fold>
    <Fold label="Pages scanned">
      <SimpleTable
        headers={['Page', 'Chosen from', 'axe findings on load', 'Toggles opened', 'Tab stops', 'Skip link']}
        rows={((r.pages || []) as Summary[]).map((p) => [
          <Ext href={p.url} mono>{short(p.url)}</Ext>, p.via, num(p.violations), <Muted>{(p.toggles_opened || []).join(', ')}</Muted>,
          num(p.keyboard?.stops), p.keyboard?.skip_link ? 'yes' : 'no',
        ])}
        text={[1, 3, 5]} wrap={[3]}
      />
    </Fold>
    {(r.pages_failed || []).length > 0 && <Note>Pages that didn't load: {(r.pages_failed as Summary[]).map((p) => `${p.url}: ${p.error}`).join('; ')}</Note>}
    <Note>
      Measures {r.measures}. Pages are sampled per site section from the sitemap. An issue is one element breaking one rule, counted once however many
      pages repeat it (a header problem shows on every page but counts once). Keyboard findings are heuristics: confirm by tabbing through the page.
      Read-only: the crawler blocks every non-GET request, so it never submits a form.
    </Note>
  </>
);

// ---- Lighthouse ------------------------------------------------------------------------

const band = (v: number | null | undefined): Band => (v == null ? 'na' : v >= 90 ? 'good' : v >= 50 ? 'warn' : 'bad');
const Score = ({ v }: { v: number | null | undefined }) => (v == null ? <>—</> : <ToneBadge tone={band(v) as Tone}>{num(v)}</ToneBadge>);
const secs = (ms: number | null | undefined) => (ms == null ? '—' : `${num(ms / 1000, 1)} s`);

export const WebCard: CardBody = ({ r }) => {
  const pages = (r.pages || []) as Summary[];
  return (
    <>
      <Tiles>
        <MetricTile label="Performance" value={num(r.performance)} band={band(r.performance)} meaning="mean of pages" />
        <MetricTile label="Accessibility" value={num(r.accessibility)} band={band(r.accessibility)} meaning="mean of pages" />
        <MetricTile label="Best practices" value={num(r.best_practices)} band={band(r.best_practices)} />
        <MetricTile label="SEO" value={num(r.seo)} band={band(r.seo)} />
      </Tiles>
      <H3>Pages</H3>
      <SimpleTable
        headers={['Page', 'Performance', 'Range', 'Accessibility', 'Best practices', 'SEO', 'LCP', 'TBT', 'CLS', 'Weight']}
        rows={pages.map((p) => [
          <Ext href={p.final_url} mono>{p.url}</Ext>, <Score v={p.scores.performance} />,
          <Muted>{p.performance_range ? p.performance_range.join('–') : ''}</Muted>,
          <Score v={p.scores.accessibility} />, <Score v={p.scores['best-practices']} />, <Score v={p.scores.seo} />,
          secs(p.metrics.lcp_ms), `${num(p.metrics.tbt_ms)} ms`, num(p.metrics.cls, 3), `${num((p.metrics.bytes || 0) / 1024, 0)} KiB`,
        ])}
      />
      {pages.map((p, i) => (
        <div key={i}>
          {pages.length > 1 && <h3 className="mt-3 mb-1.5 font-mono text-[13px] font-semibold break-all">{p.url}</h3>}
          <Grid className="mt-1 lg:grid-cols-2">
            <div className="min-w-0">
              <H3>Accessibility checks failed</H3>
              <SimpleTable
                headers={['Check', 'Elements', 'Example']}
                rows={((p.accessibility_failed || []) as Summary[]).map((a) => [a.title, num(a.elements), <Mono className="break-all">{(a.examples || [])[0] || ''}</Mono>])}
                text={[2]} wrap={[0, 2]} empty="No automated check failed."
              />
            </div>
            <div className="min-w-0">
              <H3>Performance opportunities</H3>
              <SimpleTable
                headers={['Opportunity', 'Estimate']}
                rows={((p.performance_opportunities || []) as Summary[]).map((o) => [o.title, o.detail || ''])}
                text={[1]} wrap={[0]} empty="None flagged."
              />
            </div>
          </Grid>
        </div>
      ))}
      {(r.errors || []).length > 0 && <Note>Runs that failed: {(r.errors as Summary[]).map((e) => `${e.url}: ${e.reason}`).join('; ')}</Note>}
      <Note>
        Measures {r.measures}. Bands follow Lighthouse's own: 90+ good, 50–89 needs improvement, under 50 poor. Automated accessibility checks find only
        part of the issues a manual review with a screen reader and keyboard would.
      </Note>
    </>
  );
};
