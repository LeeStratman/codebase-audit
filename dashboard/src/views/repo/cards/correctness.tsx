// Correctness step cards: PHPStan, ESLint and the TypeScript type check.
import { H3, Mono, Note, Tiles, num, plural } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import type { Summary } from '@/lib/store';

import { type CardBody, Path, isNum } from '../parts';

export const PhpstanCard: CardBody = ({ r }) => {
  const levels = Object.entries((r.by_level || {}) as Record<string, Summary>).map(([lvl, v]) => [
    lvl, num(v.errors), num(v.errors_excl_unresolved), num(v.per_kloc_excl_unresolved ?? v.per_kloc, 1), num(v.unresolved_symbols),
  ]);
  const d = r.baseline_level_detail || {};
  return (
    <>
      <SimpleTable headers={['Level', 'Errors', 'Excl. unresolved', 'Per KLOC', 'Unresolved symbols']} rows={levels} />
      <Note>
        Analysed as PHP {r.php_version_analysed || '—'}
        {r.highest_clean_level_checked != null && ` · clean up to level ${r.highest_clean_level_checked}`}
      </Note>
      <H3>Top error types</H3>
      <SimpleTable headers={['Identifier', 'Count']} rows={((d.top_identifiers || []) as Summary[]).map((x) => [<Mono>{x.identifier}</Mono>, num(x.count)])} />
      <H3>Files with most errors</H3>
      <SimpleTable headers={['File', 'Errors']} rows={((d.top_files || []) as Summary[]).map((x) => [<Path file={x.file} />, num(x.errors)])} />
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
  if (r.findings === 0 && !unparsed) return { sentence: 'No lint findings', tone: 'good', allClear: true };
  if (r.findings === 0) return { sentence: `No lint findings, but ${num(unparsed)} ${plural(unparsed, 'file')} could not be parsed`, tone: 'warn', allClear: false };
  return {
    sentence: `${num(r.findings)} lint ${plural(r.findings, 'finding')}${security ? `, ${num(security)} security` : ''}`,
    tone: security ? 'bad' : 'warn',
    allClear: false,
  };
};

TypecheckCard.result = ({ r }) => {
  if (!isNum(r.errors)) return null;
  const configErrors = Array.isArray(r.config_errors) ? r.config_errors.length : 0;
  const caveat = r.node_modules_linked ? [] : ['No node_modules in the checkout, so imported packages’ types were missing.'];
  if (r.errors === 0 && !configErrors) return { sentence: 'No type errors', tone: 'good', allClear: true };
  return {
    sentence: configErrors && !r.errors ? 'The tsconfig has errors' : `${num(r.errors)} type ${plural(r.errors, 'error')}`,
    tone: 'bad',
    allClear: false,
    explanations: caveat,
  };
};
