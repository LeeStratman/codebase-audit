// Grade Presenter: the one place a grade becomes something on screen. It turns
// a report card into the compact standing a page shows once, and into the full
// measure list behind any grade — addressable, so that list can be shared.
import { num } from '@/lib/format';
import {
  type CategoryGrade, type Grade, LETTERS, type Measure, type PersonMeasure,
  gradeTarget, personReportCard, reportCard,
} from '@/lib/grading';
import type { GlossaryEntry, MeasureGlossary } from '@/lib/glossary';
import type { Route } from '@/lib/router';
import type { Dataset, Summary } from '@/lib/store';

export type GradeDetailAddress = { repo: string; category: string | 'all' };
/** One person's grades on the code they own in one repository. */
export type PersonDetailAddress = { person: string; repo: string };

export type CategoryStanding = {
  id: string;
  label: string;
  letter: Grade | null;
  /** The measure furthest from its target, worded; or why nothing is graded. */
  weakest: string;
  cappedBy?: string;
  detail: GradeDetailAddress;
};

export type Standing = {
  overall: Grade | null;
  gpa: number | null;
  strongest: string | null;
  weakest: string | null;
  categories: CategoryStanding[];
  detail: GradeDetailAddress;
};

export type MeasureRow = {
  label: string;
  /** Already formatted; an em dash when the measure didn't apply or didn't run. */
  value: string;
  target: string;
  letter: Grade | null;
  glossary: GlossaryEntry | null;
  /** Why this measure has no value, when the reason is about the subject rather than the audit. */
  note?: string;
};

export type CategoryDetail = {
  id: string;
  label: string;
  letter: Grade | null;
  what: string;
  rows: MeasureRow[];
  notGraded?: string;
};

export type GradeDetail = {
  overall: Grade | null;
  gpa: number | null;
  categories: CategoryDetail[];
  open: string | 'all';
};

export type GradeDetailError =
  | { error: 'ungraded-category'; category: string }
  | { error: 'no-person-grades'; person: string; repo: string };

/** The measure that holds a category back, worded for the standing. */
function weakestMeasure(c: CategoryGrade): string {
  const graded = c.measures.filter((m) => m.pts != null);
  if (!graded.length) return c.notGraded || 'Not measured in this audit.';
  const w = graded.slice().sort((a, b) => a.pts! - b.pts!)[0];
  if (w.pts === 4) return 'Every measure meets its target.';
  return `${w.label}: ${w.fmt(w.value!)} (A needs ${gradeTarget(w)})`;
}

function row(m: Measure, g: MeasureGlossary): MeasureRow {
  return {
    label: m.label,
    value: m.value == null ? '—' : m.fmt(m.value),
    target: gradeTarget(m),
    letter: m.pts == null ? null : LETTERS[m.pts],
    glossary: m.id ? g.lookup({ id: m.id, density: 'full' }) : null,
  };
}

/** How one repository stands: the overall grade, where it is strong and weak,
 *  and each category with the measure holding it back. Rendered once per page. */
export function standing(latest: Summary): Standing {
  const rc = reportCard(latest);
  const repo = String(latest.target);
  const graded = rc.cats.filter((c) => c.pts != null);
  const best = graded.slice().sort((a, b) => b.pts! - a.pts!)[0];
  const worst = graded.slice().sort((a, b) => a.pts! - b.pts!)[0];
  const differ = !!best && !!worst && best !== worst;
  return {
    overall: rc.gpa == null ? null : rc.overall,
    gpa: rc.gpa,
    strongest: differ ? best.label : null,
    weakest: differ ? worst.label : null,
    categories: rc.cats.map((c) => ({
      id: c.id,
      label: c.label,
      letter: c.pts == null ? null : c.letter,
      weakest: weakestMeasure(c),
      cappedBy: c.capped && c.cappedBy ? c.cappedBy : undefined,
      detail: { repo, category: c.id },
    })),
    detail: { repo, category: 'all' },
  };
}

/** Every measure behind every grade, with its value, target and explanation. */
export function detail(address: GradeDetailAddress, data: Dataset, g: MeasureGlossary): GradeDetail | GradeDetailError {
  const repo = data.repos.find((r) => r.name === address.repo)!;
  const rc = reportCard(repo.latest);
  if (address.category !== 'all' && !rc.cats.some((c) => c.id === address.category)) {
    return { error: 'ungraded-category', category: address.category };
  }
  return {
    overall: rc.gpa == null ? null : rc.overall,
    gpa: rc.gpa,
    categories: rc.cats.map((c) => ({
      id: c.id,
      label: c.label,
      letter: c.pts == null ? null : c.letter,
      what: c.what,
      rows: c.measures.map((m) => row(m, g)),
      notGraded: c.notGraded ?? undefined,
    })),
    open: address.category,
  };
}

/** Why a person's category has no grade, in the words the profile already used. */
function personNotGraded(c: { pts: number | null; measures: PersonMeasure[] }): string | undefined {
  if (c.pts != null) return undefined;
  return c.measures.every((m) => m.base === 0)
    ? 'No code of this kind.'
    : 'Too little code of this kind to grade, or not measured in this audit.';
}

function personRow(m: PersonMeasure, g: MeasureGlossary): MeasureRow {
  return {
    label: m.label,
    value: m.value == null ? '—' : m.fmt(m.value),
    target: gradeTarget(m),
    letter: m.pts == null ? null : LETTERS[m.pts],
    glossary: m.id ? g.lookup({ id: m.id, density: 'full' }) : null,
    note: m.value == null && !m.enough ? `too little code (${num(Math.round(m.base))} ${m.person.unit || 'lines'})` : undefined,
  };
}

/** A subject's counts in one repository. The repository's own list covers everyone
 *  the audit credits — including imported code and former colleagues, who have no
 *  profile — so it is tried first; a contributor's profile is the fallback. */
function personCounts(a: PersonDetailAddress, data: Dataset): Summary | null {
  const project = data.contributors?.projects?.[a.repo] as Summary | undefined;
  const byRepo = ((project?.grades || []) as Summary[]).find((r) => r.name === a.person);
  if (byRepo) return byRepo.counts;
  const person = data.contributors?.people.find((x) => x.name === a.person) as Summary | undefined;
  return ((person?.grades?.repos || []) as Summary[]).find((r) => r.repo === a.repo)?.counts ?? null;
}

/** Every measure behind one subject's grades in one repository, in the same shape
 *  as a repository's own, so one rendering serves both. */
export function personDetail(a: PersonDetailAddress, data: Dataset, g: MeasureGlossary): GradeDetail | GradeDetailError {
  const counts = personCounts(a, data);
  const target = data.reports.targets.find((x) => x.target === a.repo);
  if (!counts || !target) return { error: 'no-person-grades', person: a.person, repo: a.repo };
  const rc = personReportCard(counts, target.runs[target.runs.length - 1]);
  return {
    overall: rc.gpa == null ? null : (rc.overall as Grade),
    gpa: rc.gpa,
    categories: rc.cats.map((c) => ({
      id: c.id,
      label: c.label,
      letter: c.pts == null ? null : c.letter,
      what: c.what,
      rows: c.measures.map((m) => personRow(m, g)),
      notGraded: personNotGraded(c),
    })),
    open: 'all',
  };
}

// ---- addressing: a detail view is a Route, so it can be bookmarked and shared ----

const PREFIX = 'measures';

export function toRoute(a: GradeDetailAddress): Route {
  return { view: 'repo', repo: a.repo, tab: 'summary', section: a.category === 'all' ? PREFIX : `${PREFIX}-${a.category}` };
}

export function fromRoute(route: Extract<Route, { view: 'repo' }>): GradeDetailAddress | null {
  const sec = route.section;
  if (route.tab !== 'summary' || !sec || !sec.startsWith(PREFIX)) return null;
  if (sec === PREFIX) return { repo: route.repo, category: 'all' };
  if (sec[PREFIX.length] !== '-') return null;
  return { repo: route.repo, category: sec.slice(PREFIX.length + 1) };
}

export function personToRoute(a: PersonDetailAddress): Route {
  return { view: 'team', tab: 'contributors', person: a.person, section: `${PREFIX}-${a.repo}` };
}

export function personFromRoute(route: Extract<Route, { view: 'team' }>): PersonDetailAddress | null {
  const sec = route.section;
  if (!route.person || !sec || !sec.startsWith(`${PREFIX}-`)) return null;
  return { person: route.person, repo: sec.slice(PREFIX.length + 1) };
}

/** The same measures, reached from a repository's People tab instead of a profile. */
export function repoPersonToRoute(a: PersonDetailAddress): Route {
  return { view: 'repo', repo: a.repo, tab: 'people', section: `${PREFIX}-${a.person}` };
}

export function repoPersonFromRoute(route: Extract<Route, { view: 'repo' }>): PersonDetailAddress | null {
  const sec = route.section;
  if (route.tab !== 'people' || !sec || !sec.startsWith(`${PREFIX}-`)) return null;
  return { person: sec.slice(PREFIX.length + 1), repo: route.repo };
}
