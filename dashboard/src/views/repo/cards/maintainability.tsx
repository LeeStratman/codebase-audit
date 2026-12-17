// Maintainability step cards: complexity, duplication, smells, comments,
// phpmetrics, the architecture map, detected modules, the Modularity Maturity
// Index and design.
import { Fragment, useState } from 'react';

import { Fold, H3, Mono, Muted, Note, ToneBadge, Tiles, type Tone, type Urgency, num, pct, plural } from '@/components/kit';
import { type Band, MetricTile } from '@/components/metric-tile';
import { ShowMore } from '@/components/show-more';
import { SimpleTable } from '@/components/simple-table';
import { gpaLetter, reportCard } from '@/lib/grading';
import { classGroups, classJobs, fixFirstItems, isBigClass } from '@/lib/grading/fix-first';
import type { Summary } from '@/lib/store';
import { cn } from '@/lib/utils';

import { type CardBody, Path, Stat, Stats, isNum } from '../parts';
import { CouplingSection } from './coupling';

/** Where a function or class sits: its first line, and its last when the run recorded it. */
type Span = { line?: number; end?: number };
const hasEnd = (at: Span) => isNum(at.line) && isNum(at.end) && at.end > at.line;
/** "145–169", or the first line alone; the viewer highlights either. */
const rangeOf = (at: Span) => (hasEnd(at) ? `${at.line}–${at.end}` : at.line);

/** A name over its file link; the link opens the viewer on its lines with `note` above them. */
const Located = ({ name, file, at, note }: { name?: string; file: string; at: Span; note: string }) => (
  <div className="min-w-0">{name && <Mono className="font-semibold [overflow-wrap:anywhere]">{name}</Mono>}<div className="text-fine"><Path file={file} line={rangeOf(at)} note={note} /></div></div>
);

// ---- complexity ----------------------------------------------------------------------

/** The limits, matching the record's own counts (functions_ccn_gt_10, functions_ccn_gt_20). */
const CCN_LIMIT = 10;
const CCN_SPLIT = 20;

/** How a function's score compares with the limits: ≤10 · 11–20 · >20. */
type Standing = 'within' | 'over' | 'well-over';
const STANDING: Record<Standing, { label: string; tone: Tone }> = {
  within: { label: 'Within limit', tone: 'good' },
  over: { label: 'Over limit', tone: 'warn' },
  'well-over': { label: 'Well over', tone: 'bad' },
};

/** A row of the record's "worst" list. `end` is missing on runs from before it was recorded. */
interface ComplexFunction {
  function: string; file: string; line: number; end?: number;
  ccn: number; nloc: number; params: number;
}

function standingOf(ccn: number): Standing {
  return ccn > CCN_SPLIT ? 'well-over' : ccn > CCN_LIMIT ? 'over' : 'within';
}

/** The viewer note: why this function is listed, what drives its score, and what to do. */
function functionNote(f: ComplexFunction): string {
  const head = `${f.function} has a complexity of ${f.ccn}`;
  const verdict = {
    within: `${head}, within the limit of ${CCN_LIMIT}. It is listed because it is among the highest in this repository, not because it needs work.`,
    over: `${head}, over the limit of ${CCN_LIMIT}: that many separate paths for a test to cover. Worth simplifying the next time you change it.`,
    'well-over': `${head}, well over ${CCN_SPLIT}: too many paths to test with confidence. Pin its behaviour with a few tests, then split it.`,
  }[standingOf(f.ccn)];
  const also = [f.nloc > 50 && `${f.nloc} lines long`, f.params > 5 && `takes ${f.params} parameters`].filter(Boolean);
  return [
    verdict,
    also.length ? `It is also ${also.join(' and ')}.` : '',
    'Each if, loop, case, catch, &&, || and ?: adds a path; returning early or moving a branch into its own named function brings the score down.',
    highlightNote(f),
  ].filter(Boolean).join(' ');
}

export const ComplexityCard: CardBody = ({ r }) => (
  <>
    <Stats>
      <Stat label={`Over ${CCN_LIMIT}`}>{num(r.functions_ccn_gt_10)} <Muted>({pct(r.pct_ccn_gt_10)})</Muted></Stat>
      <Stat label={`Over ${CCN_SPLIT}`}>{num(r.functions_ccn_gt_20)}</Stat>
      <Stat label="Highest">{num(r.ccn_max)}</Stat>
      <Stat label="Typical (median)">{num(r.ccn_median)}</Stat>
      <Stat label="Functions checked">{num(r.functions)}</Stat>
    </Stats>
    <H3>Highest-scoring functions</H3>
    <p className="mb-2 text-fine text-muted-foreground">Open a file to see the whole function and why it is listed.</p>
    <SimpleTable
      headers={['Function', 'Complexity', 'Lines', 'Params']}
      rows={((r.worst || []) as ComplexFunction[]).map((f) => {
        const st = STANDING[standingOf(f.ccn)];
        return [
          <Located name={f.function} file={f.file} at={f} note={functionNote(f)} />,
          <span className="inline-flex items-center gap-2">{num(f.ccn)}<ToneBadge tone={st.tone}>{st.label}</ToneBadge></span>,
          num(f.nloc),
          num(f.params),
        ];
      })}
      wrap={[0]}
    />
  </>
);

/** What the card measures, for its footer. */
ComplexityCard.about = () => (
  <>
    Complexity (cyclomatic, CCN) counts the paths through a function: each if, loop, case, && or || adds one.
    Up to {CCN_LIMIT} is easy to read and test; over {CCN_LIMIT} is worth simplifying; over {CCN_SPLIT} should be split.
  </>
);

/** The answer. Its urgency is Fix-first's own complexity item, so the card and the action list agree. */
ComplexityCard.result = ({ r, s }) => {
  if (!isNum(r.functions) || !isNum(r.functions_ccn_gt_10) || !isNum(r.functions_ccn_gt_20)) return null;
  const over = r.functions_ccn_gt_10, split = r.functions_ccn_gt_20;
  // Not allClear: the list stays, so the highest-scoring functions can still be opened and explained.
  if (over === 0) return { sentence: `All ${num(r.functions)} functions are within the complexity limit of ${CCN_LIMIT}`, urgency: 'none', allClear: false };
  const fix = fixFirstItems(s).find((f) => f.rule === 'complexHotspots');
  const urgency: Urgency = !fix ? 'none' : fix.prio === 1 ? 'now' : fix.prio === 2 ? 'next' : 'later';
  return {
    sentence: `${num(over)} of ${num(r.functions)} functions ${over === 1 ? 'is' : 'are'} over the complexity limit of ${CCN_LIMIT}, ${split ? `${num(split)} over ${CCN_SPLIT}` : `none over ${CCN_SPLIT}`}`,
    urgency,
    allClear: false,
    explanations: fix ? [] : [`None is over ${CCN_SPLIT}, or over 15 in a file that changes often, so nothing here makes the action list.`],
  };
};

// ---- duplication -----------------------------------------------------------------------

/** The Fix-first rule's bar for a block worth extracting: 3+ copies, or 40+ lines. */
const worthExtracting = (b: Summary) => b.copies >= 3 || b.lines >= 40;

/** A small share shown as such, not rounded to 0%. */
const share = (v: number | null | undefined) => (isNum(v) && v > 0 && v < 0.1 ? 'under 0.1%' : pct(v));

/** One copy as the others see it: its lines, in its function, naming the file when it is another. */
function copyPlace(l: Summary, from: Summary) {
  const where = l.file === from.file ? `lines ${l.start}–${l.end} of this file` : `${l.file}:${l.start}–${l.end}`;
  return l.function ? `${where} (in ${l.function})` : where;
}

/** The viewer note for one copy of a block. */
function copyNote(b: Summary, l: Summary): string {
  const others = (b.locations as Summary[]).filter((o) => o !== l).map((o) => copyPlace(o, l));
  const more = b.copies - (b.locations as Summary[]).length;
  const places = [...others, ...(more > 0 ? [`${more} more`] : [])];
  return [
    `These ${b.lines} lines${l.function ? ` in ${l.function}` : ''} are copied in ${b.copies} places: here, ${listed(places)}.`,
    'A fix made in one copy has to be found and repeated in every other, and one is usually missed.',
    'Move the block into one shared function and call it from each place.',
    'The highlighted lines are this copy.',
  ].join(' ');
}

export const DuplicationCard: CardBody = ({ r }) => (
  <>
    <Stats>
      {r.substantive_duplicate_pct != null && <Stat label="Code that is copied">{share(r.substantive_duplicate_pct)}</Stat>}
      <Stat label="Blocks worth acting on">{num(r.blocks_excluding_imports_and_headers)} <Muted>of {num(r.blocks)} found</Muted></Stat>
    </Stats>
    <H3>Largest copied blocks</H3>
    <p className="mb-2 text-fine text-muted-foreground">Open a copy to see its lines and where the other copies are.</p>
    <SimpleTable
      headers={['Block', 'Copies']}
      rows={(r.largest || []).map((b: Summary) => [
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold whitespace-nowrap">{num(b.lines)} lines × {num(b.copies)} copies</span>
            <ToneBadge tone={worthExtracting(b) ? 'warn' : 'na'} title={worthExtracting(b) ? 'On the action list: 3 or more copies, or 40 or more lines' : 'Under the action list’s bar of 3 copies or 40 lines'}>
              {worthExtracting(b) ? 'Worth extracting' : 'Small'}
            </ToneBadge>
          </div>
        </div>,
        <div className="space-y-1.5">
          {(b.locations as Summary[]).map((l, i) => (
            <Located key={i} name={l.function} file={l.file} at={{ line: l.start, end: l.end }} note={copyNote(b, l)} />
          ))}
          {b.copies > b.locations.length && <Muted>and {num(b.copies - b.locations.length)} more</Muted>}
        </div>,
      ])}
      text={[1]} wrap={[0, 1]} className="[&_td:first-child]:w-[11rem]"
    />
  </>
);

/** What the card measures, for its footer. */
DuplicationCard.about = () => (
  <>
    Code copied from one place to another, at least 3 lines that do work. Imports, file headers, declarations and
    registrations (add_action, register_rest_route, registerBlockType and their option arrays) repeat by design and are left out.
  </>
);

/** The answer. Its urgency is Fix-first's own duplication item, so the card and the action list agree. */
DuplicationCard.result = ({ r, s }) => {
  const n = r.blocks_excluding_imports_and_headers;
  if (!isNum(n)) return null;
  if (n === 0) return { sentence: 'No copied blocks worth acting on', urgency: 'none', allClear: true };
  const m = reportCard(s).cats.flatMap((cat) => cat.measures).find((x) => x.label === 'Duplicated code');
  const fix = fixFirstItems(s).find((f) => f.rule === 'duplication');
  return {
    sentence: `${num(n)} copied ${plural(n, 'block')} worth acting on${isNum(r.substantive_duplicate_pct) ? `, ${share(r.substantive_duplicate_pct)} of the code` : ''}${m?.pts != null ? ` (grade ${gpaLetter(m.pts)})` : ''}`,
    urgency: !fix ? 'none' : fix.prio === 1 ? 'now' : fix.prio === 2 ? 'next' : 'later',
    allClear: false,
    explanations: [
      ...(isNum(r.duplicate_rate_pct) ? [`Lizard’s own rate, boilerplate included, is ${pct(r.duplicate_rate_pct)}; it is not graded.`] : []),
      ...(fix ? [] : ['No block has 3 or more copies or 40 or more lines, so none makes the action list.']),
    ],
  };
};

// ---- code smells -------------------------------------------------------------------

// Limits as lib/smells.py counts them; the record carries them only as text (`thresholds`).
const SMELL_LIMIT = { functionLines: 50, params: 5, classLines: 300, classMethods: 20 };
/** The report card's measure for this step, as model.ts labels it. */
const SMELLS_MEASURE = 'Code smells per 1,000 lines';

const SMELLS = [
  { id: 'long_function', label: 'Long functions', why: 'Hard to read, test and reuse. Split into smaller functions that each do one thing.' },
  { id: 'large_class', label: 'Large classes', why: 'A class doing too many jobs. Every change touches it, and it is hard to test alone. Extract the separate responsibilities.' },
  { id: 'long_parameter_list', label: 'Long parameter lists', why: 'Callers have to know too much, and arguments get passed in the wrong order. Group them into a parameter object or pass the object they come from.' },
  { id: 'data_clump', label: 'Data clumps', why: 'The same values always travel together: a concept that has no name yet. Introduce a value object (e.g. a Donor or Address) and pass that. Framework-imposed signatures (WordPress hooks, Slim handlers) are listed in config/smells.json.' },
  { id: 'mysterious_name', label: 'Mysterious names', why: 'A name that doesn\'t say what it holds makes the reader work it out, and makes the code harder to search. Rename it.' },
  { id: 'change_coupling', label: 'Change coupling', why: 'Files in different folders that nearly always change together (shotgun surgery): one change needs edits in several places. Move what they share together, or make one own it.' },
];

/** The viewer's closing sentence: what the highlight covers. */
const highlightNote = (at: Span, whole = 'the whole function') =>
  (hasEnd(at) ? `The highlighted lines are ${whole}.` : 'The highlighted line is where it starts.');

const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Why each kind of smell is listed, written for the code viewer opened from its row. */
const SMELL_NOTE = {
  long_function: (f: Summary) => [
    `${f.function} is ${f.nloc} lines of code, over the limit of ${SMELL_LIMIT.functionLines}.`,
    'A function this long usually does several jobs, so it is hard to read in one go and hard to test each part.',
    'Look for the blank lines or comments that separate its steps: each step can become its own named function.',
    highlightNote(f),
  ],
  long_parameter_list: (f: Summary) => [
    `${f.function} takes ${f.params} parameters (${listed(f.names)}); ${SMELL_LIMIT.params} or more is a long list.`,
    'Every caller has to pass them all, in the right order.',
    'If some always come together, group them into one object, or pass the object they are taken from.',
    highlightNote(f),
  ],
  large_class: (c: Summary) => [
    `${c.class} has ${c.nloc} lines of code in ${c.methods} methods: ${[
      c.nloc > SMELL_LIMIT.classLines && `over the limit of ${SMELL_LIMIT.classLines} lines`,
      c.methods > SMELL_LIMIT.classMethods && `over the limit of ${SMELL_LIMIT.classMethods} methods`,
    ].filter(Boolean).join(', and ') || `near the limits of ${SMELL_LIMIT.classLines} lines and ${SMELL_LIMIT.classMethods} methods`}.`,
    'A class this big usually has several jobs, so most changes touch it and it is hard to test alone.',
    'Look for groups of methods that use the same fields: each group can become a class of its own.',
    highlightNote(c, 'its first method to its last'),
  ],
  data_clump: (c: Summary, e: Summary) => [
    `${e.function} is one of ${c.functions} functions, in ${c.files} ${plural(c.files, 'file')}, that take ${listed(c.params)} together.`,
    'Values that always travel together are a concept with no name yet.',
    'A small value object holding them can be passed instead, and gives the rules about them one home.',
    highlightNote(e),
  ],
  mysterious_name: (m: Summary) => [
    `In ${m.function}, ${listed(m.names)} ${m.names.length === 1 ? 'is a placeholder or one-letter name' : 'are placeholder or one-letter names'}.`,
    'The reader has to work out what each holds from how it is used, and searching for it finds nothing useful.',
    'Rename each to say what the value is.',
    highlightNote(m),
  ],
  change_coupling: (c: Summary, other: string) => [
    `This file changed together with ${other} in ${c.together} commits: ${pct(c.share_pct)} of the commits that touched the less-changed of the two.`,
    'They sit in different folders, so a change here likely needs a change there too, and it is easy to miss one.',
    'Move what they share into one place, or make one of them own it.',
  ],
};
const note = (parts: string[]) => parts.join(' ');

const SMELL_ROWS: Record<string, (r: Summary[]) => React.ReactNode> = {
  long_function: (r) => (
    <SimpleTable headers={['Function', `Lines (limit ${SMELL_LIMIT.functionLines})`]}
      rows={r.map((f) => [<Located name={f.function} file={f.file} at={f} note={note(SMELL_NOTE.long_function(f))} />, num(f.nloc)])} wrap={[0]} />
  ),
  large_class: (r) => (
    <SimpleTable headers={['Class', `Lines (limit ${SMELL_LIMIT.classLines})`, `Methods (limit ${SMELL_LIMIT.classMethods})`]}
      rows={r.map((c) => [<Located name={c.class} file={c.file} at={c} note={note(SMELL_NOTE.large_class(c))} />, num(c.nloc), num(c.methods)])} wrap={[0]} />
  ),
  long_parameter_list: (r) => (
    <SimpleTable headers={['Function', 'Parameters']}
      rows={r.map((f) => [<Located name={f.function} file={f.file} at={f} note={note(SMELL_NOTE.long_parameter_list(f))} />,
        <>{num(f.params)} <Muted>{f.names.join(', ')}</Muted></>])}
      text={[1]} wrap={[0, 1]} />
  ),
  data_clump: (r) => (
    <SimpleTable
      headers={['Parameters that travel together', 'Functions', 'For example']}
      rows={r.map((c) => [<Mono>{c.params.join(', ')}</Mono>, <>{num(c.functions)} <Muted>in {num(c.files)} {plural(c.files, 'file')}</Muted></>,
        <ShowMore items={(c.examples as Summary[]).slice(0, 3)} mode={{ kind: 'all', cap: 1 }}>
          {(shown) => shown.map((e, i) => <Located key={i} name={e.function} file={e.file} at={e} note={note(SMELL_NOTE.data_clump(c, e))} />)}
        </ShowMore>])}
      text={[2]} wrap={[0, 2]}
    />
  ),
  mysterious_name: (r) => (
    <SimpleTable headers={['Function', 'Names']}
      rows={r.map((m) => [<Located name={m.function} file={m.file} at={m} note={note(SMELL_NOTE.mysterious_name(m))} />, <Mono>{m.names.join(', ')}</Mono>])}
      text={[1]} wrap={[0]} />
  ),
  change_coupling: (r) => (
    <SimpleTable headers={['File', 'Changes with', 'Together', 'Share']}
      rows={r.map((c) => [<Path file={c.a} note={note(SMELL_NOTE.change_coupling(c, c.b))} />, <Path file={c.b} note={note(SMELL_NOTE.change_coupling(c, c.a))} />,
        num(c.together), pct(c.share_pct)])}
      text={[1]} wrap={[0, 1]} />
  ),
};

/** A titled list inside the smells and comments cards, with why it matters. */
function Smell({ title, aside, why, children, shown, count }: {
  title: string; aside: React.ReactNode; why?: string; children: React.ReactNode; shown: number; count: number;
}) {
  return (
    <div className="mt-4">
      <H3>{title} <span className="text-fine font-normal text-muted-foreground">{aside}{count > shown && ` · the report lists ${num(shown)}`}</span></H3>
      {why && <p className="mb-2 max-w-[85ch] text-fine text-muted-foreground">{why}</p>}
      {children}
    </div>
  );
}

/** Each kind of smell with its count; the one picked shows its list below. Kinds with none listed can't be picked. */
function SmellPicker({ counts, listed, picked, onPick }: {
  counts: Record<string, number>; listed: (id: string) => boolean; picked: string | undefined; onPick: (id: string) => void;
}) {
  return (
    <div role="group" aria-label="Kinds of smell" className="mb-1 grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2">
      {SMELLS.map((k) => {
        const on = k.id === picked;
        return (
          <button
            key={k.id} type="button" aria-pressed={on} disabled={!listed(k.id)} onClick={() => onPick(k.id)}
            className={cn(
              'rounded-md border px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              on ? 'border-foreground/60 bg-muted' : 'enabled:cursor-pointer enabled:hover:bg-muted/60',
              'disabled:border-dashed disabled:opacity-60',
            )}
          >
            <span className="block text-label text-muted-foreground">{k.label}</span>
            <span className="font-semibold tabular-nums">{num(counts[k.id])}</span>
          </button>
        );
      })}
    </div>
  );
}

export const SmellsCard: CardBody = ({ r }) => {
  const c = r.counts || {};
  const th = r.thresholds || {};
  const listed = (id: string) => (r.top?.[id] || []).length > 0;
  const [picked, setPicked] = useState(() => SMELLS.find((k) => listed(k.id))?.id);
  const k = SMELLS.find((x) => x.id === picked);
  const accepted: Summary[] = r.top?.accepted_data_clump || [];
  return (
    <>
      <SmellPicker counts={c} listed={listed} picked={picked} onPick={setPicked} />
      <p className="text-fine text-muted-foreground">{pct(r.functions_with_smell_pct)} of functions have a smell. Pick a kind to see its list.</p>
      {k ? (
        <div>
          <Smell title={k.label} aside={num(c[k.id])} why={`${th[k.id] ? `Counted: ${th[k.id]}. ` : ''}${k.why}`} shown={r.top[k.id].length} count={c[k.id]}>
            {SMELL_ROWS[k.id](r.top[k.id])}
          </Smell>
        </div>
      ) : <Note>No smells found by these heuristics.</Note>}
      {accepted.length > 0 && (
        <div className="mt-4">
          <Fold label={`${num(accepted.length)} ${plural(accepted.length, 'data clump')} accepted for this repo: listed, not counted`}>
            <p className="mb-2 max-w-[85ch] text-fine text-muted-foreground">
              Reviewed and kept on purpose, for the reason given. To list one as a smell again, remove it from accepted_data_clumps in config/smells.json.
            </p>
            <SimpleTable
              headers={['Parameters', 'Functions', 'Why it stays']}
              rows={accepted.map((c) => [<Mono>{c.params.join(', ')}</Mono>, num(c.functions), c.reason])}
              text={[2]} wrap={[0, 2]}
            />
          </Fold>
        </div>
      )}
    </>
  );
};

// By the grade's own points for smells per 1,000 lines (4 = A … 0 = F): C and below are quality
// debt to fix later; A and B leave nothing to do. As the PHPStan card.
const SMELLS_URGENCY: Urgency[] = ['later', 'later', 'later', 'none', 'none'];

/** What the card measures, for its footer. */
SmellsCard.about = () => (
  <>
    Smells are design weaknesses, not bugs (Fowler and Beck, <i>Refactoring</i>): each is a prompt to look, and some will be deliberate.
    Open a file to see the code and why it is listed.
  </>
);

/** What else the step found or left out, for the card's footer. */
function smellsAlso(r: Summary): React.ReactNode[] {
  const hubs: Summary[] = r.top?.hub_files || [];
  return [
    r.also?.duplicated_code != null && `Duplicated code (graded under Duplication): ${num(r.also.duplicated_code)} blocks.`,
    r.also?.lazy_class ? `${num(r.also.lazy_class)} lazy ${plural(r.also.lazy_class, 'class', 'classes')} (one method of ≤5 lines), listed but not counted.` : null,
    hubs.length > 0 && (
      <>Left out of change coupling as hub files (in over a quarter of commits): {hubs.map((h, i) => (
        <Fragment key={h.file}>{i > 0 && ', '}<Mono>{h.file}</Mono> {pct(h.share_pct)}</Fragment>
      ))}.</>
    ),
    ...Object.entries(r.not_measured || {}).map(([k, v]) => `Not measured: ${k.replace(/_/g, ' ')} (${v}).`),
  ].filter(Boolean);
}

/** The answer: how many smells, their density and its grade. The lists stay unless there are none. */
SmellsCard.result = ({ r, s }) => {
  if (!isNum(r.total)) return null;
  if (r.total === 0) return { sentence: 'No code smells found', urgency: 'none', allClear: true };
  const m = reportCard(s).cats.flatMap((cat) => cat.measures).find((x) => x.label === SMELLS_MEASURE);
  return {
    sentence: `${num(r.total)} ${plural(r.total, 'smell')}${isNum(r.per_kloc) ? `, ${num(r.per_kloc, 2)} per 1,000 lines` : ''}${m?.pts != null ? ` (grade ${gpaLetter(m.pts)})` : ''}`,
    urgency: m?.pts != null ? SMELLS_URGENCY[m.pts] : 'later',
    allClear: false,
    explanations: smellsAlso(r),
  };
};

// ---- comments ------------------------------------------------------------------------

const PROBLEMS: Record<string, string> = {
  renamed: 'a parameter was renamed',
  documented_not_in_signature: 'documents a parameter the function doesn\'t have',
  undocumented_parameter: 'leaves a parameter out',
};
const age = (days: number | null | undefined) => (days == null ? 'unknown'
  : days < 60 ? `${num(days)} days` : days < 730 ? `${num(days / 30.4, 0)} months` : `${num(days / 365.25, 1)} years`);
const Params = ({ names }: { names: string[] }) => (names.length ? <Mono>{names.map((n) => (n === '*' ? '{…}' : n)).join(', ')}</Mono> : <Muted>none</Muted>);

const paramList = (names: string[]) => (names.length ? names.map((n) => (n === '*' ? '{…}' : n)).join(', ') : 'none');

/** Why each kind of comment finding is listed, written for the code viewer opened from its row. */
const COMMENT_NOTE = {
  commented_out: (b: Summary) => [
    `${b.lines === 1 ? 'This line is' : `These ${b.lines} lines are`} code kept in a comment.`,
    'Version control already keeps old code (git log -S finds it again), so the copy here only makes readers work out whether it still matters.',
    'Delete it.',
    `The highlighted ${b.lines === 1 ? 'line is' : 'lines are'} the commented-out code.`,
  ],
  marker: (m: Summary) => [
    `A ${m.kind} marker${m.date ? `, written ${m.date} (${age(m.age_days)} ago)` : ''}, on the highlighted line.`,
    'A marker is a promise to come back, and old ones have usually been forgotten.',
    'Do the work, open a ticket for it, or delete the note.',
  ],
  doc_mismatch: (d: Summary) => [
    `The doc comment for ${d.function} documents ${paramList(d.documented)}, but the function takes ${paramList(d.actual)}: ${listed((d.problems as string[]).map((p) => PROBLEMS[p] || p))}.`,
    'Every reader, and every editor tooltip, is told the wrong thing. Update its @param lines to match.',
    isNum(d.doc_line) && d.doc_line < d.line ? 'The highlighted lines are the doc comment and the signature.' : 'The highlighted line is the signature.',
  ],
};

export const CommentsCard: CardBody = ({ r }) => {
  const co = r.commented_out || {};
  const dm = r.doc_mismatches || {};
  const mk = r.markers || {};
  const ages = r.marker_ages || {};
  const top = r.top || {};
  const dated = !ages.status;
  const kinds = Object.entries((mk.by_kind || {}) as Record<string, number>).filter(([, n]) => n);
  const kindNote = kinds.length > 1 ? kinds.map(([k, n]) => `${num(n)} ${k}`).join(', ') : '';
  const ageNote = dated && mk.total
    ? `under a year ${num(ages.under_1_year)} · 1–3 years ${num(ages.years_1_to_3)} · over 3 years ${num(ages.over_3_years)}` : '';
  const sections = [
    top.commented_out?.length > 0 && (
      <Smell key="co" title="Commented-out code" aside={num(co.blocks)} shown={top.commented_out.length} count={co.blocks}
        why={'Old code kept in comments "just in case". Version control already keeps it; delete it so readers don\'t have to work out whether it still matters.'}>
        <SimpleTable headers={['Location', 'Lines']}
          rows={(top.commented_out as Summary[]).map((b) => [
            <Path file={b.file} line={rangeOf({ line: b.line, end: b.end_line })} note={note(COMMENT_NOTE.commented_out(b))} />, num(b.lines)])} />
      </Smell>
    ),
    top.markers?.length > 0 && (
      <Smell key="mk" title="Oldest TODO, FIXME and HACK markers" aside={[num(mk.total), ageNote].filter(Boolean).join(' · ')} shown={top.markers.length} count={mk.total}
        why="A marker is a promise to come back. Old ones have usually been forgotten: do the work, open a ticket for it, or delete the note.">
        <SimpleTable
          headers={['Location', 'Kind', 'Written', 'Age']}
          rows={(top.markers as Summary[]).map((m) => [<Path file={m.file} line={m.line} note={note(COMMENT_NOTE.marker(m))} />, m.kind,
            m.date ? m.date : <Muted>unknown</Muted>, age(m.age_days)])}
        />
      </Smell>
    ),
    top.doc_mismatches?.length > 0 && (
      <Smell key="dm" title="Doc comments that don't match their function" aside={num(dm.functions)} shown={top.doc_mismatches.length} count={dm.functions}
        why="A doc comment that names the wrong parameters misleads every reader and editor tooltip. Update it to match the function.">
        <SimpleTable
          headers={['Function', 'Documented → actual']}
          rows={(top.doc_mismatches as Summary[]).map((d) => [
            <Located name={d.function} file={d.file} at={{ line: isNum(d.doc_line) ? d.doc_line : d.line, end: d.line }} note={note(COMMENT_NOTE.doc_mismatch(d))} />,
            <div><Params names={d.documented} /> → <Params names={d.actual} />
              <div className="text-fine text-muted-foreground">{(d.problems as string[]).map((p) => PROBLEMS[p] || p).join('; ')}</div></div>])}
          text={[1]} wrap={[0, 1]}
        />
      </Smell>
    ),
  ].filter(Boolean);
  return (
    <>
      <Stats>
        <Stat label="Commented-out lines">{num(co.lines)}</Stat>
        <Stat label="Markers">{num(mk.total)}{kindNote && <> <Muted>{kindNote}</Muted></>}</Stat>
        {dated && mk.total > 0 && <Stat label="Median marker age">{age(ages.median_days)}</Stat>}
        <Stat label="Mismatched doc comments">{num(dm.functions)}</Stat>
      </Stats>
      {sections.length ? sections : <Note>No commented-out code, markers or mismatched doc comments found.</Note>}
      {!dated ? <Note>Marker ages not measured: {ages.reason || ''}.</Note>
        : ages.unknown ? <Note>{num(ages.unknown)} marker{ages.unknown === 1 ? '' : 's'} couldn't be dated from git.</Note> : null}
      <Note>
        Heuristics: a comment line counts as code when it reads like a statement, and examples ("e.g.", "Usage:") and doc comments are
        left out. Marker ages are measured from the audited commit's date. The comments' wording isn't stored in the report: open the
        file to read them.
      </Note>
    </>
  );
};

/** "TODO " when every marker is one kind, else nothing: "3 markers". */
const markerKind = (byKind: Record<string, number> | undefined) => {
  const present = Object.entries(byKind || {}).filter(([, n]) => n);
  return present.length === 1 ? `${present[0][0]} ` : '';
};

/** What the card measures, for its footer. */
CommentsCard.about = () => (
  <>
    Comments that cost readers time: old code kept in comments, TODO markers left behind, and doc comments that describe the wrong
    parameters. Shown for context; none of this is graded. Open a file to see the comment and why it is listed.
  </>
);

/** The answer: what was found. Not graded, so only mismatched doc comments, which tell readers the wrong thing, ask for a fix. */
CommentsCard.result = ({ r }) => {
  const lines = r.commented_out?.lines, markers = r.markers?.total, docs = r.doc_mismatches?.functions;
  if (!isNum(lines) || !isNum(markers) || !isNum(docs)) return null;
  if (!lines && !markers && !docs) return { sentence: 'No commented-out code, markers or mismatched doc comments', urgency: 'none', allClear: true };
  const found = [
    lines > 0 && `${num(lines)} commented-out ${plural(lines, 'line')}`,
    markers > 0 && `${num(markers)} ${markerKind(r.markers?.by_kind)}${plural(markers, 'marker')}`,
    docs > 0 && `${num(docs)} mismatched doc ${plural(docs, 'comment')}`,
  ].filter(Boolean) as string[];
  const missing = [!lines && 'commented-out code', !markers && 'TODO markers', !docs && 'mismatched doc comments'].filter(Boolean) as string[];
  const tail = missing.length ? `; no ${missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(', ')} or ${missing[missing.length - 1]}`}` : '';
  return { sentence: `${found.join(', ')}${tail}`, urgency: docs > 0 ? 'later' : 'none', allClear: false };
};

// ---- phpmetrics and the architecture map -------------------------------------------

/** phpmetrics' bands for the maintainability index. */
const MI_BAND = (mi: number): { label: string; tone: Tone } => (mi < 65 ? { label: 'Hard to maintain', tone: 'bad' }
  : mi < 85 ? { label: 'Moderate', tone: 'warn' } : { label: 'Good', tone: 'good' });

const shortClass = (name: string) => String(name).split('\\').pop()!;

/** The figures behind one class's score, in words. */
function classFigures(c: Summary) {
  const groups = classGroups(c);
  return [
    isNum(c.loc) && `${num(c.loc)} lines`,
    isNum(c.wmc) && `complexity ${num(c.wmc)}`,
    groups != null && `${num(groups)} method ${plural(groups, 'group')}`,
    isNum(c.efferent) && `depends on ${num(c.efferent)} ${plural(c.efferent, 'class', 'classes')}`,
  ].filter(Boolean).join(' · ');
}

/** Paths per method at or under which a class's logic reads as simple, so its score comes from size. */
const LIGHT_PATHS_PER_METHOD = 4;

/** "a(), b() and c()" from method names, the first few. */
const methodList = (names: string[], most = 4) => {
  const shown = names.slice(0, most), rest = names.length - shown.length;
  const list = shown.map((n) => `${n}()`);
  if (rest > 0) return `${list.join(', ')} and ${rest} more`;
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0] || '';
};

/** What pulls the score down: size alone when the methods are simple, else size and complexity. */
function scoreCause(c: Summary): string {
  const perMethod = isNum(c.wmc) && isNum(c.methods) && c.methods > 0 ? c.wmc / c.methods : null;
  const markup = isNum(c.markup_lines) && isNum(c.loc) && c.loc > 0 && c.markup_lines / c.loc >= 0.2
    ? ` ${num(c.markup_lines)} of those lines are HTML, which the index counts like code.` : '';
  const max = isNum(c.ccn_method_max) ? `, the most complex has ${num(c.ccn_method_max)}` : '';
  if (perMethod != null && perMethod <= LIGHT_PATHS_PER_METHOD && !(isNum(c.ccn_method_max) && c.ccn_method_max >= 10)) {
    return `Size pulls the score down, not tangled logic: its ${num(c.loc)} lines hold ${num(c.methods)} methods averaging ${num(perMethod, 1)} paths each${max}.${markup}`;
  }
  return `The score falls with size and complexity: it has ${num(c.loc)} lines and a complexity of ${num(c.wmc)} (the sum of its methods' paths)`
    + `${perMethod != null ? `, ${num(perMethod, 1)} per method${max}` : ''}.${markup}`;
}

/** How its methods hang together, and, only for a class big enough to split, what to do about it. */
function groupsNote(c: Summary, big: boolean): string {
  const groups = classGroups(c);
  if (groups == null) {
    return isNum(c.lcom) && c.lcom >= 2
      ? `phpmetrics counts ${num(c.lcom)} groups of methods, but it misses calls through self:: and static::, so that may be too many. Audit the repo again for a count that follows them.`
      : '';
  }
  const all: string[][] = Array.isArray(c.lcom_groups) ? c.lcom_groups : [];
  const jobs = all.filter((g) => g.length >= 2), lone = all.filter((g) => g.length === 1).map((g) => g[0]);
  const loneNote = lone.length
    ? ` ${methodList(lone)} ${lone.length === 1 ? 'uses' : 'each use'} nothing else in the class, as an interface or hook method often does.` : '';
  if ((classJobs(c) ?? groups) >= 2) {
    const named = jobs.length >= 2 ? ` (${jobs.slice(0, 3).map((g) => methodList(g, 3)).join('; ')}${jobs.length > 3 ? '; …' : ''})` : '';
    return `Its methods fall into ${num(groups)} groups that share no field or call${named}.`
      + (big ? ' That is a sign of several jobs in one class: each group of several methods can become a class of its own.' : '')
      + loneNote;
  }
  const one = lone.length ? 'Its other methods all connect' : 'Its methods all connect';
  return `${one} through shared fields or calls, so it ${big ? 'is one large job, not several: splitting it into classes would cut through what connects them' : 'does one job'}.${loneNote}`;
}

/** The viewer note: where the class's score sits, what pulls it down, and, if it is big enough, what to do. */
function classNote(c: Summary): string {
  const name = shortClass(c.class);
  const big = isBigClass(c);
  const band = c.mi < 65 ? 'in the "hard to maintain" band (under 65; 85+ is good)'
    : c.mi < 85 ? 'in the moderate band (65 to 85; 85+ is good)' : 'in the good band (85+)';
  return [
    `${name} scores ${num(c.mi, 1)} on phpmetrics' maintainability index, ${band}.`,
    scoreCause(c),
    groupsNote(c, big),
    !big && 'It is under the 500 lines and complexity of 50 at which the audit suggests splitting a class, so this is a class to read with care, not one to fix.',
    isNum(c.efferent) && c.efferent >= 15 ? `Separately, it depends on ${num(c.efferent)} other classes, so a change in any of them can break it.` : '',
    hasEnd(c) ? 'The highlighted lines run from its declaration to its last method.' : 'The highlighted line is its declaration.',
  ].filter(Boolean).join(' ');
}

export const PhpmetricsCard: CardBody = ({ r }) => (
  <>
    <Stats>
      <Stat label="Classes">{num(r.classes)}</Stat>
      <Stat label="Mean MI">{num(r.mi_mean, 1)}</Stat>
      <Stat label="Hard · moderate · good">{num(r.classes_mi_lt_65)} · {num(r.classes_mi_65_85)} · {num(r.classes_mi_ge_85)}</Stat>
    </Stats>
    <H3>Hardest-to-maintain classes</H3>
    <p className="mb-2 text-fine text-muted-foreground">Open a class to see it and what pulls its score down.</p>
    <SimpleTable
      headers={['Class', 'MI']}
      rows={(r.lowest_mi || []).map((c: Summary) => {
        const band = MI_BAND(c.mi);
        return [
          <div className="min-w-0" title={c.class}>
            {c.file ? <Located name={shortClass(c.class)} file={c.file} at={c} note={classNote(c)} /> : <Mono className="font-semibold">{shortClass(c.class)}</Mono>}
            <div className="text-fine text-muted-foreground">{classFigures(c)}</div>
          </div>,
          <span className="inline-flex items-center gap-2 whitespace-nowrap">{num(c.mi, 1)}<ToneBadge tone={band.tone}>{band.label}</ToneBadge></span>,
        ];
      })}
      wrap={[0]}
    />
    {(r.lowest_mi || []).some((c: Summary) => !c.file) && <Note>A class without a file comes from a run made before files were recorded. Audit the repo again to link it.</Note>}
  </>
);

/** What the card measures, for its footer. */
PhpmetricsCard.about = () => (
  <>
    phpmetrics&rsquo; maintainability index (MI) scores each PHP class from its size, complexity and comments: under 65 is hard to
    maintain, 65 to 85 moderate, 85 and over good. Classes only, so procedural code isn&rsquo;t covered.
  </>
);

/** The answer. Its urgency is Fix-first's own "classes doing too much" item, so the card and the action list agree. */
PhpmetricsCard.result = ({ r, s }) => {
  if (!isNum(r.classes) || !isNum(r.classes_mi_lt_65)) return null;
  const hard = r.classes_mi_lt_65;
  const fix = fixFirstItems(s).find((f) => f.rule === 'bigClasses');
  const m = reportCard(s).cats.flatMap((cat) => cat.measures).find((x) => x.label === 'Maintainability index of PHP classes');
  const grade = m?.pts != null ? ` (grade ${gpaLetter(m.pts)})` : '';
  const mean = isNum(r.mi_mean) ? `; mean ${num(r.mi_mean, 1)}${grade}` : '';
  if (hard === 0 && !fix) return { sentence: `No class is hard to maintain${mean}`, urgency: 'none', allClear: true };
  return {
    sentence: `${num(hard)} of ${num(r.classes)} ${plural(r.classes, 'class', 'classes')} ${hard === 1 ? 'is' : 'are'} hard to maintain (MI under 65)${mean}`,
    urgency: !fix ? 'none' : fix.prio === 1 ? 'now' : fix.prio === 2 ? 'next' : 'later',
    allClear: false,
    explanations: fix ? [] : ['None has a complexity of 50 or more or 500 or more lines, so none makes the action list.'],
  };
};

// The map is served by lib/dashboard.py from the run's raw/ folder (local only).
const mapUrl = (s: Summary) => `/map/${encodeURIComponent(s.target)}/${encodeURIComponent(s.run)}`;
/** A finding's code, as the viewer reports it (schema 5+): `to` is set on a link, the file it reaches. */
type ArchLocation = { file: string; line: number; end: number; label: string; to?: string; also?: number[] };

/** One entry per step of a loop: links from the same file to the same place, at the first one listed, the rest in `also`. */
function steps(locations: ArchLocation[], loop: string[] = []): ArchLocation[] {
  const by = new Map<string, ArchLocation>();
  for (const l of locations) { // the viewer's order follows the loop
    const key = `${l.file}|${l.to ?? l.label}`;
    const first = by.get(key);
    if (!first) by.set(key, { ...l, also: [] });
    else if (l.line !== first.line && !first.also!.includes(l.line)) first.also!.push(l.line);
  }
  // In the loop's own order when the steps are files on it (a file cycle); else as the viewer listed them.
  const at = (file: string) => { const n = loop.indexOf(file); return n < 0 ? loop.length : n; };
  return [...by.values()].sort((a, b) => at(a.file) - at(b.file));
}

const shortName = (label: string) => label.split('\\').pop()!;
/** "Circular dependency between files: a → b → a (part of …)" → "a → b → a". */
const loopOf = (message: string) => message.replace(/^[^:]*:\s*/, '').replace(/\s*\(part of a group.*\)\s*$/, '');
const groupOf = (message: string) => Number((message.match(/group of (\d+)/) || [])[1]) || null;
/** dead-code and test-only messages start with the element's kind: "method X is never referenced". */
const kindOf = (message: string) => message.split(' ')[0];
/** A layer-rule message without its trailing "(calls at file:line)". */
const ruleOf = (message: string) => message.replace(/\s*\([^)]*\)\s*$/, '');

const ARCH_NOTE: Record<string, (i: Summary, l: ArchLocation) => string[]> = {
  cycle: (i, l) => [
    `Line ${l.line} makes this file depend on ${l.to ?? l.label}${l.also?.length ? ` (so ${l.also.length === 1 ? 'does line' : 'do lines'} ${listed(l.also.map(String))})` : ''}.`,
    `It is one link in a loop between ${i.level === 'module' ? 'modules' : 'files'}: ${loopOf(i.message)}${groupOf(i.message) ? `, part of a group of ${groupOf(i.message)} that all depend on each other` : ''}.`,
    'Code in a loop can’t be changed, tested or understood one piece at a time.',
    'Break the loop at its weakest link: move what the two share into a third file, or pass the dependency in instead of reaching for it.',
    'The highlighted lines are this link.',
  ],
  'boundary-violation': (i) => [
    `This breaks a layer rule from the architecture config: ${ruleOf(i.message)}.`,
    'Layer rules keep each part depending only on the parts below it, so a change in one layer stays there.',
    'Go through the layer the rule allows, or, if the rule is out of date, change it in the config.',
    'The highlighted lines are the call or reference that breaks it.',
  ],
  'unmatched-endpoint': (i, l) => (i.side === 'call-without-route' ? [
    `This calls ${l.label}, a REST route nothing in the repo registers.`,
    'Unless another plugin or service provides it, the call fails at run time. Check the route’s namespace and path against its registration.',
    'The highlighted lines are the call.',
  ] : [
    `This registers ${l.label}, a REST route nothing in the repo calls.`,
    'If something outside the repo uses it (another site, an app, a script), that’s fine: it is an API. If not, it is unused code with a public URL: remove it.',
    'The highlighted lines are the registration.',
  ]),
  'dead-code': (i, l) => [
    `${shortName(l.label)} is never referenced in the repo.`,
    'If nothing outside calls it (a hook, another plugin, WP-CLI), delete it: readers no longer have to work out whether it matters.',
    'If something does, add it to entryPoints in the architecture config so the check knows.',
    `The highlighted lines are the whole ${kindOf(i.message)}.`,
  ],
  'test-only': (i, l) => [
    `${shortName(l.label)} is used only by tests.`,
    'That can be on purpose, a helper kept for the tests, or a test keeping dead code alive.',
    'If the application no longer needs it, delete it and the test with it.',
    `The highlighted lines are the whole ${kindOf(i.message)}.`,
  ],
  'change-risk': (i) => [
    `${i.message}.`,
    'A complex function with few tests is where a change most often breaks something unnoticed.',
    'Add tests for its branches before changing it, or simplify it.',
    'The highlighted lines are the whole function.',
  ],
};

/** Each kind of finding, in the audit's order, with why it matters. Complexity hotspots are left to the Complexity card. */
const ARCH_GROUPS: { kind: string; title: string; why: string }[] = [
  { kind: 'cycle', title: 'Dependency cycles', why: 'Files or modules that depend on each other in a loop: none can be changed, tested or understood alone. Each link opens on the line that creates it.' },
  { kind: 'boundary-violation', title: 'Layer rules broken', why: 'Code reaching across a layer the architecture config says it must not.' },
  { kind: 'unmatched-endpoint', title: 'REST endpoints without a partner', why: 'A route nothing in the repo calls, or a call to a route nothing registers.' },
  { kind: 'dead-code', title: 'Dead code', why: 'Code nothing in the repo references. Hook callbacks and the config’s entry points count as used.' },
  { kind: 'test-only', title: 'Used only by tests', why: 'Nothing in the application calls it, but tests do. Not counted as dead code.' },
  { kind: 'change-risk', title: 'Change risk', why: 'Complex code the coverage data shows is barely tested (CRAP score).' },
];

const archNote = (i: Summary, l: ArchLocation) => note(ARCH_NOTE[i.kind]?.(i, l) ?? [i.message]);

/** One finding as a row: its links when the run recorded them, else the viewer's sentence. */
function ArchFinding({ i }: { i: Summary }) {
  const locations = (i.locations || []) as ArchLocation[];
  if (!locations.length) return <span>{i.message}</span>;
  if (i.kind === 'cycle' || i.kind === 'boundary-violation') {
    return (
      <div className="space-y-1">
        {i.kind === 'cycle'
          ? <div className="text-fine text-muted-foreground">{i.level === 'module' ? 'Between modules' : 'Between files'}{groupOf(i.message) ? `, part of a group of ${groupOf(i.message)}` : ''}</div>
          : <div>{ruleOf(i.message)}</div>}
        {steps(locations, i.kind === 'cycle' ? loopOf(i.message).split(' → ') : []).map((l, n) => (
          <div key={n} className="text-fine [overflow-wrap:anywhere]">
            <Path file={l.file} line={rangeOf(l)} note={archNote(i, l)} /> <Muted>→ {l.to ?? l.label}</Muted>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      {locations.map((l, n) => <Located key={n} name={shortName(l.label)} file={l.file} at={l} note={archNote(i, l)} />)}
    </div>
  );
}

/** The audit's coverage status, from the architecture facts; nothing for a run made before coverage was recorded. */
interface CoverageStatus {
  state: 'not-configured' | 'snapshot' | 'missing' | 'not-read' | 'unusable' | 'used';
  sources: { path: string; generated_at: string }[];
  warnings: string[];
  change_risk: number | null;
}

const COVERAGE_NOT_MEASURED: Record<Exclude<CoverageStatus['state'], 'used'>, string> = {
  'not-configured': 'no coverage file is configured for this repo (targets.json coverage)',
  snapshot: 'this is a past-commit snapshot, which today’s coverage doesn’t describe',
  missing: 'the configured coverage file wasn’t found in the repo',
  'not-read': 'coverage was found, but the map wasn’t built to read it',
  unusable: 'the coverage file had nothing for this repo’s code',
};

/** Where change-risk (CRAP) scores came from, or why there are none. */
function CoverageNote({ c }: { c?: CoverageStatus }) {
  if (!c) return null;
  const said = c.state === 'used'
    ? `Change risk (CRAP) uses coverage from ${c.sources.map((x) => `${x.path}, generated ${x.generated_at.slice(0, 10)}`).join('; ')}.`
    : `Change risk (CRAP) isn’t measured: ${COVERAGE_NOT_MEASURED[c.state]}.`;
  return (
    <Note>
      {said}
      {c.warnings.map((w, n) => <div key={n} className="text-fine">{w}</div>)}
    </Note>
  );
}

export const ArchitectureCard: CardBody = ({ r }) => {
  const issues = (r.top_issues || []) as Summary[];
  const groups = ARCH_GROUPS.map((g) => ({ ...g, items: issues.filter((i) => i.kind === g.kind) })).filter((g) => g.items.length);
  const counted: Record<string, number | undefined> = {
    cycle: r.cycles, 'boundary-violation': r.boundary_violations, 'unmatched-endpoint': r.unmatched_endpoints, 'dead-code': r.dead_code, 'test-only': r.test_only,
    'change-risk': r.coverage?.change_risk ?? undefined,
  };
  return (
    <>
      <Tiles>
        <MetricTile label="Cycles" value={num(r.cycles)} band={r.cycles ? 'warn' : 'na'} meaning={`${num(r.module_cycles)} between modules, ${num(r.file_cycles)} between files`} />
        <MetricTile label="Layer rules broken" value={r.rules ? num(r.boundary_violations) : '—'} band={r.boundary_violations ? 'bad' : 'na'}
          meaning={r.rules ? `of ${num(r.rules)} rules` : 'no rules configured'} />
        <MetricTile label="Dead code" value={num(r.dead_code)} meaning="never referenced" />
        {r.test_only ? <MetricTile label="Used only by tests" value={num(r.test_only)} meaning="nothing else calls it; not counted as dead" /> : null}
        <MetricTile label="REST endpoints" value={num(r.unmatched_endpoints)} meaning="route without a caller, or call without a route" />
        {r.warnings ? <MetricTile label="Warnings" value={num(r.warnings)} band="warn" meaning="see the map's Warnings tab" /> : null}
      </Tiles>
      <UnmatchedNames names={r.unmatched_names || []} />
      {groups.length ? groups.map((g) => (
        <Smell key={g.kind} title={g.title} aside={num(counted[g.kind] ?? g.items.length)} why={g.why} shown={g.items.length} count={counted[g.kind] ?? g.items.length}>
          <SimpleTable headers={['Finding']} rows={g.items.map((i) => [<ArchFinding i={i} />])} wrap={[0]} />
        </Smell>
      )) : <Note>No cycles, broken layer rules, dead code or unmatched REST endpoints.</Note>}
      {r.complexity_hotspots > 0 && (
        <Note>The map also flags {num(r.complexity_hotspots)} complex {plural(r.complexity_hotspots, 'function')}; the Complexity card lists them with lizard&rsquo;s numbers, which are the audit&rsquo;s.</Note>
      )}
      <CoverageNote c={r.coverage} />
      {issues.some((i) => !i.locations) && <Note>Findings without links come from a run made before locations were recorded. Audit the repo again to link them.</Note>}
      <CouplingSection c={r.coupling} />
      <Note>Config: {r.config_source}</Note>
    </>
  );
};

/** What the card measures, for its footer. */
ArchitectureCard.about = ({ r, s }) => (
  <>
    How the code depends on itself, from the application-viewer&rsquo;s map: loops between files, the layer rules in the architecture
    config, code nothing calls, and REST routes and calls that don&rsquo;t match. Open a finding to see the line behind it.
    {r.has_map && <> <a href={mapUrl(s)} target="_blank" rel="noopener" className="text-link underline-offset-4 hover:underline">Open the architecture map ↗</a></>}
  </>
);

/** The answer. Its urgency is the most urgent of Fix-first's own architecture items, so the card and the action list agree. */
ArchitectureCard.result = ({ r, s }) => {
  if (!isNum(r.cycles) || !isNum(r.dead_code) || !isNum(r.unmatched_endpoints)) return null;
  const parts: [number, string, string][] = [
    [r.cycles, 'dependency cycle', 'dependency cycles'],
    ...(r.rules ? [[isNum(r.boundary_violations) ? r.boundary_violations : 0, 'broken layer rule', 'broken layer rules'] as [number, string, string]] : []),
    [r.dead_code, 'piece of dead code', 'dead code'],
    [r.unmatched_endpoints, 'REST endpoint without a partner', 'REST endpoints without a partner'],
  ];
  const found = parts.filter(([n]) => n > 0).map(([n, one, many]) => `${num(n)} ${n === 1 ? one : many === 'dead code' ? 'pieces of dead code' : many}`);
  const none = parts.filter(([n]) => n === 0).map(([, , many]) => many);
  if (!found.length) return { sentence: `No ${listed(none).replace(/ and /, ' or ')}`, urgency: 'none', allClear: true };
  const tiers: Urgency[] = ['now', 'next', 'later'];
  const fixes = fixFirstItems(s).filter((f) => f.source === 'architecture' && f.prio <= 3);
  const urgency = fixes.length ? tiers[Math.min(...fixes.map((f) => f.prio)) - 1] : 'none';
  const tail = none.length ? `; no ${listed(none).replace(/ and ([^,]*)$/, ' or $1')}` : '';
  return { sentence: `${found.join(', ')}${tail}`, urgency, allClear: false };
};

/** Config names that match no code sit above the findings: they protect nothing, so their code shows as dead. */
const UnmatchedNames = ({ names }: { names: { setting: string; name: string }[] }) => (names.length === 0 ? null : (
  <Note>
    {names.length === 1 ? 'A name' : `${names.length} names`} in the architecture config {names.length === 1 ? 'matches' : 'match'} no code, so {names.length === 1 ? 'it protects' : 'they protect'} nothing from the dead-code check:{' '}
    {names.map((u, n) => <span key={u.name}>{n > 0 && ', '}<Mono>{u.name}</Mono> in “{u.setting}”</span>)}. Fix or remove {names.length === 1 ? 'it' : 'them'}.
  </Note>
));

// ---- Modularity Maturity Index: total, categories, then each criterion ------------

const MMI_CATEGORIES: [string, string, string][] = [['modularity', 'Modularity', '45%'], ['hierarchy', 'Hierarchy', '30%'], ['patterns', 'Pattern consistency', '25%']];
const MMI_PREFIX: Record<string, string> = { modularity: '1.', hierarchy: '2.', patterns: '3.' };
const mmiBand = (v: number | null | undefined): Band => (v == null ? 'na' : v >= 8 ? 'good' : v >= 4 ? 'warn' : 'bad');
const VIOLATION: Record<string, string> = { interface: 'Bypassed interfaces', layering: 'Layer order', domainLayering: 'Domain module order', patterns: 'Pattern order' };

const Out10 = ({ v }: { v: number | null | undefined }) => (v == null ? <>—</> : <>{num(v, 1)}<span className="text-sm font-normal text-muted-foreground"> / 10</span></>);

const MODULE_RULES: [string, string][] = [['interface', 'Public interface'], ['hidden', 'Implementation hidden'], ['contained', 'Stays out of others']];

const moduleEvidence = (e: Summary | undefined): string => {
  if (!e) return '—';
  const kinds: Record<string, string> = {
    'composer-psr4': 'composer psr-4', 'composer-psr0': 'composer psr-0', 'package-workspace': 'workspace', 'package-manifest': 'package',
  };
  if (e.from === 'manifest') return `${kinds[e.kind as string] ?? e.kind} ${e.prefix}`;
  if (e.from === 'namespace') return `namespace ${e.prefix}`;
  return e.from === 'declaration' ? 'declared' : 'folder';
};

export const ModulesCard: CardBody = ({ r }) => {
  const rules = (r.rules || {}) as Record<string, number | null>;
  const weakest = (r.weakest || []) as Summary[];
  const reached = reachedUnits((r.worst_breaks || []) as Break[]);
  return (
    <>
      <Tiles>
        <MetricTile label="Encapsulation" value={<Out10 v={r.grade} />} band={mmiBand(r.grade)}
          meaning={r.grade == null ? `incomplete: ${(r.incomplete || []).join(', ')} not measured` : 'reported, not graded'} />
        {MODULE_RULES.map(([id, label]) => (
          <MetricTile key={id} label={label} value={<Out10 v={rules[id]} />} band={mmiBand(rules[id])} />
        ))}
      </Tiles>
      <H3>{weakest.length < (r.modules ?? 0) ? `Weakest ${weakest.length} of ${num(r.modules)} modules` : weakest.length === 1 ? 'The module' : 'Modules'}</H3>
      <SimpleTable
        headers={['Module', 'Grade']}
        rows={weakest.map((m) => [
          <div className="space-y-1.5">
            <div><Mono className="font-semibold">{m.name}</Mono> <span className="text-fine text-muted-foreground">· {moduleEvidence(m.evidence as Summary)} · {num(m.units)} {plural(m.units, 'unit')} · {num(m.lines)} lines</span></div>
            {(m.rules as Summary[]).map((x) => (
              <div key={x.id} className="text-fine">
                <span className="font-medium">{x.title}</span>{' '}
                {x.score == null ? <Muted>not measured</Muted> : <ToneBadge tone={mmiBand(x.score) as Tone}>{num(x.score)}</ToneBadge>}
                <div className="text-muted-foreground">{upperFirst(x.reason)}.</div>
              </div>
            ))}
          </div>,
          m.grade == null ? '—' : <ToneBadge tone={mmiBand(m.grade) as Tone}>{num(m.grade, 1)}</ToneBadge>,
        ])}
        wrap={[0]}
      />
      {reached.length > 0 && (
        <>
          <H3>References that reach past a surface</H3>
          <p className="mb-2 text-fine text-muted-foreground">The units reached most often from outside their module, with a few of the references to each. Open one to see the line and what to do about it.</p>
          <SimpleTable
            headers={['Reached', 'From']}
            rows={reached.map((u) => [
              <div className="min-w-0">
                {u.unit ? <Mono className="font-semibold [overflow-wrap:anywhere]">{u.unit}</Mono> : <Mono>{u.to}</Mono>}
                <div className="text-fine text-muted-foreground">
                  {u.unit ? <>inside {u.to}{isNum(u.count) && <> · {reachedTimes(u.count, r.breaks_listed)}</>}</> : 'past its surface'}
                </div>
              </div>,
              <div className="space-y-0.5 text-fine [overflow-wrap:anywhere]">
                {u.refs.map((b, i) => (
                  <div key={i}><Path file={b.file} line={rangeOf(b)} note={breakNote(b, r.breaks_listed)} /> <Muted>{breakVerb(b)}</Muted></div>
                ))}
              </div>,
            ])}
            text={[1]} wrap={[0, 1]}
          />
        </>
      )}
      {(r.disagreements || []).length > 0 && (
        <>
          <H3>Where the code disagrees with the boundary</H3>
          <ul className="mb-3 list-disc space-y-1 pl-5 text-body">{(r.disagreements as Summary[]).map((d, i) => <li key={i}>{upperFirst(d.note)}.</li>)}</ul>
        </>
      )}
      <Stats className="mt-4">
        <Stat label="Modules">{num(r.modules)}</Stat>
        <Stat label="Code units">{num(r.totals?.units)}</Stat>
        <Stat label="Lines in a module">{num((r.totals?.lines ?? 0) - (r.totals?.unassignedLines ?? 0))}</Stat>
        <Stat label="Lines in none">{num(r.totals?.unassignedLines)}</Stat>
      </Stats>
    </>
  );
};

/** What the card measures, for its footer. */
ModulesCard.about = () => (
  <>
    A module is a part of the code that names itself as one: a composer autoload prefix, a package or a declared folder. Each is
    checked on three rules, from 0 to 10: it shows the rest of the code a small <i>public interface</i>, other code goes through
    that interface rather than <i>reaching into its implementation</i>, and it <i>stays out of other modules</i>&rsquo; insides.
    The repository&rsquo;s figure weights each module by its lines. Reported, not graded.
  </>
);

/** The answer: the grade and its weakest rule. Reported, not graded, with no Fix-first rule, so nothing to do. */
ModulesCard.result = ({ r }) => {
  if (!isNum(r.modules)) return null;
  const rules = (r.rules || {}) as Record<string, number | null>;
  const weakest = MODULE_RULES.filter(([id]) => isNum(rules[id]) && rules[id]! < 10).sort(([a], [b]) => rules[a]! - rules[b]!)[0];
  const head = isNum(r.grade)
    ? `Encapsulation ${num(r.grade, 1)} / 10 across ${num(r.modules)} ${plural(r.modules, 'module')}`
    : `Encapsulation incomplete (${(r.incomplete || []).join(', ')} not measured)`;
  // With one module its reason is the repository's; with more, the rule's name is enough.
  const only = r.modules === 1 ? ((r.weakest?.[0]?.rules || []) as Summary[]).find((x) => x.id === weakest?.[0]) : null;
  return {
    sentence: weakest ? `${head}; weakest: ${lowerFirst(weakest[1])}${only ? ` (${only.reason})` : ''}` : head,
    urgency: 'none',
    allClear: false,
  };
};

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type Break = { from: string; to: string; kind: string; file: string; line: number; end?: number; unit?: string; member?: string | null; unit_reached?: number };
type ReachedUnit = { unit?: string; to: string; count?: number; refs: Break[] };

/** Breaks grouped by the unit they reach, in the order the audit listed them (most reached first). Older runs name no unit: one group per module. */
function reachedUnits(breaks: Break[]): ReachedUnit[] {
  const by = new Map<string, ReachedUnit>();
  for (const b of breaks) {
    const key = `${b.to}\u0000${b.unit ?? ''}`;
    if (!by.has(key)) by.set(key, { unit: b.unit, to: b.to, count: b.unit_reached, refs: [] });
    by.get(key)!.refs.push(b);
  }
  return [...by.values()];
}

const BREAK_VERB: Record<string, string> = { imports: 'imports', calls: 'calls', references: 'refers to', extends: 'extends', implements: 'implements' };

/** "calls health", for beside the link. */
const breakVerb = (b: Break) => `${BREAK_VERB[b.kind] ?? b.kind}${b.member ? ` ${b.member}` : b.unit ? ` ${b.unit}` : ''}`;

/** "reached 29 times in the 200 references listed": the code map lists only so many, so the count is out of those. */
const reachedTimes = (n: number, listed?: number) => `reached ${num(n)} ${plural(n, 'time')}${isNum(listed) ? ` in the ${num(listed)} references listed` : ''}`;

function breakNote(b: Break, listed?: number): string {
  const target = b.unit ? `${b.unit}${b.member ? `::${b.member}` : ''}` : null;
  const who = b.from === '(outside any module)' ? 'This code, which belongs to no module,' : `This code in ${b.from}`;
  return note([
    target
      ? `${who} ${BREAK_VERB[b.kind] ?? b.kind} ${target}, which is inside ${b.to} but not part of its public interface.`
      : `${who} reaches inside ${b.to}, past its public interface.`,
    b.unit && isNum(b.unit_reached) && b.unit_reached > 1 ? `${b.unit} is ${reachedTimes(b.unit_reached, listed)}.` : '',
    'Reaching past a module’s interface ties this code to the module’s insides, so neither can change without the other.',
    b.unit
      ? `Go through ${b.to}’s interface, or, if code outside needs ${b.unit}, make it part of that interface.`
      : `Go through ${b.to}’s interface, or make what this uses part of it.`,
  ].filter(Boolean));
}

/** A reviewer's example, "path:line" or a bare path, as a file and line. */
function refAt(ref: string): { file: string; line?: number } {
  const m = ref.match(/^(.*?):(\d+)$/);
  return m ? { file: m[1], line: Number(m[2]) } : { file: ref };
}

/** How a criterion's measured value reads, for its row. */
function mmiValue(c: Summary): string | null {
  if (c.value == null) return null;
  if (c.unit === '%') return pct(c.value);
  if (c.unit === 'ratio') return `ratio ${num(c.value, 2)}`;
  if (c.unit === 'verdict') return null; // the score says it
  return String(c.value);
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

const refNote = (c: Summary) => [
  `The reviewer cited this as an example for ${c.id} "${c.title}", scored ${num(c.score)}/10 (${c.value}): ${String(c.reason).replace(/\.?$/, '.')}`,
  'Criteria marked reviewer come from an AI review of the code and can vary between runs.',
].join(' ');

const VIOLATION_WHY: Record<string, string> = {
  interface: 'A module’s interface is the part other code may use; reaching past it ties the caller to the module’s insides, so they can’t change apart. Go through the interface, or make this part of it.',
  layering: 'Layers may only depend on the layers below them, so a change in one stays there. Go through the layer the description allows, or, if it is out of date, change it.',
  domainLayering: 'Domain modules depend on each other only in the declared order. Go through the module that order allows, or change the order if it is out of date.',
  patterns: 'Patterns depend on each other only in the declared order. Move the reference behind the pattern that order allows.',
};

const violationNote = (kind: string, v: Summary) => [
  `One of ${num(v.count)} ${plural(v.count, 'reference')} from ${v.from === '(outside)' ? 'outside the module' : v.from} into ${v.to} that break the ${(VIOLATION[kind] || kind).toLowerCase()} rule.`,
  VIOLATION_WHY[kind] || '',
  'The highlighted line is this example.',
].filter(Boolean).join(' ');

export const MmiCard: CardBody = ({ r }) => {
  const d = r.description || {};
  const named = (list: string[] | undefined) => (list?.length ? list.join(', ') : <Muted>none</Muted>);
  const worst = Object.entries((r.worst_violations || {}) as Record<string, Summary[]>).flatMap(([k, list]) => list.map((v) => [
    VIOLATION[k] || k, <>{v.from} → {v.to}</>, num(v.count),
    <Path file={v.location.path} line={rangeOf({ line: v.location.startLine, end: v.location.endLine })} note={violationNote(k, v)} />,
  ]));
  return (
    <>
      <Tiles>
        <MetricTile label="MMI" value={<Out10 v={r.mmi} />} band={mmiBand(r.mmi)}
          meaning={r.mmi == null ? `incomplete: ${(r.incomplete || []).join(', ')} not measured` : 'reported, not graded'} />
        {MMI_CATEGORIES.map(([id, label, w]) => (
          <MetricTile key={id} label={`${label} (${w})`} value={<Out10 v={r.categories?.[id]} />} band={mmiBand(r.categories?.[id])} />
        ))}
      </Tiles>
      {MMI_CATEGORIES.map(([id, label, w]) => (
        <Fragment key={id}>
          <H3>{label} <span className="text-fine font-normal text-muted-foreground">{w}</span></H3>
          <SimpleTable
            headers={['Criterion', 'Score']}
            rows={(r.criteria || []).filter((c: Summary) => c.id.startsWith(MMI_PREFIX[id])).map((c: Summary) => {
              // The reason usually states the value ("23.1% of 21,503 lines…"); show it only when there is none.
              const value = c.reason ? null : c.value == null ? (c.missing_structure ? 'none declared' : 'not measured') : mmiValue(c);
              return [
                <div className="space-y-0.5">
                  <div><Mono className="text-muted-foreground">{c.id}</Mono> <span className="font-semibold">{c.title}</span>{value && <Muted> · {value}</Muted>}</div>
                  <div className="text-fine text-muted-foreground">{c.reason}</div>
                  {(c.refs || []).length > 0 && (
                    <div className="space-y-0.5 text-fine [overflow-wrap:anywhere]">
                      {(c.refs as string[]).map((x, i) => {
                        const at = refAt(x);
                        return <div key={i}><Path file={at.file} line={at.line} note={refNote(c)} /></div>;
                      })}
                    </div>
                  )}
                </div>,
                <span className="inline-flex flex-col items-end gap-1 whitespace-nowrap">
                  {c.score == null ? '—' : <ToneBadge tone={mmiBand(c.score) as Tone}>{num(c.score)}</ToneBadge>}
                  {c.source === 'judgment' && <span className="text-fine text-muted-foreground">reviewer</span>}
                </span>,
              ];
            })}
            wrap={[0]}
          />
        </Fragment>
      ))}
      {worst.length > 0 && (
        <>
          <H3>Heaviest violations</H3>
          <p className="mb-2 text-fine text-muted-foreground">Open an example to see one of the references and why it breaks the rule.</p>
          <SimpleTable headers={['Boundary', 'From → to', 'References', 'Example']} rows={worst} text={[1, 3]} wrap={[1, 3]} />
        </>
      )}
      <Note>
        Described in {r.description_source}: domain modules {named(d.domainModules)}{d.domain_layering === 'peers' ? ' (independent peers)' : ''}; layers{' '}
        {named(d.layers)}; patterns {named(d.patterns)}. Large class over {num(r.limits?.large_class_lines)} lines, large method over{' '}
        {num(r.limits?.large_method_lines)}, large package over {num(r.limits?.large_package_units)} classes, high complexity over {num(r.limits?.high_ccn)}.
      </Note>
    </>
  );
};

/** What the card measures, for its footer. */
MmiCard.about = () => (
  <>
    Lilienthal&rsquo;s Modularity Maturity Index scores how well the code holds the shape it was meant to have, from 0 to 10:
    modularity counts 45%, hierarchy 30% and patterns 25%. Reported, not graded. Criteria marked <i>reviewer</i> come from an AI
    review and can vary between runs; open one of its examples to see the code it points to.
  </>
);

/** The answer: the index and where it loses most. Reported, not graded, with no Fix-first rule, so nothing to do. */
MmiCard.result = ({ r }) => {
  if (!Array.isArray(r.criteria)) return null;
  // Measured criteria first: a structure nobody declared scores 0 too, but there is nothing in the code to look at.
  const weakest = (r.criteria as Summary[]).filter((c) => isNum(c.score) && c.score < 10)
    .sort((a, b) => a.score - b.score || Number(a.value == null) - Number(b.value == null))
    .filter((c) => c.value != null).slice(0, 3);
  const head = isNum(r.mmi) ? `MMI ${num(r.mmi, 1)} / 10` : `MMI incomplete (${(r.incomplete || []).join(', ')} not measured)`;
  return {
    sentence: weakest.length ? `${head}; weakest: ${weakest.map((c) => lowerFirst(c.title)).join('; ')}` : head,
    urgency: 'none',
    allClear: false,
  };
};

// ---- where things live in the PHP code (design step) ------------------------------

type FileHits = { file: string; count: number; lines?: number[] };

/** "lines 248, 249 and 261": the first few lines a file has them on, when the run recorded them. */
const onLines = (f: FileHits) => (f.lines?.length ? ` (first on ${plural(f.lines.length, 'line')} ${listed(f.lines.map(String))})` : '');

/** The file at the first line it has them on; older runs open the file without a highlight. */
const FileAt = ({ f, note: text }: { f: FileHits; note: string }) => <Path file={f.file} line={f.lines?.[0]} note={text} />;

const firstLine = (f: { lines?: number[] }) => (f.lines?.length ? 'The highlighted line is the first of them.' : '');

/** Why each kind of finding is listed, written for the code viewer opened from its row. */
const DESIGN_NOTE = {
  template: (t: Summary) => [
    `This template is ${num(t.lines)} lines and holds ${listed(t.has)}${t.cached ? ', though it caches what it fetches' : ''}.`,
    'Templates should only display data. A query or outside call inside one can’t be reused or tested, and gets copied into the next template.',
    'Move it into a function in includes/ (or a small class) that returns the data, and call that from here.',
    isNum(t.line) ? 'The highlighted line is the first of them.' : '',
  ],
  mixed: (f: FileHits) => [
    `This file queries the database ${num(f.count)} ${plural(f.count, 'time')}${onLines(f)} and also handles a request: it reads raw input, registers a REST route or is a template.`,
    'With queries beside request handling, a table change or an input check has no single place to go.',
    'Move the queries into a function or class the handler calls.',
    firstLine(f),
  ],
  bootstrap: (b: Summary) => [
    `This is a bootstrap file (functions.php or a plugin’s main file), at ${num(b.lines)} lines with ${num(b.functions)} ${plural(b.functions, 'function')}${b.requires ? ` and ${num(b.requires)} includes` : ''}: over the limit of 500 lines or 20 functions.`,
    'Everything lands in one file, so nothing can be found without searching, and unrelated changes collide in it.',
    'Split it by concern into includes/ (setup, enqueue, shortcodes, admin …) and require them.',
  ],
  big: (b: Summary) => [
    `This file is ${num(b.lines)} lines of code, over the limit of 1,000.`,
    'A file this big usually holds several jobs, so nothing can be found without searching, and unrelated changes collide in it.',
    'Split it by concern into smaller files with one job each.',
  ],
  ctor: (c: Summary) => [
    `${c.class}’s constructor adds ${num(c.hooks)} ${plural(c.hooks, 'hook')} (add_action, add_filter or add_shortcode).`,
    'Creating the object then changes how WordPress behaves, so it can’t be built in a test, or twice, without side effects.',
    'Move the hook calls into a register() method the plugin’s bootstrap calls once; the constructor only stores what the class needs.',
    hasEnd(c) ? 'The highlighted lines are the whole constructor.' : isNum(c.line) ? 'The highlighted line is where it starts.' : '',
  ],
  global: (f: FileHits) => [
    `This file pulls in a custom global variable with “global $…” ${num(f.count)} ${plural(f.count, 'time')}${onLines(f)}.`,
    'Any file can change a global, so a bug in one place shows up somewhere else.',
    'Pass the value as a parameter, or keep it in one small class with a getter, so there’s one place that writes it.',
    firstLine(f),
  ],
  db: (f: FileHits) => [
    `This file queries the database ${num(f.count)} ${plural(f.count, 'time')}${onLines(f)}.`,
    'Listed to show where data access lives; it is only a problem where it sits beside request handling.',
    firstLine(f),
  ],
  input: (f: FileHits) => [
    `This file reads raw request input ($_GET, $_POST, $_REQUEST or $_COOKIE) ${num(f.count)} ${plural(f.count, 'time')}${onLines(f)}.`,
    'Listed to show where input is read: the fewer places, the fewer places it has to be validated.',
    firstLine(f),
  ],
  http: (f: FileHits) => [
    `This file makes ${num(f.count)} outside HTTP ${plural(f.count, 'call')}${onLines(f)}.`,
    'Listed to show where the code talks to other services: each call can fail or be slow, and is easiest to handle in one place.',
    firstLine(f),
  ],
  sql: (x: Summary) => [
    `The prepared-SQL ${plural(x.sniffs.length, 'check')} ${listed(x.sniffs)} ${x.sniffs.length === 1 ? 'is' : 'are'} switched off on this line.`,
    x.reason ? `The code’s reason: “${x.reason}”` : 'The code gives no reason.',
    'Check the reason still holds: every value should still reach the query through prepare().',
  ],
};

/** Counts and file links, for the where-things-live lists. */
const FileList = ({ list, unit, kind }: { list: FileHits[]; unit: string; kind: 'db' | 'input' | 'http' }) => (
  <SimpleTable headers={['File', unit]} rows={list.map((f) => [<FileAt f={f} note={note(DESIGN_NOTE[kind](f).filter(Boolean))} />, num(f.count)])} wrap={[0]} />
);

export const DesignCard: CardBody = ({ r }) => {
  const wp = r.wordpress;
  const found = designFindings(r);
  const clear = designClear(r).filter((c) => !found.some((f) => f.id === c.id));
  const sql = (r.db_sql_suppressions || []) as Summary[];
  const rules = [...(r.structure_rules || []), ...(r.rule_docs || [])] as string[];
  return (
    <>
      {!wp && <Note>Not WordPress code, so templates and functions.php aren’t checked: an index.php here is a front controller.</Note>}
      {found.map((f) => (
        <Smell key={f.id} title={f.title} aside={`${num(f.count)} ${plural(f.count, f.unit, f.unit === 'class' ? 'classes' : undefined)}`} why={f.why} shown={f.shown} count={f.count}>{f.body}</Smell>
      ))}
      {clear.length > 0 && <Note>No {listed(clear.map((c) => c.none)).replace(/ and ([^,]*)$/, ' or $1')}.</Note>}
      <div className="mt-5"><H3>Where data, input and outside calls live</H3></div>
      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <div><p className="mb-1 text-fine text-muted-foreground">Database queries: {num(r.db_files)} {plural(r.db_files, 'file')} ({num(r.db_files_pct, 1)}%)</p>
          <FileList list={r.db_top || []} unit="Queries" kind="db" /></div>
        <div><p className="mb-1 text-fine text-muted-foreground">Raw request input: {num(r.input_files)} {plural(r.input_files, 'file')} ({num(r.input_files_pct, 1)}%)</p>
          <FileList list={r.input_top || []} unit="Reads" kind="input" /></div>
        {(r.http_top || []).length > 0 && (
          <div><p className="mb-1 text-fine text-muted-foreground">Outside HTTP calls: {num(r.http_files)} {plural(r.http_files, 'file')}</p>
            <FileList list={r.http_top} unit="Calls" kind="http" /></div>
        )}
      </div>
      {(sql.length > 0 || rules.length > 0) && (
        <>
          <div className="mt-5"><H3>What the code already guards</H3></div>
          {rules.length > 0 && (
            <p className="mb-2 max-w-[85ch] text-fine text-muted-foreground">
              Its own structure rules: {rules.map((x, i) => <Fragment key={x}>{i > 0 && ', '}<Path file={x} /></Fragment>)}.
            </p>
          )}
          {sql.length > 0 && (
            <SimpleTable
              headers={['Prepared-SQL check switched off', 'Reason the code gives']}
              rows={sql.map((x) => [<Located name={x.sniffs.join(', ')} file={x.file} at={x} note={note(DESIGN_NOTE.sql(x))} />, x.reason || <Muted>none given</Muted>])}
              text={[1]} wrap={[0, 1]}
            />
          )}
          {isNum(r.exceptions_total) && r.exceptions_total > sql.length && (
            <Note>{num(r.exceptions_total)} {plural(r.exceptions_total, 'check')} switched off in all, each with the reason beside it in the code.</Note>
          )}
        </>
      )}
      <Stats className="mt-4">
        <Stat label="PHP files">{num(r.php_files)}</Stat>
        {wp && <Stat label="Templates">{num(r.templates)}</Stat>}
      </Stats>
    </>
  );
};

type DesignFinding = { id: string; title: string; unit: string; why: string; count: number; shown: number; body: React.ReactNode };

/** What each check reads as when it finds nothing, for the one line that lists them. */
function designClear(r: Summary): { id: string; none: string }[] {
  return [
    ...(r.wordpress ? [{ id: 'templates', none: 'templates with logic' }, { id: 'bootstrap', none: 'oversized bootstrap files' }] : []),
    ...(isNum(r.db_beside_requests) ? [{ id: 'mixed', none: 'queries beside request handling' }] : []),
    { id: 'big', none: 'files over 1,000 lines' }, { id: 'ctor', none: 'constructors adding hooks' }, { id: 'globals', none: 'custom globals' },
  ];
}

/** The checks that found something, most structural first. */
function designFindings(r: Summary): DesignFinding[] {
  const out: DesignFinding[] = [];
  const tmpl = (r.templates_with_logic_list || []) as Summary[];
  if (r.wordpress && r.templates_with_logic > 0) out.push({
    id: 'templates', title: 'Templates with logic', unit: 'template', count: r.templates_with_logic, shown: tmpl.length,
    why: 'Templates should only display data. Queries, outside calls or function definitions in one can’t be reused or tested.',
    body: <SimpleTable headers={['Template', 'Holds']} rows={tmpl.map((t) => [<Located file={t.file} at={t} note={note(DESIGN_NOTE.template(t).filter(Boolean))} />, t.has.join(', ')])} text={[1]} wrap={[0, 1]} />,
  });
  const mixed = (r.db_beside_requests_top || []) as FileHits[];
  if (r.db_beside_requests > 0) out.push({
    id: 'mixed', title: 'Queries beside request handling', unit: 'file', count: r.db_beside_requests, shown: mixed.length,
    why: 'These files both query the database and handle a request, so a table change or an input check has no single place to go.',
    body: <SimpleTable headers={['File', 'Queries']} rows={mixed.map((f) => [<FileAt f={f} note={note(DESIGN_NOTE.mixed(f).filter(Boolean))} />, num(f.count)])} wrap={[0]} />,
  });
  const boot = (r.bootstrap_bloat || []) as Summary[];
  if (r.wordpress && boot.length) out.push({
    id: 'bootstrap', title: 'Bootstrap files doing too much', unit: 'file', count: boot.length, shown: boot.length,
    why: 'functions.php or a plugin’s main file over 500 lines or 20 functions: everything lands in one file.',
    body: <SimpleTable headers={['File', 'Lines', 'Functions']} rows={boot.map((b) => [<Path file={b.file} note={note(DESIGN_NOTE.bootstrap(b))} />, num(b.lines), num(b.functions)])} wrap={[0]} />,
  });
  const big = (r.big_files_list || []) as Summary[];
  if (r.big_files > 0) out.push({
    id: 'big', title: 'Files over 1,000 lines', unit: 'file', count: r.big_files, shown: big.length,
    why: 'A file this big usually holds several jobs, so changes to any of them collide in it.',
    body: <SimpleTable headers={['File', 'Lines']} rows={big.map((b) => [<Path file={b.file} note={note(DESIGN_NOTE.big(b))} />, num(b.lines)])} wrap={[0]} />,
  });
  const ctors = (r.constructors_with_hooks_list || []) as Summary[];
  if (r.constructors_with_hooks > 0) out.push({
    id: 'ctor', title: 'Constructors that add hooks', unit: 'class', count: r.constructors_with_hooks, shown: ctors.length,
    why: 'Creating the object changes how WordPress behaves, so it can’t be built in a test, or twice, without side effects.',
    body: <SimpleTable headers={['Class', 'Hooks']} rows={ctors.map((c) => [<Located name={c.class} file={c.file} at={c} note={note(DESIGN_NOTE.ctor(c).filter(Boolean))} />, num(c.hooks)])} wrap={[0]} />,
  });
  const globals = (r.custom_global_top || []) as FileHits[];
  const shared = ((r.custom_globals || []) as Summary[]).filter((g) => g.writers > 1);
  if (r.custom_global_files > 0) out.push({
    id: 'globals', title: 'Custom globals', unit: 'file', count: r.custom_global_files, shown: globals.length,
    why: 'Any file can change a global, so a bug in one place shows up somewhere else.'
      + (shared.length ? ` Written in more than one file: ${listed(shared.slice(0, 5).map((g) => `$${g.name} (${g.writers})`))}.` : ''),
    body: <SimpleTable headers={['File', 'Uses']} rows={globals.map((f) => [<FileAt f={f} note={note(DESIGN_NOTE.global(f).filter(Boolean))} />, num(f.count)])} wrap={[0]} />,
  });
  return out;
}

const DESIGN_RULES = ['logicInTemplates', 'scatteredData', 'bloatedBootstrap', 'hooksInConstructors', 'customGlobals'];

/** What the card measures, for its footer. */
DesignCard.about = ({ r }) => (
  <>
    Where the PHP code keeps its database queries, request input and outside calls, and whether files with one job stay on it:
    {r.wordpress ? ' templates only display, bootstrap files only load the rest,' : ''} constructors only build their object and no state is shared through globals.
    Read from the code with patterns, so a finding is worth a look rather than proof. Open a file to see the lines and what to do.
  </>
);

/** The answer: what the checks found, or where data lives when they found nothing. Urgency follows the step's Fix-first rules. */
DesignCard.result = ({ r, s }) => {
  if (!isNum(r.php_files)) return null;
  const found = designFindings(r);
  const fix = fixFirstItems(s).filter((f) => DESIGN_RULES.includes(f.rule)).sort((a, b) => a.prio - b.prio)[0];
  const lead = found.map((f) => `${num(f.count)} ${f.title.toLowerCase()}`);
  const where = `queries in ${num(r.db_files)} ${plural(r.db_files, 'file')}, request input read in ${num(r.input_files)}`;
  return {
    sentence: lead.length ? upperFirst(listed(lead.slice(0, 3))) + (lead.length > 3 ? ` and ${lead.length - 3} more` : '') : `Nothing the organisation checks flag; ${where}`,
    urgency: !fix ? 'none' : fix.prio === 1 ? 'now' : fix.prio === 2 ? 'next' : 'later',
    allClear: false,
    explanations: lead.length && !fix ? ['None of these crosses a Fix-first threshold, so none makes the action list.'] : [],
  };
};
