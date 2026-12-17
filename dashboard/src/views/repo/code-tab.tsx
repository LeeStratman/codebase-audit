// The Code tab: every code check, grouped by report-card category so a grade
// leads straight to its evidence. One category shows at a time; the index down
// the side picks it, and a card's address opens its category at that card.
import { useEffect } from 'react';

import { GradeBadge } from '@/components/grade-badge';
import { Grid } from '@/components/kit';
import { CATEGORIES, type CategoryGrade, reportCard } from '@/lib/grading';
import { format } from '@/lib/router';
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
  { id: 'security', steps: [['secrets', 'Secrets in git history', SecretsCard, true], ['semgrep', 'Semgrep findings', SemgrepCard, true], ['webroot', 'Reachable from the web', WebrootCard, true], ['slim', 'Slim apps', SlimCard, true], ['dependencies', 'Dependencies', DependenciesCard, true], ['vendored_libs', 'Copied-in libraries', VendoredCard, true]] },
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

/** Which category to show, and which card to scroll to, from the address's section.
 *  A category id → that category; a card (step) id → its category and that card;
 *  absent or unknown → the first category, no card. */
export function codeSection(section: string | undefined): { group: string; card?: string } {
  if (section && CODE_GROUPS.some((g) => g.id === section)) return { group: section };
  const owner = section ? CODE_GROUPS.find((g) => g.steps.some(([name]) => name === section)) : undefined;
  return owner ? { group: owner.id, card: section } : { group: CODE_GROUPS[0].id };
}

export function CodeTab({ route }: { route: RepoRoute }) {
  const { repo, s } = useRepo();
  const rc = reportCard(s);
  const { group, card } = codeSection(route.section);
  const g = CODE_GROUPS.find((x) => x.id === group)!;
  const c = rc.cats.find((x) => x.id === g.id) as (CategoryGrade & { what: string }) | undefined;
  const label = groupLabel(g);
  // After the shell has scrolled to the top for the new page.
  useEffect(() => {
    if (!card) return;
    const id = requestAnimationFrame(() => document.getElementById(`sec-${card}`)?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(id);
  }, [card]);

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[180px_minmax(0,1fr)]">
      <nav aria-label="Categories" className="flex flex-wrap gap-1.5 text-[13px] lg:sticky lg:top-5 lg:flex-col lg:gap-px">
        <div className="hidden pl-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase lg:mb-1 lg:block">Categories</div>
        {CODE_GROUPS.map((x) => {
          const cat = rc.cats.find((y) => y.id === x.id);
          const current = x.id === group;
          return (
            <a
              key={x.id}
              href={format({ view: 'repo', repo: repo.name, tab: 'code', section: x.id })}
              aria-current={current ? 'page' : undefined}
              className={cn(
                'flex items-center justify-between gap-2 rounded-full border px-2.5 py-1 text-muted-foreground no-underline hover:text-foreground',
                'lg:rounded-none lg:border-0 lg:border-l-2 lg:py-1.5 lg:hover:border-l-foreground/40',
                current && 'font-semibold text-foreground lg:border-l-foreground',
              )}
            >
              {groupLabel(x)}
              {cat && cat.pts != null && <span className="text-fine tabular-nums text-muted-foreground">{cat.letter}</span>}
            </a>
          );
        })}
      </nav>
      <section id={`grp-${g.id}`} className="min-w-0">
        <div className="mb-3 flex items-start gap-3">
          {c && <GradeBadge grade={c.pts == null ? null : c.letter} label={label} explain={c.id} />}
          <div>
            <h2 className="text-[17px] font-semibold">{label}</h2>
            <p className="text-fine text-muted-foreground">{g.what || c?.what}</p>
          </div>
        </div>
        <StepCards s={s} steps={g.steps} />
      </section>
    </div>
  );
}
