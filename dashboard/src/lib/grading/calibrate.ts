// Calibration: the one place a Fix-first rule's claims are weighed against the evidence and the
// repository's own rules before they reach the reader. A rule says what it claims and how sure the
// audit is of each claim; this decides what survives, how it ranks, and which fix leads.
//
// No runtime imports, so `node --test` can load it directly (calibrate.test.ts).
import type { Summary } from '@/lib/store';

import type { RuleItem } from './fix-first';

export type ClaimState = 'confirmed' | 'weakened' | 'unchecked';

export type Claim = {
  /** One "why" sentence. */
  text: string;
  kind: 'security' | 'structure' | 'cost';
  state: ClaimState;
  /** The fact behind the state, or why it couldn't be checked. */
  note?: string;
};

export type Fix = { text: string; effort: 'S' | 'M' | 'L' };

/** What a rule in scope hands to calibration instead of a finished item. */
export type RawItem = Omit<RuleItem, 'why' | 'fix' | 'effort' | 'unchecked'> & {
  claims: Claim[];
  /** The smallest change: a test, a lint rule or a one-line guard. */
  guard: Fix;
  /** Added after the guard only when 'confirmed': the problem has happened, not just could. */
  restructure?: Fix & { warranted: ClaimState };
  /** Check names whose switched-off instances belong to this item: a PHPCS sniff prefix, or a tool
   *  name ('semgrep', 'phpcs') for every exception of that tool. */
  checks: string[];
  /** The rule's own known gaps. */
  unchecked?: string[];
};

type Exception = { file: string; line: number; tool: string; checks: string[]; reason: string };

/** How much a project's own structure rules lower a structure item: they already guard it. */
const RULES_WEIGHT = 0.3;
/** How much an item keeps when its security claim fell away but other claims stand. */
const NO_SECURITY_WEIGHT = 0.5;
const SHOWN_EXCEPTIONS = 3;

const design = (s: Summary): Summary | null => {
  const r = s?.results?.design;
  return r && (r.status === undefined || r.status === 'ok') ? r : null;
};
const fileName = (f: string) => `\`${f.split('/').pop()!.replace(/\.php$/, '')}\``;
const sentence = (t: string) => (/[.!?:]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);
const matches = (x: Exception, check: string) =>
  check === x.tool || (x.tool === 'phpcs' && x.checks.some((k) => k === '*' || k.startsWith(check)));

/** Applies the five decisions: keep, soften or drop each claim; rank against the project's own
 *  rules; lead with the smallest fix; price effort on it; and say what wasn't checked. Returns null
 *  when every claim is 'weakened'. Reads rules, docs and exceptions from the summary's design step;
 *  a missing field counts as 'unchecked'. */
export function calibrate(s: Summary, raw: RawItem): RuleItem | null {
  const { claims, guard, restructure, checks, unchecked: gaps, ...item } = raw;
  if (!claims.length || claims.every((c) => c.state === 'weakened')) return null;
  const d = design(s);
  const structural = claims.some((c) => c.kind === 'structure') || !!restructure;
  const rules: string[] = structural ? d?.structure_rules || [] : [];
  const docs: string[] | undefined = structural ? d?.rule_docs : [];
  const exceptions: Exception[] | undefined = d?.exceptions;
  const unchecked = [...(gaps || [])];
  const why: string[] = [];
  let { weight, prio } = item;

  // Claims: confirmed and unchecked stay as written; a weakened one is softened, or dropped if security.
  for (const c of claims) {
    if (c.state === 'weakened' && c.kind === 'security') why.push(sentence(`Not a security risk as far as checked: ${c.note || 'the evidence points the other way'}`));
    else if (c.state === 'weakened') why.push(`${sentence(c.text)} Less so here: ${sentence(c.note || 'the evidence is weak')}`);
    else why.push(sentence(c.text));
    if (c.state === 'unchecked' && c.note) unchecked.push(c.note);
  }
  const security = claims.filter((c) => c.kind === 'security');
  if (security.length && security.every((c) => c.state === 'weakened')) {
    weight = Math.round(weight * NO_SECURITY_WEIGHT);
    prio = Math.max(prio, 3) as RuleItem['prio'];
  }

  // Stated exceptions: shown for the reader to challenge, never counted against the code.
  const where = [...item.where];
  if (checks.length) {
    if (!exceptions) unchecked.push('the reasons given for switched-off checks (a report made before they were read)');
    else {
      const off = exceptions.filter((x) => checks.some((c) => matches(x, c)));
      if (off.length) {
        why.push(`${off.length} related check${off.length === 1 ? ' is' : 's are'} switched off in the code, each listed with the reason it gives: challenge the reasons, not the count.`);
        where.push(...off.slice(0, SHOWN_EXCEPTIONS).map((x) => ({
          path: x.file, line: x.line,
          label: `${x.checks[0] === '*' ? `${x.tool} check` : x.checks[0].split('.').slice(-2).join('.')} off: ${x.reason ? `“${x.reason.length > 90 ? `${x.reason.slice(0, 90)}…` : x.reason}”` : 'no reason given'}`,
        })));
      }
    }
  }

  // The project's own rules: name them, rank lower, and extend them rather than add beside them.
  const ruleNames = rules.slice(0, 3).map(fileName).join(', ') + (rules.length > 3 ? ' …' : '');
  if (rules.length) {
    why.push(`The repository enforces its own structure rules (${ruleNames}): judge this against them, and argue with a rule rather than around it.`);
    weight = Math.round(weight * RULES_WEIGHT);
  }
  if (structural && docs === undefined) unchecked.push('the project’s written guidance (a report made before it was looked for)');
  else if (docs?.length) {
    why.push(`Its written guidance (${docs.slice(0, 3).map((f) => `\`${f}\``).join(', ')}) may already settle this.`);
    unchecked.push(`whether ${docs.length === 1 ? `\`${docs[0]}\` covers` : 'the written guidance covers'} this`);
  }

  // Smallest fix first; the restructure only when the evidence says the problem has happened.
  const lead = rules.length ? `Add it to the existing rules (${ruleNames}) rather than beside them: ${guard.text}` : guard.text;
  const move = restructure?.warranted === 'confirmed' ? restructure : null;
  return {
    ...item, prio, weight, where,
    why: why.join(' '),
    fix: move ? `${sentence(lead)} Then: ${move.text}` : lead,
    effort: move ? move.effort : guard.effort,
    ...(unchecked.length ? { unchecked: [...new Set(unchecked)].join('; ') } : {}),
  };
}
