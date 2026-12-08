// The Code tab: every code check, grouped by report-card category so a grade
// leads straight to its evidence. An index down the side jumps to each group.
import { useEffect } from 'react';

import { GradeBadge } from '@/components/grade-badge';
import { Grid } from '@/components/kit';
import { CATEGORIES, type CategoryGrade, reportCard } from '@/lib/grading';
import { replace } from '@/lib/router';
import type { Summary } from '@/lib/store';
import { cn } from '@/lib/utils';

import { JsLintCard, PhpstanCard, TypecheckCard } from './cards/correctness';
import {
  ArchitectureCard, CommentsCard, ComplexityCard, DesignCard, DuplicationCard, MmiCard, ModulesCard, PhpmetricsCard, SmellsCard,
} from './cards/maintainability';
import { GuidanceCard, PhpcsCard, PracticesCard, SizeCard, TestsCard } from './cards/practice';
import { DependenciesCard, SecretsCard, SemgrepCard, SlimCard, VendoredCard, WebrootCard } from './cards/security';
import { type CardBody, StepCard, useRepo } from './parts';
import type { RepoRoute } from './repo-page';

type StepSpec = [name: string, title: string, body: CardBody, wide?: boolean];
type Group = { id: string; label?: string; what?: string; steps: StepSpec[] };

export const CODE_GROUPS: Group[] = [
  { id: 'security', steps: [['secrets', 'Secrets in git history', SecretsCard, true], ['semgrep', 'Semgrep findings', SemgrepCard, true], ['webroot', 'Reachable from the web', WebrootCard, true], ['slim', 'Slim', SlimCard, true], ['dependencies', 'Dependencies', DependenciesCard, true], ['vendored_libs', 'Copied-in libraries', VendoredCard]] },
  { id: 'correctness', steps: [['phpstan', 'PHP static analysis (PHPStan)', PhpstanCard, true], ['js_lint', 'JavaScript lint', JsLintCard], ['typecheck', 'TypeScript type check (tsc)', TypecheckCard]] },
  { id: 'maintainability', steps: [['complexity', 'Complexity', ComplexityCard, true], ['duplication', 'Duplication', DuplicationCard, true], ['smells', 'Code smells', SmellsCard, true], ['comments', 'Comments', CommentsCard, true], ['phpmetrics', 'Maintainability (phpmetrics)', PhpmetricsCard, true], ['architecture', 'Architecture', ArchitectureCard, true], ['modules', 'Modules and encapsulation', ModulesCard, true], ['mmi', 'Modularity Maturity Index', MmiCard, true], ['design', 'Code organisation', DesignCard, true]] },
  { id: 'standards', steps: [['phpcs', 'PHP coding standards (PHPCS)', PhpcsCard, true]] },
  { id: 'testing', steps: [['tests', 'Tests', TestsCard, true]] },
  { id: 'delivery', steps: [['practices', 'Delivery and practices', PracticesCard, true], ['guidance', 'AI steering and docs', GuidanceCard, true]] },
  { id: 'size', label: 'Size', what: 'How much code there is, for context. Not graded.', steps: [['size', 'Size', SizeCard, true]] },
];

export const groupLabel = (g: Group) => g.label || CATEGORIES.find((c) => c.id === g.id)!.label;

/** The step cards that apply: the MMI and Slim cards only for apps they apply to. */
export function StepCards({ s, steps }: { s: Summary; steps: StepSpec[] }) {
  const applies = (name: string) => s.results?.[name] && s.results[name].status !== 'skipped';
  return (
    <Grid>
      {steps.filter(([name]) => (name !== 'mmi' && name !== 'slim') || applies(name))
        .map(([name, title, body, wide]) => <StepCard key={name} name={name} title={title} body={body} wide={wide} />)}
    </Grid>
  );
}

/** Scrolls to a group (#grp-…) or a single step's card (#sec-…). */
export function jumpTo(id: string) {
  const el = document.getElementById(`grp-${id}`) || document.getElementById(`sec-${id}`);
  el?.scrollIntoView({ block: 'start' });
  return !!el;
}

export function CodeTab({ route }: { route: RepoRoute }) {
  const { s } = useRepo();
  const rc = reportCard(s);
  // After the shell has scrolled to the top for the new page.
  useEffect(() => {
    if (!route.section) return;
    const id = requestAnimationFrame(() => jumpTo(route.section!));
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[180px_minmax(0,1fr)]">
      <nav aria-label="On this page" className="flex flex-wrap gap-1.5 text-[13px] lg:sticky lg:top-5 lg:flex-col lg:gap-px">
        <div className="hidden pl-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase lg:mb-1 lg:block">On this page</div>
        {CODE_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => { if (jumpTo(g.id)) replace({ ...route, tab: 'code', section: g.id }); }}
            className={cn(
              'cursor-pointer rounded-full border px-2.5 py-1 text-left text-muted-foreground hover:text-foreground',
              'lg:rounded-none lg:border-0 lg:border-l-2 lg:py-1.5 lg:hover:border-l-foreground/40',
              route.section === g.id && 'text-foreground lg:border-l-foreground',
            )}
          >
            {groupLabel(g)}
          </button>
        ))}
      </nav>
      <div className="min-w-0">
        {CODE_GROUPS.map((g) => {
          const c = rc.cats.find((x) => x.id === g.id) as (CategoryGrade & { what: string }) | undefined;
          const label = groupLabel(g);
          return (
            <section key={g.id} id={`grp-${g.id}`} className="mb-8 scroll-mt-4">
              <div className="mb-3 flex items-start gap-3">
                {c && <GradeBadge grade={c.pts == null ? null : c.letter} label={label} explain={c.id} />}
                <div>
                  <h2 className="text-[17px] font-semibold">{label}</h2>
                  <p className="text-fine text-muted-foreground">{g.what || c?.what}</p>
                </div>
              </div>
              <StepCards s={s} steps={g.steps} />
            </section>
          );
        })}
      </div>
    </div>
  );
}
