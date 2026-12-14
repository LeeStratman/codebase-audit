// Reference: how every number on the dashboard is gathered, which tools produce
// it, and what it can't tell you. Tool versions and grade thresholds are read
// from the loaded reports and CATEGORIES (src/lib/grading/model.ts), so they stay in
// step with what the dashboard actually uses; the prose is hand-written.
import { useEffect } from 'react';

import { Note, Section, num } from '@/components/kit';
import { PageHeader } from '@/components/page-header';
import { SimpleTable } from '@/components/simple-table';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CATEGORIES } from '@/lib/grading';
import { type Route, format, replace } from '@/lib/router';
import type { Dataset } from '@/lib/store';
import { cn } from '@/lib/utils';

export type ReferenceRoute = Extract<Route, { view: 'reference' }>;

const C = ({ children }: { children: React.ReactNode }) => <code className="font-mono text-[0.92em]">{children}</code>;

type StepDoc = { step: string; tool: string | null; extra?: string; what: string };
const STEPS: StepDoc[] = [
  { step: 'size', tool: null, what: 'Non-blank lines by language, production and tests counted apart.' },
  { step: 'complexity', tool: 'lizard', what: 'Cyclomatic complexity of every PHP, JS and TS function: mean, share over 10 and 20, long functions and parameter lists.' },
  { step: 'duplication', tool: 'lizard', what: 'Duplicated blocks and the duplicate rate (import lists and file headers left out of the largest clones).' },
  { step: 'smells', tool: 'lizard', extra: 'git log', what: 'Fowler and Beck’s code smells as heuristics: long functions (50+ lines), large classes (300+ lines or 20+ methods), long parameter lists (5+, constructors and destructured props left out), data clumps (3+ parameter names shared by 3+ functions, framework signatures ignored), mysterious names (placeholders anywhere, one letter in functions over 10 lines) and change coupling across folders. Graded per 1,000 lines under Maintainability. Primitive obsession isn’t measured.' },
  { step: 'comments', tool: null, extra: 'git blame', what: 'Commented-out code (comment lines that read as statements; doc comments and examples left out), TODO/FIXME/HACK markers dated from git as of the audited commit, and doc comments whose @param names don’t match the function’s parameters. Shown for context; not graded. The comments’ wording stays in raw/, never the summary.' },
  { step: 'phpcs', tool: 'phpcs', extra: 'phpcs-base', what: 'Coding-standard errors per 1,000 PHP lines, grouped into security, PHP compatibility, i18n, naming, docs and formatting. Formatting is excluded when comparing repositories.' },
  { step: 'phpstan', tool: 'phpstan', what: 'Static type analysis at each configured level; the dashboard uses level 6, with "symbol not found" errors counted apart.' },
  { step: 'phpmetrics', tool: 'phpmetrics', what: 'Maintainability index, coupling and cohesion per PHP class.' },
  { step: 'semgrep', tool: 'semgrep', what: 'Security and correctness rules for PHP, JS/TS and secrets (p/php, p/javascript, p/typescript, p/secrets).' },
  { step: 'secrets', tool: 'gitleaks', what: 'Secrets in the current code and across every branch’s full history. Values are redacted.' },
  { step: 'webroot', tool: null, extra: 'PHP tokenizer', what: 'Finds the folder the server serves (public/, a WordPress plugin or theme, or a root index.php) and lists what in it a browser could request: command-line scripts with no php_sapi_name() check (high), keys, logs, backups and .env files (high), committed vendor/, config and data files, and PHP that runs code but takes no input (medium). Reads the committed tree only, so server config can block what it lists. Not graded; high findings feed Fix these first.' },
  { step: 'slim', tool: 'semgrep', extra: 'PHP tokenizer', what: 'Slim 4 apps only. Lists each app’s bootstrap, its app middleware in the order Slim adds it (following requires across files) and every route with the middleware that protects it. Flags error details shown to visitors and CORS origins copied from the request (high), apps where no route has auth middleware and the bootstrap runs no login code (high), middleware added outside the error handler, superglobals and exit/die in handlers, and html_entity_decode() over JSON (medium). Login enforced by the web server isn’t visible. Not graded; high findings feed Fix these first.' },
  { step: 'dependencies', tool: null, extra: 'composer audit, npm audit', what: 'Known advisories in installed packages (all and production-only) and packages a major version behind.' },
  { step: 'vendored_libs', tool: null, what: 'Libraries copied into the tree instead of installed (PHPMailer, Braintree SDK, jQuery), with the advisories their version predates.' },
  { step: 'js_lint', tool: null, extra: 'ESLint 9', what: 'Findings per 1,000 JS/TS lines from one neutral rule set (recommended, typescript-eslint, react, react-hooks, eslint-plugin-security; no style rules). Security-rule findings are graded under Security, the rest under Correctness.' },
  { step: 'typecheck', tool: null, extra: 'tsc', what: 'TypeScript type errors per 1,000 TS lines under each repository’s own tsconfig.json, with the repository’s own TypeScript when installed. Package types come from the checkout’s node_modules; missing-module and missing-type errors are counted apart and not graded.' },
  { step: 'tests', tool: null, what: 'Test files, approximate case counts and test lines per production line.' },
  { step: 'git_health', tool: null, extra: 'git log', what: 'Activity, authors, bus factor, commit size, Jira keys, fix/revert ratio, churn × complexity hotspots, work waiting on development branches.' },
  { step: 'practices', tool: null, what: 'Reads CI config, manifests and dotfiles: which checks CI runs, whether the production deploy waits for them, lockfiles, pinned runtimes, .env handling, setup docs.' },
  { step: 'guidance', tool: null, what: 'Reads CLAUDE.md, AGENTS.md, .claude/ skills, commands, agents, settings and hooks, MCP config, editor rules and .lattice/: whether there are instructions for AI assistants at the root, whether they say how to build, test and follow conventions, and whether the paths and npm/composer/make commands they name exist. Also the README (purpose, run, test), CONTRIBUTING, CODEOWNERS, pull request template, and LICENSE/SECURITY (public repositories) and CHANGELOG (released ones). Not graded.' },
  { step: 'architecture', tool: 'application-viewer', what: 'A tree-sitter map of PHP and JS/TS: circular dependencies, broken layer rules, dead code, REST routes with no caller. Also average component dependency (ACD, Lakos): how many files each file reaches through its dependencies, itself included, averaged over all files; relative ACD is that as a share of the file count, so apps of different size compare.' },
  { step: 'mmi_review', tool: null, extra: 'Claude Code', what: 'MMI apps only: answers the five MMI questions that need a reviewer (clear responsibilities, structure and interfaces visible in folders or namespaces, patterns named, domain kept apart from technical code) as no, partial or yes, with a reason. Judgment; can vary between runs.' },
  { step: 'modules', tool: 'application-viewer', what: 'Every repository: the modules the code names itself (a composer autoload prefix, a package manifest, a workspace, a folder), each graded 0-10 on having a public interface, hiding its implementation and staying out of other modules. Where clustering disagrees with a boundary it is listed, not graded. Reported, not graded.' },
  { step: 'mmi', tool: null, what: 'MMI apps only: the Modularity Maturity Index, 0-10, from the code map, lizard and the reviewer. Reported, not graded.' },
  { step: 'design', tool: null, what: 'Pattern scan of production PHP: where database queries, raw request input and outbound HTTP calls live; in WordPress code, templates that query or handle input and an oversized functions.php or plugin main file; files over 1,000 lines; hooks added in constructors; custom globals. Not graded; feeds Fix these first.' },
  { step: 'web', tool: 'lighthouse', what: 'The live site, not the audited commit: performance, accessibility, best-practice and SEO scores, median of 3 mobile runs per URL. A repository with web.serve and no web.urls is instead started locally from the audited commit (WordPress Playground, PHP’s built-in server or its own command); its performance is shown but not graded.' },
  { step: 'a11y', tool: null, extra: 'Playwright + axe-core', what: 'Same pages as web (live or local). Crawls up to 25 sitemap pages at desktop and phone width, opens menus and toggles, tabs through the page for keyboard problems. WCAG 2.2 A/AA rules.' },
];

const LIMITS: [string, React.ReactNode][] = [
  ['Signals, not verdicts', 'Every number here is a lead for a person to check. Static analysers report false positives, miss real bugs, and can’t tell deliberate code from a mistake. A good grade means nothing obvious was found, not that the code is correct or secure.'],
  ['Our thresholds, not an industry standard', 'The grade bands were set for this audit and calibrated so they separate these repositories. They are a starting point for conversation; another team would draw the lines elsewhere.'],
  ['One bar for every repository', 'Every repo is held to the same shared rule set, ignoring its own exclusions. A repo that deliberately follows a different convention will score lower on Standards than its own linter would suggest.'],
  ['Comparisons need context', 'Repositories differ in age, size, purpose and how many people work on them. A dormant brochure site and an active payments service are graded on the same scale but don’t carry the same risk.'],
  ['Not for performance reviews', 'Contributor figures depend on which repositories someone was assigned, how their work was split into branches, whether Jira keys were used, and who touched a line last. They are meant to spot where help or knowledge-sharing is needed, never to rank or rate people. There are no letter grades for people, and positions only show when 5 or more people can be compared.'],
  ['Attribution is approximate', <><C>git blame</C> credits a line to whoever last changed it substantively, so refactoring someone else’s code inherits their findings. Bug tracing (SZZ) only works when a fix is linked to a Jira issue, so defect and change-failure rates are a floor, not a full count.</>],
  ['Live-site figures are a different snapshot', 'Lighthouse and the accessibility crawl measure the site as deployed today, which may not match the commit the code checks audited. Performance scores vary run to run; the median of three is kept.'],
  ['Automated accessibility is partial', 'Automated rules catch roughly a third of accessibility issues. Keyboard checks are heuristics. A clean result does not mean a site is accessible; a manual review with assistive technology is still needed.'],
  ['Not measured yet', 'Test coverage, unless a target names the coverage files its own test run writes (then CRAP change risk is measured from them), Bitbucket pull-request reviews, required builds and branch permissions, pipeline pass rates, production error logs. Each repository’s own ESLint config isn’t used: one neutral rule set is applied to all.'],
  ['Privacy', <>Reports name authors and the files that held secrets, and raw output quotes source. Everything stays on this machine: the dashboard listens on 127.0.0.1 only, raw tool output is never served, and contributor data lives in the git-ignored <C>data/</C> folder. Don’t host this dashboard as is.</>],
];

const TOC: [id: string, label: string][] = [
  ['about-pipeline', 'The pipeline'], ['about-tools', 'Tools'], ['about-grades', 'Grades'], ['about-people', 'Contributors'],
  ['about-releases', 'Releases'], ['about-bugs', 'Likely bugs'], ['about-limits', 'Limits and disclaimers'],
];

/** The first version each tool reports across the latest runs. */
function toolVersions(data: Dataset) {
  const seen: Record<string, string> = {};
  for (const r of data.repos) for (const [k, v] of Object.entries(r.latest.tools || {})) if (v && !seen[k]) seen[k] = String(v);
  return seen;
}

// "PHP_CodeSniffer version 3.13.6 (stable) by …" -> "3.13.6"
const shortVersion = (v: string) => (v.match(/v?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?/) || [v])[0];

function freshness(data: Dataset) {
  const runs = data.repos.map((r) => r.latest.audited_on || r.latest.run?.slice(0, 10)).filter(Boolean).sort();
  if (!runs.length) return '';
  const span = runs[0] === runs[runs.length - 1] ? `on ${runs[0]}` : `between ${runs[0]} and ${runs[runs.length - 1]}`;
  return `The ${num(data.repos.length)} repositories on this dashboard were last audited ${span}.`;
}

/** Scrolls to a section; `anchor` may leave off the "about-" prefix. */
function jumpTo(anchor: string) {
  const el = document.getElementById(anchor) || document.getElementById(`about-${anchor}`);
  el?.scrollIntoView({ block: 'start' });
}

function Flow({ items }: { items: [React.ReactNode, React.ReactNode][] }) {
  return (
    <ol className="mb-1 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
      {items.map(([h, b], i) => (
        <li key={i} className="rounded-lg border px-3 py-2.5 text-[13px] leading-normal">
          <b className="mb-1 block">{h}</b>
          <span className="text-muted-foreground">{b}</span>
        </li>
      ))}
    </ol>
  );
}

const P = ({ children }: { children: React.ReactNode }) => <p className="mb-3 max-w-[78ch] text-sm leading-relaxed">{children}</p>;

function StepsTable({ versions }: { versions: Record<string, string> }) {
  const rows = STEPS.map((s) => {
    const name = s.tool && <>{s.tool}{versions[s.tool] && <span className="text-muted-foreground"> {shortVersion(versions[s.tool])}</span>}</>;
    const extra = s.extra && <>{s.extra}{s.extra === 'phpcs-base' && versions[s.extra] && <span className="text-muted-foreground"> {versions[s.extra]}</span>}</>;
    const tool = name && extra ? <>{name} + {extra}</> : name || extra || <span className="text-muted-foreground">built in</span>;
    return [<span className="font-mono whitespace-nowrap">{s.step}</span>, tool, s.what];
  });
  return <SimpleTable headers={['Step', 'Tool', 'What it measures']} rows={rows} text={[1, 2]} wrap={[1, 2]} className="[&_td:nth-child(3)]:min-w-72" />;
}

function GradesTable() {
  return (
    <div className="rounded-lg border">
      <Table className="text-fine">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {['Category', 'Measure', 'A', 'B', 'C', 'D'].map((h, i) => (
              <TableHead key={h} className={cn('h-8 text-label text-muted-foreground', i < 2 ? 'text-left' : 'text-right')}>{h}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {CATEGORIES.flatMap((c) => c.measures.map((m, i) => {
            const arrow = m.scale.dir === 'low' ? '≤' : '≥';
            const flags = [m.cap && 'caps category', m.capOnly && 'not averaged'].filter(Boolean).join(', ');
            return (
              <TableRow key={`${c.id}-${i}`} className={cn(i === 0 && 'border-t-foreground/15')}>
                {i === 0 && <TableCell rowSpan={c.measures.length} className="py-1.5 align-top font-semibold">{c.label}</TableCell>}
                <TableCell className="min-w-56 py-1.5 whitespace-normal">
                  {m.label}{flags && <span className="text-muted-foreground"> ({flags})</span>}
                </TableCell>
                {m.scale.t.map((x, k) => <TableCell key={k} className="py-1.5 text-right tabular-nums">{arrow} {m.fmt(x)}</TableCell>)}
              </TableRow>
            );
          }))}
        </TableBody>
      </Table>
    </div>
  );
}

export function ReferencePage({ route, data }: { route: ReferenceRoute; data: Dataset }) {
  const versions = toolVersions(data);
  // After the shell has scrolled to the top for the new page.
  useEffect(() => {
    if (!route.anchor) return;
    const id = requestAnimationFrame(() => jumpTo(route.anchor!));
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <>
      <PageHeader title="Reference">
        Where every number on this dashboard comes from, which tools produce it, and what it can’t tell you. {freshness(data)}
      </PageHeader>

      <nav aria-label="On this page" className="-mt-2 mb-5 flex flex-wrap gap-x-3.5 gap-y-1.5 text-[13px]">
        {TOC.map(([id, label]) => (
          <a
            key={id}
            href={format({ view: 'reference', anchor: id })}
            onClick={(e) => { e.preventDefault(); jumpTo(id); replace({ view: 'reference', anchor: id }); }}
            className="text-link underline-offset-4 hover:underline"
          >
            {label}
          </a>
        ))}
      </nav>

      <div className="flex flex-col gap-4 [&>[id]]:scroll-mt-4">
        <Section id="about-pipeline" title="The pipeline">
          <Flow items={[
            ['1. Check out, read-only', <>Each repository’s production ref (usually <C>origin/main</C>) is checked out into a scratch folder through a shared clone. The team’s own working copies and branches are never touched.</>],
            ['2. Measure with pinned tools', <>The same tool versions and the same shared rule set run against every repository, so the numbers compare. A step that can’t run records why (<i>skipped</i> or <i>error</i>) instead of failing the report.</>],
            ['3. Summarise', <>Each run writes <C>reports/&lt;repo&gt;/&lt;date&gt;-&lt;sha&gt;/summary.json</C>. Raw tool output stays beside it and is never committed or served, because it quotes source.</>],
            ['4. Grade and display', 'This dashboard reads every summary on page load and applies the grade thresholds below. Nothing is precomputed: a new audit shows up on refresh.'],
          ]} />
          <Note>Contributor, release and likely-bug figures come from two further pipelines (<C>bin/contributors</C> and <C>bin/bugrisk</C>) that read git history and Jira; see below.</Note>
        </Section>

        <Section id="about-tools" title="Tools and what each step measures">
          <P>Versions shown are those recorded in the latest reports. PHP is checked against one PHPCS and PHPStan base (shown beside phpcs below), plus only each project’s prefixes, text domain, PHP floor and stubs. Vendored and compiled code (licence banners, minified files, bundles, Sass output) is left out automatically, so only the team’s own code is measured.</P>
          <StepsTable versions={versions} />
        </Section>

        <Section id="about-grades" title="How grades are calculated">
          <P>Each measure scores 4 (A) to 0 (F) against the thresholds below; anything worse than D is F. A category is the average of its measures, but a measure marked <i>caps category</i> can pull it down on its own: one leaked secret fails Security however clean the rest is, and a production deploy that doesn’t wait on checks fails Delivery. The overall grade averages the categories that could be graded. Missing data is left out, never counted as a fail. Team &amp; process isn’t graded for repositories with no commits in a year, or when commit history couldn’t be measured. Testing isn’t graded when there is no production code.</P>
          <GradesTable />
          <Note>Thresholds live in <C>CATEGORIES</C> in <C>dashboard/src/lib/grading/model.ts</C>; this table is read from it. Column colour bands on the scorecard use <C>METRICS</C> in the same file. <b>Fix these first</b> ranks items by priority (live security exposure, then likely bugs and unguarded deploys, then code health and design, then basics), using the rules in <C>dashboard/src/lib/grading/fix-first.ts</C>.</Note>
        </Section>

        <Section id="about-mmi" title="Modularity Maturity Index">
          <P>The MMI (Carola Lilienthal) scores how maintainable an architecture is, 0 to 10, from 25 criteria: <b>Modularity</b> (45%: code split into domain modules and technical layers of balanced size, modules reached through their interfaces, few large classes, methods or packages, little high complexity), <b>Hierarchy</b> (30%: references that respect the layering, few classes or packages in cycles, small cycles) and <b>Pattern consistency</b> (25%: code built on named patterns whose dependencies run one way, domain kept apart from technical code). Each criterion's raw value maps to 0–10 through fixed bands; criteria share their subcategory's weight equally.</P>
          <P>It only applies to class-based apps whose intended shape is written down in the <C>mmi</C> section of <C>config/architecture/&lt;target&gt;.json</C>: domain modules, layers (top to bottom), each module's public interface, and patterns. The code map measures the code against that description; lizard gives function sizes and complexity; Claude answers the five questions that need a reviewer against a fixed rubric (no 0, partial 5, yes 10). Missing structure is scored, not skipped: no domain modules means 0 on the criteria that measure them. If a tool fails, the criterion shows <i>not measured</i> and the MMI has no total rather than a reweighted one.</P>
          <Note>Reported, not graded: it doesn't count toward any letter grade. The bands come from the book; the size limits (large class, method, package, high complexity) and the minimum of 50 references a violation share is taken of (so a few stray references don't read as 100%) are this audit's starting values in <C>config/mmi.json</C>, to calibrate. Reviewer verdicts can vary between runs, moving the MMI by about 0.2 per changed verdict.</Note>
        </Section>

        <Section id="about-trends" title="Trends over time">
          <P><C>bin/trend</C> audits each repository as it stood at the end of past quarters: the last commit on its audited branch on or before each quarter’s end, with the same pinned tools and rules as today. Those snapshots, plus every regular audit, are graded with today’s thresholds, so a change in grade means the code changed, not the bar. The trend shows the <b>code grade</b>: the overall grade without Performance and Accessibility, which only today’s audit can measure (the live site has no history). Commit-health windows end at each snapshot’s date.</P>
          <Note>What it can’t tell you: advisory counts use today’s vulnerability databases, so older code can look worse for flaws found since; snapshots use today’s configured paths, so code that lived elsewhere then is missed; the contributor pipeline’s Jira-key share is per year, so quarters in one year share it. The portfolio’s Trend column compares the latest point with the newest one at least a year older (or the oldest), and calls a change under 0.15 steady.</Note>
        </Section>

        <Section id="about-people" title="Contributor metrics">
          <Flow items={[
            ['Extract', <>All <C>origin/*</C> branches of every repository are read with <C>git log</C>; author aliases are merged through <C>config/mailmap</C>. Commits link to Jira by keys in the message or the merged branch name. Jira issues (RFC, DM, BC, TM) are fetched read-only; description text is not stored.</>],
            ['Find production bugs', <>DM Bugs and <C>production-defect</C> issues count, as do Urgent RFCs unless triage says otherwise. Escalations and bug-worded tasks count only once confirmed in Bugs (Jira candidates).</>],
            ['Trace bugs to changes (SZZ)', 'For each counted bug with a linked fix, the lines the fix changed are blamed as they stood before it, skipping formatting, merge and bulk-import commits, tests, and anything newer than the bug report.'],
            ['Measure quality per change', 'For each merged branch in the last 24 months, PHPCS, PHPStan, semgrep, ESLint and lizard run on the touched files before and after, giving findings added and removed per 1,000 lines changed.'],
          ]} />
          <P>A <i>change</i> is a merged feature branch or one day’s direct commits. Commit counts are never reported. Each person is shown against an anonymous team band (the median and middle half of everyone active that quarter), with no band under 3 people and no positions under 5. Report cards say <i>strength</i>, <i>typical</i> or <i>growth area</i>, never a letter. Anyone without a commit in 180 days has no profile and counts toward team figures only. All of this is per-person data, so it is kept in the git-ignored <C>data/</C> folder.</P>
        </Section>

        <Section id="about-releases" title="Releases and delivery (DORA)">
          <P>A release is a day of changes landing on a repository’s production branch. Each commit belongs to the first release that brought it in, so a bug traced to a commit is traced on to the release that shipped it. <b>Change failure rate</b> is the share of releases that shipped a traced bug; <b>lead time</b> is the median days from a release’s commits to the release; <b>time to restore</b> is the median days from a production bug’s report to the first release that shipped its fix. Few bugs link to code, so failure rates are a floor. <b>Rework</b> is the share of someone’s added lines changed again within 21 days. <b>Cleaned up by others</b> is the share someone else rewrote or deleted within 90 days; each profile lists every change of the last 12 months with that cleanup, the commits that did it (fix or later change), its findings delta, reverts and traced bugs.</P>
        </Section>

        <Section id="about-bugs" title="Likely bugs">
          <P>Code that is probably wrong today in each production branch, found four ways: a duplicated block where one copy got a fix and the other didn’t; a pattern a past fix removed that still appears elsewhere; a site breaking a convention the team follows at 80%+ of 5+ places (checking a function’s result, nonce checks, permission callbacks, try/catch around <C>JSON.parse</C>); and PHPStan/ESLint rules that usually mean wrong behaviour. Each lead has its evidence and a confidence. File risk ranks files with a model backtested against what was actually fixed, and reports whether it beats ranking by churn alone. Triage decisions feed back as per-detector precision.</P>
        </Section>

        <section id="about-limits">
          <h2 className="mb-2.5 text-base font-semibold">Limits and disclaimers</h2>
          <div className="mb-2 grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-3">
            {LIMITS.map(([h, b]) => (
              <Card key={h} className="gap-0 px-4 py-3.5 shadow-none">
                <h3 className="mb-1.5 text-sm font-semibold">{h}</h3>
                <p className="text-[13px] leading-relaxed text-muted-foreground">{b}</p>
              </Card>
            ))}
          </div>
          <Note>The full technical detail, including per-target options, is in the project README.</Note>
        </section>
      </div>
    </>
  );
}
