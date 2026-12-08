// Correctness step cards: PHPStan, ESLint and the TypeScript type check.
import { H3, Mono, Note, type Urgency, Tiles, num, plural } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import { gpaLetter, reportCard } from '@/lib/grading';
import type { Summary } from '@/lib/store';

import { type CardBody, Path, isNum } from '../parts';

// PHPStan's levels, lowest first. The grade reads level 6, counting errors without
// the ones about symbols the audit can't see (code from outside the repository).
const GRADED_LEVEL = '6';
const phpstanLevels = (r: Summary) => Object.entries((r.by_level || {}) as Record<string, Summary>)
  .sort(([a], [b]) => Number(a) - Number(b));
const levelErrors = (v: Summary): number | undefined => (isNum(v.errors_excl_unresolved) ? v.errors_excl_unresolved : isNum(v.errors) ? v.errors : undefined);

export const PhpstanCard: CardBody = ({ r }) => {
  const levels = phpstanLevels(r);
  const d = r.baseline_level_detail || {};
  const ids = ((d.top_identifiers || []) as Summary[]).map((x) => [<Mono>{x.identifier}</Mono>, num(x.count)]);
  const files = ((d.top_files || []) as Summary[]).map((x) => [<Path file={x.file} />, num(x.errors)]);
  return (
    <>
      {levels.length > 1 && (
        <>
          <H3>By level</H3>
          <SimpleTable
            headers={['Level', 'Errors', 'Per 1,000 lines', 'Unresolved symbols (not counted)']}
            rows={levels.map(([lvl, v]) => [
              lvl === GRADED_LEVEL ? <>{lvl} <span className="text-muted-foreground">(graded)</span></> : lvl,
              num(levelErrors(v)), num(v.per_kloc_excl_unresolved ?? v.per_kloc, 1), num(v.unresolved_symbols),
            ])}
          />
        </>
      )}
      {(ids.length > 0 || files.length > 0) && (
        <div className="grid gap-x-6 lg:grid-cols-2">
          <div>
            <H3>Most common errors{d.level != null && ` at level ${d.level}`}</H3>
            <SimpleTable headers={['Identifier', 'Count']} rows={ids} />
          </div>
          <div>
            <H3>Files with the most errors</H3>
            <SimpleTable headers={['File', 'Errors']} rows={files} text={[0]} />
          </div>
        </div>
      )}
    </>
  );
};

export const JsLintCard: CardBody = ({ r }) => (
  <>
    <Tiles>
      <MetricTile label="Findings" value={num(r.findings)} meaning={`${num(r.files)} files`} />
      <MetricTile label="Per 1,000 lines" value={r.per_kloc == null ? '—' : num(r.per_kloc, 1)} meaning="JS/TS" />
      <MetricTile
        label="Security findings" value={r.security_findings == null ? '—' : num(r.security_findings)}
        band={r.security_findings ? 'warn' : r.security_findings === 0 ? 'good' : 'na'}
        meaning={r.security_findings == null ? 'not measured in this run' : 'eslint-plugin-security'}
      />
      <MetricTile label="Files not parsed" value={num(r.files_not_parsed)} band={r.files_not_parsed ? 'warn' : 'na'} />
    </Tiles>
    <SimpleTable headers={['Rule', 'Findings']} rows={((r.top_rules || []) as Summary[]).map((x) => [<Mono>{x.rule}</Mono>, num(x.count)])} />
  </>
);

export const TypecheckCard: CardBody = ({ r }) => (
  <>
    <Tiles>
      <MetricTile label="Type errors" value={num(r.errors)} band={r.errors ? 'warn' : 'good'} meaning={`${num(r.files_checked)} files checked`} />
      <MetricTile label="Per 1,000 lines" value={r.per_kloc == null ? '—' : num(r.per_kloc, 1)} meaning="TypeScript" />
      <MetricTile label="Unresolved" value={num(r.unresolved)} band={r.unresolved ? 'warn' : 'na'} meaning="missing modules or types; not graded" />
    </Tiles>
    {(r.config_errors || []).length > 0 && (
      <Note>tsconfig: {(r.config_errors as string[]).map((e, i) => <span key={i}>{i > 0 && <br />}{e}</span>)}</Note>
    )}
    <SimpleTable headers={['File', 'Errors']} rows={((r.top_files || []) as Summary[]).map((f) => [<Path file={f.file} />, num(f.errors)])} text={[0]} empty="No type errors." className="mt-3" />
    {(r.top_codes || []).length > 0 && (
      <SimpleTable headers={['Error', 'Count']} rows={(r.top_codes as Summary[]).map((x) => [<Mono>{x.code}</Mono>, num(x.count)])} className="mt-3" />
    )}
  </>
);

// ---- results: the answer each card leads with --------------------------------

JsLintCard.result = ({ r }) => {
  if (!isNum(r.findings)) return null;
  const unparsed = isNum(r.files_not_parsed) ? r.files_not_parsed : 0;
  const security = isNum(r.security_findings) ? r.security_findings : 0;
  if (r.findings === 0 && !unparsed) return { sentence: 'No lint findings', urgency: 'none', allClear: true };
  if (r.findings === 0) return { sentence: `No lint findings, but ${num(unparsed)} ${plural(unparsed, 'file')} could not be parsed`, urgency: 'later', allClear: false };
  return {
    sentence: `${num(r.findings)} lint ${plural(r.findings, 'finding')}${security ? `, ${num(security)} security` : ''}`,
    urgency: 'later', // the Fix-first list ranks lint findings, security rules included, as later
    allClear: false,
  };
};

TypecheckCard.result = ({ r }) => {
  if (!isNum(r.errors)) return null;
  const configErrors = Array.isArray(r.config_errors) ? r.config_errors.length : 0;
  const caveat = r.node_modules_linked ? [] : ['No node_modules in the checkout, so imported packages’ types were missing.'];
  if (r.errors === 0 && !configErrors) return { sentence: 'No type errors', urgency: 'none', allClear: true };
  return {
    sentence: configErrors && !r.errors ? 'The tsconfig has errors' : `${num(r.errors)} type ${plural(r.errors, 'error')}`,
    urgency: 'later', // as the Fix-first list ranks type errors
    allClear: false,
    explanations: caveat,
  };
};

// By the grade's own points for this measure (4 = A … 0 = F): C and below are quality debt the
// Fix-first list ranks later; A and B leave nothing to do.
const PHPSTAN_URGENCY: Urgency[] = ['later', 'later', 'later', 'none', 'none'];

PhpstanCard.result = ({ r, s }) => {
  const levels = phpstanLevels(r);
  const graded = (r.by_level || {})[GRADED_LEVEL] as Summary | undefined;
  const errors = graded && levelErrors(graded);
  if (!isNum(errors)) return null;
  const notes = [
    // "8.3-" is PHPCompatibility's "8.3 and later".
    r.php_version_analysed && `Analysed as PHP ${String(r.php_version_analysed).replace(/-$/, ' or later')}.`,
    isNum(graded!.unresolved_symbols) && graded!.unresolved_symbols > 0
      && `${num(graded!.unresolved_symbols)} errors about missing classes, functions or constants are left out at level ${GRADED_LEVEL}.`,
  ].filter(Boolean) as string[];
  const deeper = levels.filter(([lvl, v]) => Number(lvl) > Number(GRADED_LEVEL) && levelErrors(v));
  const cleanTo = r.highest_clean_level_checked;
  if (errors === 0) {
    if (!deeper.length) {
      return { sentence: `No errors at level ${cleanTo ?? GRADED_LEVEL}${cleanTo != null && String(cleanTo) !== GRADED_LEVEL ? ', the highest level checked' : ''}`, urgency: 'none', allClear: true };
    }
    const [lvl, v] = deeper[0];
    return {
      sentence: `No errors at level ${GRADED_LEVEL} (graded)${cleanTo != null ? `, clean up to level ${cleanTo}` : ''}; ${num(levelErrors(v))} at level ${lvl}`,
      urgency: 'later', allClear: false, explanations: notes,
    };
  }
  const m = reportCard(s).cats.flatMap((c) => c.measures).find((x) => x.id === 'phpstan');
  const perK = graded!.per_kloc_excl_unresolved ?? graded!.per_kloc;
  return {
    sentence: `${num(errors)} ${plural(errors, 'error')} at level ${GRADED_LEVEL}${isNum(perK) ? `, ${num(perK, 1)} per 1,000 PHP lines` : ''}${m?.pts != null ? ` (grade ${gpaLetter(m.pts)})` : ''}`,
    urgency: m?.pts != null ? PHPSTAN_URGENCY[m.pts] : 'later',
    allClear: false,
    explanations: notes,
  };
};
