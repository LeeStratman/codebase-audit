// One lead in the queue: a line to scan, opening to the evidence and the line
// to record a decision with.
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';

import { FileLink } from '@/components/file-link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { format } from '@/lib/router';
import type { Summary } from '@/lib/store';
import { cn } from '@/lib/utils';

import { type BugItem, DETECTORS, detectorOf } from './model';

const CONFIDENCE = { high: 'bg-bad-bg text-bad', medium: 'bg-warn-bg text-warn', low: 'bg-secondary text-secondary-foreground' };

const Code = ({ lines }: { lines: (string | null | undefined)[] }) => (
  <pre className="my-1.5 overflow-x-auto rounded-md bg-muted px-2.5 py-2 font-mono text-xs">{lines.filter((x) => x != null).join('\n')}</pre>
);
const Row = ({ children, muted }: { children: React.ReactNode; muted?: boolean }) => (
  <div className={cn('my-1', muted && 'text-fine text-muted-foreground')}>{children}</div>
);
const C = ({ children }: { children: React.ReactNode }) => <code className="font-mono text-[0.92em]">{children}</code>;

function Evidence({ lead: l }: { lead: Summary }) {
  const e = l.evidence;
  const bugs = (e.fix?.bugs || []).map((b: Summary) => `${b.key} ${b.summary}`).join('; ');
  return (
    <>
      {e.fix && (
        <Row>
          Fix <C>{e.fix.sha.slice(0, 8)}</C> on {e.fix.date}: {e.fix.subject}
          {bugs && <span className="text-fine text-muted-foreground"> ({bugs})</span>}
          {e.fix.squash && <span className="text-fine text-muted-foreground"> · squashed PR, weaker evidence</span>}
        </Row>
      )}
      {l.kind === 'clone-divergence' ? (
        <>
          <Row>The fixed copy is <C>{e.fixed_copy.path}:{e.fixed_copy.start}</C>. Lines the fix wrote there, missing from this copy:</Row>
          <Code lines={e.fix_lines.map((x: Summary) => `${x.line}: ${x.code}`)} />
          {e.differs_only_in_names && <Row muted>This copy has the same lines with different names: maybe only a rename.</Row>}
          <Row>This copy (<C>{e.copy.path}:{e.copy.start}–{e.copy.end}</C>):</Row>
          <Code lines={e.copy_code} />
        </>
      ) : l.kind === 'fix-propagation' ? (
        <>
          <Row>The fix changed <C>{e.fixed_paths.join(', ')}</C>. Lines it removed, still here at line {e.lines.join(', ')}:</Row>
          <Code lines={e.removed_by_fix} />
          {e.fix_replaced_with?.length > 0 && <><Row>The fix replaced them with:</Row><Code lines={e.fix_replaced_with} /></>}
        </>
      ) : l.kind.startsWith('convention') ? (
        <>
          <Row>Convention: {e.convention}. Kept at <b>{e.kept} of {e.sites}</b> sites in {e.targets} repositories.</Row>
          <Code lines={e.code || []} />
          {e.examples_kept?.length > 0 && (
            <Row muted>Places that keep it: {e.examples_kept.map((x: string, i: number) => <span key={x}>{i > 0 && ', '}<C>{x}</C></span>)}</Row>
          )}
        </>
      ) : (
        <>
          <Row>
            {e.tool} <C>{e.rule}</C>: {e.message}
            {e.lines?.length > 1 && <span className="text-fine text-muted-foreground"> (lines {e.lines.join(', ')})</span>}
          </Row>
          {e.code && <Code lines={[e.code]} />}
        </>
      )}
    </>
  );
}

function RecordLine({ file, line, others }: { file: string; line: string; others: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 text-muted-foreground">
      Record what you find in <C>{file}</C>: <C>{line}</C>
      <Button variant="outline" size="sm" className="mx-1.5 h-6 px-2 text-xs" onClick={() => navigator.clipboard?.writeText(line).then(() => setCopied(true))}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
      <span className="text-fine">({others})</span>
    </div>
  );
}

export function LeadRow({ item: b, run }: { item: BugItem; run?: string }) {
  const likely = b.source === 'likely';
  const c = b.raw;
  return (
    <Collapsible className="group/lead border-t py-2.5">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-baseline gap-2.5 text-left">
        <ChevronRight className="size-3.5 shrink-0 translate-y-0.5 self-start text-muted-foreground transition-transform group-data-[state=open]/lead:rotate-90" aria-hidden="true" />
        {likely
          ? <Badge className={cn('rounded-full font-semibold', CONFIDENCE[b.confidence!])}>{b.confidence}</Badge>
          : <Badge className="rounded-full bg-secondary font-semibold text-secondary-foreground">Jira</Badge>}
        <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">
          {!likely && <span className="mr-1 font-mono font-normal">{b.id}</span>}
          {b.title}
        </span>
      </CollapsibleTrigger>
      <div className="mt-0.5 pl-6 text-fine text-muted-foreground [overflow-wrap:anywhere]">
        {likely ? (
          <>
            <a href={format({ view: 'repo', repo: b.repo!, tab: 'summary' })} className="text-link underline-offset-4 hover:underline">{b.repo}</a>
            {' · '}<FileLink file={b.path!} line={b.line} target={b.repo} run={run} />
            {' · '}{DETECTORS[detectorOf(b.detector)] || b.detector}
            {c.triage && <> · <b className="text-foreground">{c.triage}</b></>}
          </>
        ) : (
          <>
            {c.reason} · created {c.created} · Jira status {c.status}
            {c.linked_to_code && <> · <b className="text-foreground">has code in these repositories</b></>}
          </>
        )}
      </div>
      <CollapsibleContent className="mt-2 pl-6 text-[13px]">
        {likely ? (
          <>
            <Evidence lead={c} />
            <RecordLine file="data/bugrisk-triage.json" line={`"${b.id}": "bug",`} others='or "not_a_bug", "fixed"; then run bin/bugrisk' />
          </>
        ) : (
          <>
            <Row>
              {c.linked_to_code ? 'Commits in these repositories carry this key, so the decision changes defect attribution.' : 'No code here carries this key yet.'}{' '}
              Decide whether it was a production bug.
            </Row>
            <RecordLine file="data/triage.json" line={`"${b.id}": "confirmed",`} others='or "not_a_bug"; then run bin/contributors analyze' />
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
