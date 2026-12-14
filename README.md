# codebase-audit

> **Status: not ready for release.** This is a working tool, published early.
> Setup, settings and report formats still change without notice, it has only
> been run on macOS, and there are no releases or support. Use it to read and
> borrow from, or run it knowing it may break.

Report-only code quality, security and architecture measurements across many
repositories, using the same pinned tools for every target so the numbers
compare. It's built around PHP (WordPress and plain PHP apps) and JavaScript or
TypeScript, and works on any set of git repositories you point it at.

- **Never touches a target.** Each run checks the target's ref (default
  `origin/main`) out into `work/` through a shared clone, and reads its history
  with `git log`. A target's working copy, branch and files are left alone.
  (Not `git archive`: it honours `export-ignore`, which drops tests.) A target
  that isn't in git at all is copied as-is, minus `.env*` files, and gets every
  check except commit health.
- **One shared ruleset.** PHP is measured against one PHPCS and PHPStan base
  (`config/php/`, or your organization's own via `php.phpcs_base` and
  `php.phpstan_base` in `targets.json`), plus only what each project has to
  supply: global prefixes, text domain, PHP floor, and PHPStan bootstrap/stub
  files. A project's own extra rules or exclusions are
  deliberately not applied, so every repo is held to the same bar.
- **A step that can't run says why** (`status: skipped|error` with a reason)
  instead of failing the report.

## Setup

Needs PHP 8.3+ and Composer, Python 3, Node 24+, git and Homebrew (for gitleaks).

```sh
bin/setup                                   # composer tools, Python venv (lizard, semgrep), Node tools, gitleaks
cp targets.example.json targets.json        # then list your repositories
```

Your own setup lives in files git ignores, each with an example beside it:

| File | What it holds | Start from |
|---|---|---|
| `targets.json` | The repositories to audit, where they are, and per-repo settings | `targets.example.json` |
| `config/architecture/<target>.json` | A target's shape for the architecture and MMI steps (optional) | `config/architecture/example.json` |
| `config/mailmap` | People who commit under several names or addresses (optional) | `config/mailmap.example` |
| `config/contributors.local.json` | Your Jira projects and client for contributor metrics (optional) | the `jira` notes in `config/contributors.json` |
| `config/gitleaks.local.toml` | Secret-scan false positives checked by hand in your repositories (optional) | `config/gitleaks.toml`'s format |

Reports go to `reports/` and contributor data to `data/`; both stay on your
machine.

## Run

```sh
bin/audit <target>                 # audits targets.json's ref (origin/main)
bin/audit <target> --fetch         # git fetch the target first
bin/audit <target> --ref v2.3.0    # audit a tag, e.g. a year ago, for trend
bin/audit <target> --ref my-branch # audit another branch, local or origin/…
bin/audit <target> --only phpcs,phpstan
```

Every tool that reads one branch of a repository takes `--ref` to read another
for that run, without editing `targets.json`: `bin/audit <target> --ref REF`,
`bin/trend <target> --ref REF`, and `bin/bugrisk --ref <target>=REF`
(repeatable; `--ref REF` alone when `--targets` names one target). A local
branch works, unpushed commits included. `bin/contributors` has no `--ref`: it
reads the history of every origin branch already.

Output: `reports/<target>/<date>-<sha>/summary.md` and `summary.json`. Raw tool
output goes to `raw/` beside them. All of `reports/` is gitignored and stays on
this machine: it quotes source, names contributors and lists security findings.
`--only` re-runs some steps and keeps the rest of that report.

**Live site performance and accessibility** (`web` step). Unlike every other
step, this one measures the site that is live today, not the audited commit. A target with
`"web": {"urls": [...]}` in `targets.json` gets each URL loaded by Lighthouse
(pinned in `tools/lighthouse`, run on the installed Chrome, headless):
performance, accessibility, best-practices and SEO scores, LCP/TBT/CLS, the
failed accessibility checks with an example element, and the biggest
performance opportunities. The performance score varies from run to run, so each page is loaded
`runs` times (default 3) and the median run is kept; `form_factor` is
`mobile` (default) or `desktop`. Targets without URLs skip the step, unless
they have `web.serve` (below).
`bin/audit <target> --only web` refreshes just these numbers. Automated
checks find only part of what a manual accessibility review would.

**Accessibility crawl** (`a11y` step, same `web.urls`). Lighthouse checks only
the page as it first loads. This step uses Playwright with axe-core (pinned in `tools/a11y`,
installed Chrome) and covers more:
- **Pages:** samples pages from the sitemap, two per top-level section and 25 in
  all by default, so each page template is covered. Without a sitemap it uses links
  from the start pages.
- **Two layouts:** runs axe's WCAG 2.2 A/AA rules at desktop width and again at
  phone width.
- **Menus and toggles:** opens up to 4 per layout and checks again. A toggle is
  anything with `aria-expanded`, or a button or in-page link named like a
  menu, nav, search or toggle that reveals content when clicked. One without
  `aria-expanded` is itself an issue.
- **Keyboard:** tabs through 40 stops, noting focus with no visible change,
  focus on invisible elements, keyboard traps and a missing skip link. These
  are heuristics; confirm by hand.

An issue is one element breaking one rule, counted once however many pages repeat it.
The crawler is read-only: it aborts every request that isn't a GET or HEAD,
doesn't click inside forms, and undoes any click that navigates away.
Tune it per target with `"web": {"crawl": {"max_pages": 40, "per_section": 3}}`
(also `toggles`, `keyboard_tabs`, `delay_ms`, `axe_tags`). A site takes about 5–10 minutes.
`bin/audit <target> --only a11y` refreshes it.

**Local build instead of a live site** (`web.serve`). A target with no live
URL can still get both steps: `web.serve` starts the audited commit on this
machine, `web` and `a11y` test it at `http://127.0.0.1:<port>`, and the audit
stops it afterwards. It runs from a copy of the checkout (`work/<target>/serve`),
so nothing it builds reaches the code the other steps measure.

```json
"web": {"serve": {"kind": "wordpress", "dir": ".", "blueprint": "config/serve/my-plugin.blueprint.json"}}
"web": {"serve": {"kind": "php", "dir": "public", "paths": ["/", "/login"]}}
"web": {"serve": {"kind": "command", "setup": "npm ci && npm run build", "run": "npm run preview -- --port {port} --strictPort"}}
```

- `wordpress`: [WordPress Playground](https://wordpress.github.io/wordpress-playground/)
  CLI (pinned in `tools/playground`) auto-mounts the plugin, theme or
  `wp-content` folder at `dir` into a fresh WordPress and activates it: no
  database or Docker. `wp` and `php` pick the versions (default `latest`,
  `8.3`). An empty site only exercises the theme's templates, so give a plugin
  a [blueprint](https://wordpress.github.io/wordpress-playground/blueprints)
  that creates pages using its blocks or shortcodes (`config/serve/` is
  git-ignored except `example.blueprint.json`).
- `php`: PHP's built-in server on the web root at `dir`. For apps that run
  without a database or other services.
- `command`: anything else; `{port}` (and the `PORT` variable) is the port to
  listen on.

Also: `slug` (the folder name WordPress sees when `dir` is `.`; default the
repository's folder name), `paths` (pages to start from, default `/`), `setup` (shell command run
in the copy first; it runs the target's own scripts, so only set it for
repositories you trust), `timeout` (seconds to wait for the first page,
default 300), `port`. Apps that need MySQL, SSO or other services aren't
covered; keep `web.urls` for those. When both are set, `web.urls` wins.

Local scores aren't live-site scores: there's no CDN, caching or real
content. Reports and the dashboard label them **Local build**; accessibility
is graded as usual, since template issues are the same wherever they run, but
performance is shown and not graded. The server's output is in
`raw/serve.log` (and `raw/serve-setup.log`).

**Architecture map** (`architecture` step). Runs
[application-viewer](tools/application-viewer) on the audited commit: a
tree-sitter map of the PHP and JS/TS code that finds circular dependencies
(between modules and between files), breaks of declared layer rules, dead
code, and REST routes with no caller (or calls to no route). The counts go in
`summary.json` and the scorecard; the clickable map is written to
`raw/architecture-map.html` and opened from the repo's dashboard page.
- **Config:** `config/architecture/<target>.json`, in the viewer's own format,
  describes the project's shape: module depth, entry points (`Plugin::uninstall`),
  the composition root, layer rules, containers. Without one, the viewer
  measures `paths` from targets.json with default grouping, so dead code
  overcounts (hooks and entry points it isn't told about). Either way the audit
  sets the thresholds (the same for every repo) and leaves out the same
  directories and third-party files as the other steps.
- **Class coupling:** every pair of classes is scored two ways. *Information
  sharing* is how they're linked in code, loosest to tightest: names the other's
  type, an event one fires and the other hears, calls, calls a REST route the
  other serves, creates, reads or writes the same database table, inherits.
  *Lifecycle* is how often they changed in the same commit over the history
  window (the change-coupling smell's window, sweep and hub-file rules, with
  renames followed). Pairs that changed together 4+ times, in 75%+ of the
  less-changed one's commits, are **hidden** with no link in code (an unwritten
  rule they share: a format, a name, an order) or **linked** with one; a linked
  pair whose classes both changed 4+ times but together under 25% of the time
  is **stable**. Hidden pairs are issues on the map. History only shows which
  files changed, so a file declaring one class is that class, and a file
  declaring none or several is one unit. A REST route links only the code that
  calls it to the class serving it: a script type mirroring the response stays
  hidden from that class, since nothing checks the two agree. Not measured
  without git.
- **Monorepos:** an import of a workspace package by name (`@acme/db`) resolves to
  that package's own source, read from each `package.json` in the repo, so references
  between packages are in the graph like any other. A package whose files the run
  doesn't analyze (built output, an excluded folder) stays an outside dependency.
- **Comparing:** boundary breaks only check the target's own rules, so they
  compare a repo with itself over time, not with other repos. Complexity stays
  lizard's number; the viewer's hotspots are only listed.
- **Setup:** the viewer lives in `tools/application-viewer` (its own README
  covers the config format and output) and `bin/setup` builds it (Node 24+).
  Set `APPLICATION_VIEWER` to use a build somewhere else. The last commit that
  changed it is recorded in each report's tool versions.

`bin/audit <target> --only architecture` refreshes it.

**Modules and encapsulation** (`modules` step). Grades each module 0–10 on the three
rules a module is supposed to follow: it presents a public interface, it keeps its
implementation hidden, and it stays out of other modules. Reported on the repository page,
the scorecard and the trend, never graded. Unlike the MMI this needs nothing written down,
so every target gets it.
- **Where a module comes from:** what the code already declares about itself, never how
  well it clusters. A composer `autoload` prefix, a `package.json` or `composer.json`
  (each one in a monorepo names a package), or a workspace glob is an *anchor*; the
  analysis root anchors whatever they don't cover; and a module is a folder one level
  below an anchor holding at least 3 code units — the depth a PSR-4 prefix names
  (`App\Billing\` under `App\ => src/`). A folder holding nothing but one other folder
  is descended through, and an anchor holding that much code directly is itself a module.
  Smaller folders belong to no module and are counted as unassigned rather than forced
  into one, and so do the files loose at the top of a *package* folder once modules sit
  below it — a package's manifest and its eslint and build configs are nobody's module.
  A source folder is not treated that way: `components/` holding its own components
  beside a `components/ui/` is a module in its own right. A target with an `mmi` section
  is taken at its word: its `domainModules` are the modules.
- **Why not cluster the graph?** Because a boundary drawn to minimise crossings then
  scores well on not crossing, by construction, and the grade would mean nothing.
- **What counts as the public surface:** a declared `interface` glob, a type at the
  module's root, an `interface` anywhere in it, the module's own root barrel, every file a
  package's manifest declares as a way in (its root entry and each `exports` subpath,
  which is a barrel by role whatever it is called), anything a barrel republishes
  (`export * from './x'` included, which publishes `x` whole — an ORM's table definitions
  are `const`s this model holds no element for, so the file stands for them), and the
  public members of all of those, inherited ones included — a call on a published class
  reaches whichever class up the chain declares the method, so counting only its own
  members would read an inherited call as a reference past the boundary. Inside a module every name used across
  files has to be exported, so being exported is not on its own a sign of being public;
  a barrel offering it by name is. Entry points the framework calls in
  (hook callbacks, route handlers, bundler entry files) are on the surface too, since
  outside code reaches them whether the module meant to publish them or not. A module of
  plain script files declares nothing callable, which is itself the finding.
- **The three rules:** *interface* is the share of a module's units on its surface (a
  module where everything is public has no interface; one with no surface at all scores 0).
  A module that declares no implementation — a types package, nothing but interfaces and
  type aliases — is all interface by construction, so that rule is left off it rather than
  scoring it 0 for having nothing to hide. A published type counts towards the rule like
  any other unit, since it is as reachable by name and a consumer binds to the shape it
  declares, but the finding also says how many of the surface's units are types: a wide
  surface made of contracts is narrowed somewhere different from one made of classes.
  *hidden* is the share of references in from outside that reach past the surface.
  *contained* is the share of references out of it that land on another module's internals
  or on a module it sits in a dependency cycle with. Each break is reported with the
  `file:line` that caused it. A composition root's wiring is left out, as elsewhere.
- **Clustering is still run, and only its disagreements reported** — two modules the graph
  treats as one, or one module holding groups with no references between them. These are
  findings about where the boundary was drawn, and they feed no grade. They are what says
  so when the depth rule picked the wrong level. Past four such groups the module is a
  collection of leaves — a route tree, a folder of independent pages — so nothing is
  reported; a pair has to talk to each other more than twice as much as to everything
  else before it reads as one module.
- **Nothing to measure is not a zero.** A module nothing references has no boundary to
  hold, so that rule is left out of its grade rather than scored 0, and the repository's
  figure for a rule is taken over the modules where it could be measured.
- The bands and weights are in `config/modules.json`; how small a folder can be and still
  count as a module is the viewer's own constant.

`bin/audit <target> --only architecture,modules` refreshes it.

**Modularity Maturity Index** (`mmi_review` and `mmi` steps). Carola
Lilienthal's MMI: 0–10 from 25 criteria in three categories, Modularity (45%),
Hierarchy (30%) and Pattern consistency (25%). Reported on the repository page,
the scorecard and the trend, never graded.
- **Which apps:** only class-based apps whose intended shape is written down in
  an `mmi` section of `config/architecture/<target>.json`. Every other target
  skips both steps.
  ```json
  "mmi": {
    "domainModules": [{"name": "Billing", "include": ["src/Billing/**"], "interface": ["src/Billing/Api/**"]}],
    "layers": [{"name": "UI", "include": ["src/Http/**"]}, {"name": "Data", "include": ["src/Db/**"]}],
    "patterns": [{"name": "Repository", "match": {"nameSuffix": ["Repository"]}}],
    "layering": "relaxed"
  }
  ```
  Layers, domain modules and patterns are listed top to bottom: each may depend
  only on those below it (`"strict"`: only the next one down). For domain
  modules that should not depend on each other at all, such as the separate
  tools in an admin app, set `"domainLayering": "peers"`: any reference between
  two of them then breaks the domain layering (2.1.2). A domain module
  without `interface` has none, so every reference into it from outside counts
  as a violation (1.2.1). A layer is checked against its `interface` only when
  it declares one; otherwise only the layer order (2.1.1) applies. Patterns match by class name suffix, parent class (`extends`),
  interface (`implements`) or path (`include`). All three lists are required:
  write `[]` when the app has none.
- **Missing structure scores low.** An empty list is a finding: no domain modules
  means 0 on the criteria that measure them, with the reason on the card.
- **How each criterion is measured:** the code map measures the code against the
  description (share of lines in modules, layers and patterns; module size
  balance; references that bypass an interface or go up the order; files and
  packages in cycles; large classes and packages). lizard supplies function
  sizes and complexity. `mmi_review` asks Claude (read-only, like `narrative`)
  the five reviewer questions against a fixed rubric: no 0, partial 5, yes 10.
  The bands from the book and the weights are in `config/mmi.json`, with this
  audit's size limits (large class over 300 lines, method over 50, package over
  20 classes, complexity over 10) to calibrate. A violation share (1.2.1,
  2.1.1, 2.1.2, 3.2) is taken of at least `min_boundary_references` (50), so
  one stray reference between two small modules reads as 2%, not 100%.
- **Incomplete runs show no total.** A criterion a tool couldn't measure shows
  *not measured*, and the MMI is left blank rather than reweighted.
- **Trend:** history snapshots of MMI apps also run the code map and the
  reviewer, measured against today's description (about $1 per snapshot).
- **Cost:** `mmi_review` is about $1–2 per run. Tune with `"mmi_review":
  {"budget_usd": 2, "timeout_s": 900, "model": null}` in targets.json.

`bin/audit <target> --only architecture,mmi_review,mmi` refreshes it.

**Report card by sub-app** (`subapps` step). For a repository that is several
apps in one (an admin site whose tools each have their own folder, routes and
client bundle), the report card again for each sub-app, on the dashboard's
**Sub-apps** tab.
- **Which sub-apps:** the `mmi.domainModules` of `config/architecture/<target>.json`,
  or its own `subapps` section. Targets with neither skip the step and get no tab.
  ```json
  "subapps": {
    "apps": [{"name": "Billing", "include": ["src/Billing/**"], "tests": ["tests/Billing/**"]}],
    "tests": {"Billing": ["client/e2e/billing/**"]},
    "rest": "Shared platform"
  }
  ```
  `apps` is optional (default: the domain modules); `tests` adds test globs to
  apps taken from the domain modules; code no app claims goes to `rest`. Globs
  are matched in order and the first app to match a file wins.
- **How:** the findings the report card grades (secrets, Semgrep, PHPCS, PHPStan,
  ESLint, tsc, complexity, duplication, test lines) are credited to the sub-app
  whose paths each file is under, as the contributor report card credits them to
  whoever wrote each line, and graded on the same scales with the same minimums
  (500 lines for a rate, 10 functions for complexity). Code smells are found again
  within each sub-app.
- **Not split:** dependency and copied-in library advisories, the maintainability
  index, Delivery, Team, Performance and Accessibility belong to the whole repository.

`bin/audit <target> --only subapps` refreshes it from that report's tool output.

**Plain-language review** (`narrative` step, runs last). The other steps count
problems; this one explains them, at the top of `summary.md`: a short overview,
what the code does well, and up to 12 findings grouped as *Fix soon*, *Worth
improving* and *Minor*, each with a file:line, the problem, why it matters and
a fix.
- **What it reviews:** the production files the other steps flagged most.
  Each file is scored on complexity (functions over CCN 10 or 50 lines), churn
  hotspots, PHPStan errors, Semgrep findings (weighted ×1.5) and duplication
  (×0.5: mostly boilerplate), each scaled to its own maximum. The top 10 are
  sent, up to 6,000 lines in all; files under 40 lines or over 2,500 are left out.
- **How:** `claude -p` (Claude Code, your own login) in the exported tree with
  the Lattice plugin's `review` skill, which always
  applies `clean-code` and adds security, test and architecture checks when the
  files call for them. Read-only tools only (Read, Grep, Glob, Skill). The tool
  numbers for each file go in the prompt (`raw/narrative-prompt.md`).
- **What leaves the machine:** the reviewed files' source goes to Anthropic, as
  in any Claude Code session. Nothing else does.
- **What is committed:** prose and file:line references only. The prompt tells
  Claude never to quote code, and code blocks or long inline code are stripped
  from every field anyway; Claude's full reply stays in `raw/narrative.jsonl`.
  Findings that don't point to real lines in a reviewed file are dropped (and
  listed in `findings_dropped`).
- **Cost and grading:** about 2 minutes and $1 per target ($0.83–1.17 in testing) (the cost is
  in `summary.json`), capped at $3 with `--max-budget-usd`. It is advice, varies
  from run to run, and is not graded. History snapshots skip it.
- **Needs:** the `claude` CLI with the Lattice plugin installed; without
  either, the step is skipped. Tune per target with `"narrative": {"max_files":
  10, "max_lines": 6000, "max_file_lines": 2500, "budget_usd": 3, "timeout_s":
  1200, "model": null}`, or `"enabled": false` to turn it off. Targets with
  their own `steps` list run it only if they name it.

`bin/audit <target> --only narrative` refreshes it.

**Architecture review** (`architecture_review` step, runs after `subapps`). The
architecture, design and modules steps count structural problems; this one
says what the architecture is and where it should go, on the repository page
and in `summary.md`: an overview; whether the code has *drifted* from a sound
design (restore it) or uses the *wrong pattern* for what it does (replace it);
its parts and what each owns; the problems, each naming the audit finding it
explains; what to leave alone; a recommended direction (layers, dependency
rules, folders); and up to three first moves, each with why it comes first,
how you know it's done and which Lattice skill to use next.
- **What it reviews:** each sub-app from `config/architecture/<target>.json`
  (`subapps`, or `mmi.domainModules`), then the shared platform (code no app
  claims), up to `max_apps`; a repository without sub-apps is reviewed whole.
  A part with no production code in it isn't reviewed and doesn't count toward
  the cap; both it and apps past the cap are named in the result.
- **How:** `claude -p` in the exported tree with the Lattice plugin's
  `architecture-compass` skill, unattended: no interview, no files written.
  Read-only tools only (Read, Grep, Glob, Skill). The prompt carries the code
  map's findings inside the scope (cycles, boundary violations, hidden
  coupling, dead code, unmatched endpoints, complexity hotspots), the design and
  modules findings there, the folder tree and the app's written description as
  the team's intent; without one, the review says the intent was inferred.
  Each scope's prompt is kept as `raw/architecture-review-<scope>-prompt.md`.
- **What leaves the machine and what is committed:** as for the plain-language
  review. Every claim must point at real lines, at least one inside the scope
  it is about (references across the boundary are kept beside it); claims that
  don't are dropped and counted. Claude's full reply stays in
  `raw/architecture-review-<scope>.jsonl`.
- **Cost and grading:** each scope is capped at `budget_usd` and `timeout_s`,
  so a target costs at most `max_apps × budget_usd`. One app's failure doesn't
  stop the others. It is advice, varies from run to run, and is not graded.
  History snapshots skip it.
- **Needs:** the `claude` CLI with a Lattice plugin that has
  `architecture-compass`, and the code map (`architecture` step); without
  them, the step is skipped. Tune per target with `"architecture_review":
  {"max_apps": 4, "budget_usd": 2, "timeout_s": 900, "model": null}`, or
  `"enabled": false` to turn it off.

`bin/audit <target> --only architecture_review` refreshes it.

```sh
bin/scorecard                      # reports/SCORECARD.md: latest run of every target, one row each
```

## Trends over time

```sh
bin/trend example-app              # end of each of the last 8 quarters
bin/trend --all                    # every target except archived ones
bin/trend example-site --back 36 --every 6
bin/trend example-app --dry-run
bin/trend example-app --ref my-branch   # snapshots along another branch
```

Audits each target as it stood in the past, so the dashboard can show
whether it is getting better or worse. For each period end (calendar
months divisible by `--every`: Mar, Jun, Sep and Dec by default, going back
`--back` months, 24 by default) the snapshot is the last commit on the
target's audited ref on or before that day, following first parents. A
quarter with no new commit reuses the one before, so it is audited once.
Each is `bin/audit <target> --ref <sha> --history`, written to
`reports/<target>/history/<commit date>-<sha>/`, where the scorecard and
the other pipelines don't look. Snapshots already there are skipped
(`--force` redoes them), so a later run only adds the new quarter. About a
minute per snapshot for a mid-sized repository.

A history snapshot differs from a regular run in three ways:
- The live-site steps (`web`, `a11y`, including `web.serve` builds) and the architecture map are left out.
- Commit-health windows (the last 365 days) end at the commit's date.
  Development-branch lag isn't measured.
- gitleaks reads only the history up to that commit.

The dashboard grades every snapshot and every regular audit of the current
ref with today's `CATEGORIES`, so a grade changes only when the code does.
It plots the *code grade*: the overall grade without Performance and
Accessibility, which have no history.
- **Overview:** a Trend column with a sparkline and the change since about a
  year ago.
- **Repository page:** a Trend card with the code grade over time, each
  category's grade per snapshot, and each measure's value under "Measures
  over time".

Limits: advisory counts use today's vulnerability databases, so older code
can look worse for flaws found since. Snapshots use today's configured
`paths`, so code that lived elsewhere back then is missed.

## Code smells

The `smells` step looks for the design weaknesses Fowler and Beck catalogue
in *Refactoring*: code that works but is hard to change. It uses lizard's
per-function output (name, signature, length) and the git history.

| Smell | Counted when |
|---|---|
| Long function | over 50 lines of code |
| Large class | over 300 lines or over 20 methods |
| Long parameter list | 5+ parameters; constructors are left out (injected dependencies show up as a large class), and so is a JS function taking one destructured object (React props) |
| Data clump | the same 3+ parameter names in 3+ functions: a value object waiting to be named |
| Mysterious name | a placeholder name (`tmp`, `foo`, `obj`, `data2` …), or a one-letter name other than the idiomatic ones (`i`, `j`, `k`, `x`, `y`, `e`, `a`, `b` …) in a function over 10 lines |
| Change coupling | two files in different folders changed together 4+ times, in 75%+ of the commits that touch the less-changed one (shotgun surgery) |

- **Parameter counts come from the signature.** Lizard's own count is
  unreliable for PHP: it reports 1 for some constructors with 6
  parameters, which is why the complexity step's "over 5 params" undercounts.
- **Framework signatures are ignored in data clumps.** WordPress hooks and
  walkers, and Slim and Express handlers, have argument lists the code can't
  change. They are listed in `config/smells.json`; add one there if a
  framework clump shows up. A function the code registers as a hook
  callback (`add_action`, `add_filter`, `addAction`, `addFilter`) is left
  out too, since whoever fires the hook sets its parameters. A clump whose
  functions include a constructor taking all its names isn't reported: that
  class is the value object already.
- **A repo can accept a data clump.** When a review decides a clump stays
  (a project rule requires the signature, or the values are already a
  typed shape), add it under `accepted_data_clumps.<target>` in
  `config/smells.json` with the reason. It is listed apart, with the
  reason, and not counted.
- **Hub files are left out of change coupling.** A file in over a quarter
  of the window's commits (a plugin's main file carrying the version
  number) would pair with everything. Hubs are listed on the card instead.
- **Shown but not counted:** lazy classes (one method of 5 lines or fewer)
  and duplicated code, which is graded under Duplication.
- **Not measured:** primitive obsession, which needs type information.

Maintainability is graded on smells per 1,000 lines of PHP/JS: A up to
0.75, B 1.25, C 2, D 3. The repo page has a Code smells card listing the
worst cases of each smell. These are heuristics: a smell is a prompt to
look, and some will be deliberate.

`bin/audit <target> --only smells` refreshes it; add `--ref <sha> --history`
to add it to a trend snapshot.

## Comments

The `comments` step (`lib/comments.py`) looks at what a repo's PHP and JS/TS
comments say about its upkeep. It is shown for context and **not graded**.

| Finding | Counted when |
|---|---|
| Commented-out code | a comment line reads as a statement: ends in `;` or `{` with code in it, assigns a variable, calls a method, opens an `if`/`foreach` … Only comments on their own line count; doc comments (whose examples are meant to be code) and lines starting "e.g.", "Example:" or "Usage:" are left out. Counted in lines, per 1,000 lines of PHP/JS |
| TODO / FIXME / HACK | the marker in capitals, or PHPDoc's `@todo`. Each is dated with `git blame` as of the audited commit, and its age measured from that commit's date, so a trend snapshot shows how old markers were then |
| Mismatched doc comment | a doc comment with at least one `@param` whose names don't match the function below it: a documented parameter the function doesn't have, a parameter left out, or a different name in the same position. A doc comment with no `@param` is a missing doc (PHPCS's docs sniffs cover that) and is ignored. A destructured JS parameter matches any name, so props documented one by one aren't flagged |

- **Not measured:** comment density (more comments isn't better), and
  whether a comment explains *why* rather than *what*, which needs a reader.
- **The comments' wording isn't stored in the report.** Commented-out code
  and the markers' notes stay in the gitignored `raw/comments.json`;
  `summary.json` holds counts and file:line references only.
- **Marker ages need git.** For a working-tree target the markers are counted
  and their ages reported as not measured.

The repo page has a Comments card under Maintainability with the largest
commented-out blocks, the oldest markers and the mismatched doc comments.
These are heuristics: check a finding before acting on it.

`bin/audit <target> --only comments` refreshes it; add `--ref <sha> --history`
to add it to a trend snapshot.

## Contributor metrics

```sh
bin/contributors run               # extract, then analyze
bin/contributors extract           # git history of every target + Jira issues updated since last run
bin/contributors extract --targets example-app --skip-jira
bin/contributors extract --full-jira
bin/contributors analyze           # classify production bugs, run SZZ, blame authorship and findings, write data/contributors.json
bin/contributors quality           # findings delta per change (slow the first time, then cached), then analyze
```

Implements the first part of the Engineering Contribution Metrics spec. Output
is per-person data, so everything goes to `data/`, which is gitignored:
`contributors.db` (SQLite) and `contributors.json` (the metrics).

- **Extract.** Every target's history across all `origin/*` branches, read-only,
  with authors normalized through `config/mailmap`. Commits link to Jira by keys
  in their message and in the feature branch that merged them (Bitbucket
  `Merged in ABC-123-x (pull request #45)` and `Merge branch 'ABC-123-x'`).
  Jira issues from the projects in `config/contributors.local.json` come
  through the Jira client it names (GET only); without it Jira is skipped.
  Description text is not stored, only its word count and whether it has
  acceptance criteria.
- **Production bugs.** The spec's rules, in `config/contributors.json`:
  Bugs in the bug projects and `production-defect` issues count; change
  requests of an urgent type count unless triage says otherwise; issues with a
  candidate label, bug-worded tasks and hotfix-branch issues are candidates that
  count only once confirmed. Triage decisions go in `data/triage.json`:
  `{"ABC-123": "confirmed", "CHG-456": "not_a_bug"}`.
- **SZZ.** For each counted bug with a linked fix, `git blame -w -C -C` on the
  lines the fix changed, as of the fix's parent, skipping root, bulk-import
  (over 50 files or 5,000 lines), merge and formatting commits and test files,
  and keeping only commits older than the bug report. Bugs with no linked fix get
  suggested fix commits for triage.
- **Metrics.** Per person: changes (the denominator: a merged feature branch, or a
  day's direct commits), production defects attributed and their rate per 100
  changes, severity-weighted issues resolved, production bugs fixed (and how
  many in other people's code), knowledge areas, all by quarter. Team: bugs by
  class, defects and changes by quarter, tracked-work rate per repository, and
  areas only one person knows. Each profile draws the person's issues resolved
  and rolling four-quarter defect rate against an anonymous team band (median
  and middle half of everyone active that quarter; no band below 3 people).
  Profiles also list the completed Jira work linked to the person's commits,
  grouped by epic, and each production defect traced to them with its summary,
  fix commits and the commits it was traced to, so it can be checked or disputed.
- **Code contribution.** Side by side, by request. *In production
  today*: non-blank lines of code files at each repository's production ref,
  credited by `git blame -w -C -C -M` to the last substantive change, skipping
  whitespace-only, formatting, merge and bulk-import commits; lines blame can't
  get past (first commits, vendor drops) are counted as imported and credited to
  no one. *Lines added*: added lines in every other commit, outside vendor and
  build paths. Former team members are one combined row. Blame takes about 12
  minutes the first time and is skipped for any repository whose production ref
  hasn't moved. Commit counts are never reported.
- **Ownership map.** On each repository page, the same blame drawn as a
  treemap of the production code tree: box size is non-blank lines, colour is
  the share the main owner wrote (or, switched, the share former team members
  wrote). Click a folder to open it, a file for who wrote it; names show only
  on hover and in that detail. It shows who knows the code today, not who did
  the most work.
- **Report card by contributor.** The repository's report card split by who
  wrote the code (`analyze`, `lib/contrib/grades.py`). The tool output the
  report card grades (gitleaks, semgrep, PHPCS, PHPStan, ESLint, lizard
  complexity and duplication) is credited line by line with `git blame -w -C -C -M`
  at the audited commit, and so are the PHP and JS/TS lines of the files the audit
  measured. Each person's rates are then graded on the report card's own scales:
  PHPStan errors per 1,000 of their PHP lines, the share of their functions over
  complexity 10, their test lines per production line, and so on. A rate needs
  500 lines of the code it covers (10 functions for complexity; `grades` in
  `config/contributors.json`); a secret counts however little code someone owns.
  The repository page shows a row per person (former team members combined,
  imported code as its own row) beside the whole repository; each profile shows
  their grades in every repository and a line-weighted grade across all of them.
  Dependency and library advisories, class maintainability, smells and Delivery
  belong to the repository and aren't split.
- **Code quality.** The rule set and weights are in `config/contributors.json`
  (`quality`): correctness and security 3 (PHPStan level 6, semgrep, PHPCS
  security and PHP-compatibility sniffs, ESLint "problem" rules), maintainability
  2 (functions over complexity 15 or 80 lines, duplicated blocks of 10+ lines,
  unused variables), conventions 1 (other PHPCS sniffs, ESLint suggestions);
  formatting and doc-comment sniffs 0. Two measures, each drawn on the profile
  against an anonymous team band:
  - *Current findings by author* (`analyze`): every finding in each target's
    latest audit is credited, by `git blame -w -C -C -M` at the audited commit,
    to whoever wrote the lines it covers. Per 1,000 lines of PHP/JS they have in
    production. A snapshot: whoever last touched a line owns its findings.
  - *Findings delta per change* (`bin/contributors quality`): for each merged
    branch or direct commit in the last 24 months, PHPCS, PHPStan, semgrep,
    ESLint and lizard run on the files it touched, before and after; what it
    added and removed per 1,000 lines changed. A deleted file's findings are
    reported apart, as *retired* (deleting a retired feature isn't fixing code
    that stays), and a renamed file is compared with its old path. A rule's
    findings leaving one file and arriving in another within one change are
    moved code and count on neither side. A removed finding its own author
    added in an earlier change is *fixed their own*: it cancels that addition
    in the net but isn't counted as removed, which is cleanup of others' or
    older code (who added a finding is followed per file and rule). The same
    work landing twice (rebased or cherry-picked onto another branch, matched
    by `git patch-id`) is measured once, as its earliest copy. Changes touching
    more than 40 code files are skipped as sweeps. PHPStan's "not found" errors are left
    out here (the run sees only the changed files, not the rest of the
    codebase). Neither are PHPStan errors that disappear from a file the same
    change made unreachable (say, a redirect and `die()` at the top of a
    retired page): PHPStan stops checking that code, so they're hidden, not
    fixed. Line-length and doc-comment sniffs count in neither measure.
    Results are cached per change and rule-set version; the first run took
    about 45 minutes for 1,066 changes. `phpstan_delta_ignore_identifiers` and
    `phpcs_excluded_sniffs` apply when figures are calculated, so changing them
    doesn't force a re-run.
- **People.** Anyone with no commit in 180 days gets no profile and counts
  toward team figures only. Override in `data/people.json`:
  `{"Name": "current" | "former" | "contractor" | "bot" | "excluded"}`.
  `bot` and `excluded` (people who aren't developers, such as product
  managers) are left out of every figure, team totals included.

- **Releases** (Team → Delivery). A release is a day of changes landing on a
  repository's production branch: `production_ref` in `targets.json`, else the
  audited ref when it is a remote branch, else `origin/main` or
  `origin/master`. Each commit belongs to the first release that brought it in,
  so a bug SZZ traces to a commit is traced on to the release that shipped it,
  with the days until it was reported. Change failure rate = releases that
  shipped a traced bug; lead time = median days from a release's commits to the
  release. Few bugs link to code, so failure rates are a floor.
- **Rework.** For each commit in the last 12 months, the lines it changed or
  deleted are blamed as they stood before it; lines written less than 21 days
  earlier are rework of that author's code. Rate = reworked lines / code lines
  they added. Cached per commit. Hits up to `cleanup_days` (90) old are kept
  for the contribution reviews; changing either window re-blames once.
- **Contribution reviews** (each profile). Every change in the last 12 months
  (a merged branch, or a day's direct commits) with: weighted findings it
  added and removed; *cleanup by others*, its code lines someone else
  rewrote or deleted within 90 days (commits inside the same change don't
  count), with each follow-up commit and whether it was a fix (a fix word, or
  linked to a production bug) or a later change; reverts (`Revert "..."` of
  one of its commits); its own 21-day rework; production bugs traced to it;
  tests and Jira key. Flags mark what is worth a look, no grades. Changes
  under 90 days old are still open and stay out of the rate. The profile also
  shows the reverse: lines of others' recent changes this person cleaned up.
  Code in `lib/contrib/contributions.py`.
- **Report card** (each profile). Nine measures: findings in their code,
  findings added and removed per change, defects and fixes in others' code per
  100 changes, rework, cleanup by others, share of changes touching tests, and share of
  feature-sized changes with a Jira key. Each is placed against the anonymous
  middle half of everyone with enough data (strength, typical, growth area),
  only when 5 or more people can be compared. No letter grades for people.
- **Compare contributors** (`#/team/compare`, a tab of Team;
  `dashboard/src/views/team/compare-tab.tsx`). By request, every current contributor named side by
  side on each measure. The nine report-card measures are drawn as one row per
  person over the team's middle half and median, grouped by area, saying whether
  lower or higher is better. Hovering a value shows its position and what it
  was measured from (lines, changes or feature-sized changes: `basis` on each
  report-card measure), and missing data reads "not enough data", not zero.
  Volume (lines in production, lines added, issues resolved, production bugs
  fixed in others' code) is drawn as a share of the team total
  (`team.volume_totals` for the last two), with former colleagues and anyone
  without a profile combined. Changes, issues resolved and the rolling defect
  rate per quarter are drawn as one line per person over the last 12 quarters,
  against the team band where one exists. Every chart has a table view.
  These numbers start a conversation and are not a verdict. There's no combined
  score or ranking.
- **Per repository** (repo page, "Contributors and releases"): contributors in
  the last 12 months with their share of changes and of lines in production
  (former members combined), knowledge owners per folder, production bugs
  traced there with the release that shipped them (no names), the repo's
  change quality and its releases.
- **Contributor report card per repository** (repo page). The same measures
  scoped to one repository (bugs fixed in others' code left out), one row per
  current contributor with enough work there. Each value is placed against the
  middle half of every person-repository pair with enough data, former
  colleagues included but not shown. Positions, not grades.

Not built yet: Bitbucket PR reviews (needs a Bitbucket API token with read
scopes; SSH gives git access only) and the Jira quality checks.

## Likely bugs in production

```sh
bin/bugrisk                        # every detector, every target (needs bin/contributors run first)
bin/bugrisk --targets example-app --only clones,conventions
bin/bugrisk --ref example-app=my-branch  # that target on a branch, the rest on production
```

Finds code that is probably wrong *today*, in what each repository's
production branch holds (`production_ref`, else the audited `origin/` ref,
else `origin/main`/`master`), or the branch `--ref` names for one run; then
`bugrisk.md` says which targets aren't at production. Output quotes source, so it goes to `data/`
(gitignored): `bugrisk.md` to read, `bugrisk.json` for the dashboard's
**Bugs** view (`#/bugs`). Results are cached per production
commit in `data/bugrisk-cache/`; a repeat run with nothing new takes seconds.
Settings are in `config/bugrisk.json`.

Every lead is a *likely* bug with its evidence and a confidence (high,
medium, low). Check it, then record what you found in
`data/bugrisk-triage.json` as `{"<id>": "bug" | "not_a_bug" | "fixed"}`; the
report then shows each detector's precision, so the noisy ones can be tuned
or dropped. Ids hash what a lead is about, not its line number, so a
decision survives unrelated edits.

A *fix commit* is one linked to a counted production bug (from the
contributor pipeline's classification and SZZ), or one with a fix word in
its subject. A squash-merged PR linked to a bug counts, but as weaker evidence:
it holds the whole PR, not just the fix.

- **A copy missed a fix** (`clone-divergence`). Lizard finds duplicated blocks
  at the production commit; each copy is blamed. When a fix commit wrote
  lines in or just beside one copy (within `margin` lines: a fix that adds a
  check usually lands next to the matched tokens) and the other copy has
  neither that commit nor those lines, the other copy probably still has the
  bug. When the copy has the same lines with different names, it's probably
  only a rename and the lead is low confidence.
- **Fixed code still elsewhere** (`fix-propagation`). Each line a fix in the
  last 24 months removed or rewrote is the buggy pattern; distinctive ones
  (25+ characters, 3+ names, a call or variable) are searched for in
  production code. A pattern found in more than 4 places is boilerplate and
  dropped. Two or more of one fix's lines together, or a fix linked to a
  production bug, raise the confidence.
- **Breaks a convention** (`convention:*`, rules in `config/bugrisk-rules/`).
  Rules come in pairs: every instance of something, and the instances that
  follow the convention. A site that breaks a convention kept at 80%+ of 5+
  sites (pooled across all repositories) is a lead; something nobody does
  is no convention and gives none. Shipped: a PHP function's or method's
  result is checked before use (grouped by function), REST routes that
  change data have a real `permission_callback`, `wp_ajax_` handlers verify
  a nonce, `JSON.parse` sits in try/catch, `fetch` responses' status is
  checked, promise chains handle rejection. Add a pair to the YAML to add a
  convention.
- **Static analysis** (`analysis:*`). Only PHPStan identifiers and ESLint
  rules that usually mean wrong behaviour: wrong argument counts, undefined
  variables, conditions that are always true or false, unreachable code,
  calls on what may be null, duplicate keys. Everything else stays in the
  audit's own report. The latest audit's output is reused when it audited
  the production commit; otherwise the audit's PHPStan and ESLint steps run
  on an export of it. Repeats of one message in one file are one lead.
- **File risk** (`hotspots`). For each production file: churn and authors in
  the last 12 months, fixes in the last 24, production-bug fixes ever,
  size, complexity and age. Production is snapshotted every 6 months for 3
  years; a logistic model of "a fix will touch this file in the next 6
  months" is fitted on the older snapshots and tested on the two most
  recent, against what was actually fixed. The report gives its AUC and how
  many later-fixed files its top 10% and 20% held, beside ranking by churn,
  past fixes or size alone, and says in plain words whether the model beats
  them. On the first run it didn't beat churn alone (AUC 0.876 both, only 18
  fixed files to test against). A model fitted on every snapshot then scores
  today's files. Pooled across repositories. Fix-worded commits are a noisy
  outcome, which is why the backtest matters more than the score.

The confidence rules were tuned on a first triage of 32 leads (4 real):
"undefined" variables set by reference or `extract()`, extra arguments,
dynamic-property writes and React missing-key warnings are low; clone and
propagation leads need a fix linked to a production bug to be medium or
high; "checked" means an actual check of the result, and functions that
can't fail (`phpcall_ignore`) never form a convention. Measure precision on
a fresh sample, not that one.

Production error logs are not used yet.

## Delivery and practices

The audit's `practices` step reads the audited ref's CI configuration,
manifests and dotfiles. It runs nothing in the target.

- **CI.** `bitbucket-pipelines.yml`, `.github/workflows/` and `netlify.toml`
  are parsed, with YAML anchors resolved. Other CI files are noted but not
  parsed. Each step is classified by what its commands run, never by its name:
  a step called "Build and Test" that only runs `npm run build` tests nothing.
  `npm run x`, `composer x` and `make x` are followed into the `package.json`,
  `composer.json` or Makefile beside them, tracking `cd` and ignoring wrapper
  prefixes like `$(RUN)`. A target that can't be followed (a Makefile
  `include` from `vendor/`) is judged by its name, and the evidence says so.
  A deploy (a WP Engine, rsync, sftp or similar pipe, `rsync`/`scp`/`git push`,
  or a `deployment:` key) counts as *gated* when lint, static analysis or tests
  ran in an earlier stage of the same pipeline. A production branch that
  deploys without checks while pull requests run them also passes, with a
  note: only Bitbucket's merge checks, which this audit can't see, make that a
  real gate. The production branch is `production_ref`, else `ref`.
- **Checklist.** Delivery: CI present, lint, static analysis, tests, checks on
  every push or pull request, production deploy gated. Reproducibility: every
  `composer.json`/`package.json` in the team's code has a lockfile, PHP and
  Node versions declared, no committed `vendor/` or `node_modules/`.
  Security: `.env` ignored and none committed, for projects that use `.env`
  files. Documentation: README with setup steps. Developer experience:
  coding-standard config, a scripted local environment, pre-commit hooks,
  `.editorconfig`. Security also grades PHP errors kept off the page: no
  committed `wp-config*.php`, `.htaccess`, `.user.ini` or `php.ini` turns on
  `display_errors`, `WP_DEBUG_DISPLAY` or a bare `WP_DEBUG` (local/dev/sample
  copies are skipped), and no code does (the `logging` step). CI
  secret/dependency scanning, an automated production deploy and two
  Monitoring checks are shown but not graded: an error-tracking service (Sentry, Bugsnag, Rollbar,
  New Relic … as a dependency, plugin or SDK call; a host-level agent isn't
  visible from the repo) and logging through a logger with levels (Monolog,
  PSR-3, WooCommerce) rather than only bare `error_log`.

Required builds, branch permissions and pipeline run history (pass rate,
duration) need the Bitbucket API and aren't checked yet.

## AI steering and docs

The `guidance` step (`lib/guidance/`) reads how a repository steers AI coding
assistants and how complete its own docs are. It reads files only, and it isn't
part of the report card: the repository page shows it under Delivery, and the
portfolio's raw-numbers table has an **AI steering** and a **Docs** column.
`bin/audit <target> --only guidance` refreshes it.

- **Inventory.** Every piece of AI guidance, with where it applies:
  `CLAUDE.md`, `AGENTS.md` and `CLAUDE.local.md` at any depth (nested ones
  govern their folder); Cursor, Copilot, Windsurf and Cline rule files;
  `.claude/` skills, slash commands and subagents with their descriptions;
  permission rules and hooks in committed `.claude/settings*.json`; MCP servers
  in `.mcp.json`, `.cursor/mcp.json` and `.vscode/mcp.json`; and `.lattice/`
  standards.
- **AI steering checks** (`ai_pct`). Instructions at the root; they say how
  to install, build and run, and how to test; they cover conventions or
  architecture; every repository path they name in inline code or a link
  exists (gitignored paths and package names are skipped); every
  `npm run`, `composer` or `make` command they name is defined; and together
  they hold at least 150 words in two sections, not an `/init` stub. A
  `CLAUDE.md`'s `@path` imports are read too. Shared skills, commands, agents
  or MCP servers, and shared permission rules or hooks, are shown but not
  counted. These are heuristics: a pass means the topic is there and its
  references resolve, not that the advice is right.
- **Docs checks** (`docs_pct`). The README says what the project is, how to
  run it and how to test it; CONTRIBUTING, CODEOWNERS (root, `docs/`,
  `.github/`, `.bitbucket/`) and a pull request template. LICENSE and SECURITY
  count only for a target marked `"public": true` in `targets.json`, and a
  CHANGELOG only for code released as versions (git tags, a `composer.json` or
  non-private `package.json` version, a WordPress.org `Stable tag`). Issue
  templates are shown, never counted.

A target that isn't in git is copied without dotfiles, so checks that need
`.claude/`, `.github/` or `.bitbucket/` read n/a rather than missing.

## Code organisation (design step)

The `design` step (`lib/design.py`) checks where things live in the PHP code,
which the code map and phpmetrics miss in theme and procedural plugin code
that has few classes. It scans production PHP with regular expressions,
comments stripped, and records files and counts, never source text (except
the reason a comment gives for switching a check off).

- Database queries (`$wpdb->…`, mysqli, PDO), raw request input (`$_GET`,
  `$_POST`, `$_REQUEST`, `$_COOKIE`) and HTTP calls: how many files hold each,
  and which hold the most.
- Queries beside request handling: files that both query the database and
  read raw input, register a REST route, take a `WP_REST_Request` or are a
  template. Queries kept in data-side files are not a spread problem; these
  are. The action item on scattered data counts these files, not
  every query file.
- Every `phpcs:ignore`, `phpcs:disable` and `nosemgrep` in PHP, with the
  checks it names and the reason the code gives (after `--`, or the comment
  beside or just above), as `exceptions`. Action items show the ones that
  bear on them for a reader to challenge, and never count them as violations.
  When PHPCS and Semgrep report no unprepared SQL, the scattered-data item
  makes no SQL-injection claim.
- The project's own structure rules: architecture tests (`tests/**/Architecture/`,
  `*LayeringTest.php`, `*PlacementTest.php` …) and deptrac, PHPArkitect or
  dependency-cruiser configs, plus written guidance (`CONTRIBUTING.md`,
  `ARCHITECTURE.md`, `docs/` pages on architecture, conventions or decisions),
  named but not read.
- Facts the action items check their claims against: whether each template
  with queries caches what it fetches, how many `require`s a bootstrap file
  has, and which files write each custom global as opposed to only reading it.
- **WordPress only** (a repository using hooks or templates): template files
  (the template hierarchy, `template-parts/`, `views/`, `Template Name:`
  headers) that run queries, HTTP calls or define functions, and a
  `functions.php` or plugin main file over 500 lines or 20 functions.
  In a non-WordPress app an `index.php` is a front controller, so these are
  skipped.
- Files over 1,000 lines, leaving out downloaded installers and test data.
- Classes whose constructor calls `add_action`/`add_filter`.
- `global` variables other than WordPress's own (`$wpdb`, `$post`,
  `$wp_query` …).

It's ungraded. Its findings feed the summary's action items.

## Dashboard

```sh
bin/dashboard                      # http://127.0.0.1:8765, opens your browser
bin/dashboard --port 9000 --no-open
```

The dashboard is a React app (TypeScript, Tailwind and
[shadcn/ui](https://ui.shadcn.com) components) built with Vite into
`dashboard/dist/`, which is what `bin/dashboard` serves. `bin/setup` builds it,
and `bin/dashboard` rebuilds it first whenever the source is newer than the
last build. To work on it with hot reload, keep `bin/dashboard` running and,
in `dashboard/`, run `npm run dev` (it serves on http://127.0.0.1:5173 and
sends `/api` and `/map` requests to port 8765, or `DASHBOARD_PORT`).

A local web app over every `reports/<target>/<run>/summary.json`, the
contributor data and the likely-bug data. A sidebar holds four places and a
repository search (press `/`):

- **Portfolio** (`#/`): what needs attention across the repositories in use
  (security exposures, failing grades, likely bugs, falling grades), what got
  better or worse over about a year, and every repository as a grade heatmap
  (repository × category, grouped by tier). Each grade cell opens the measures
  behind it; **Raw numbers** switches to the sortable metric table.
- **Repository** (`#/repo/<name>`), in tabs: **Summary** (overall grade and
  the weakest measure in each category, the action items, the plain-language
  review), **Code** (every step's detail grouped by category, with an
  on-this-page index), **Live site** (Lighthouse and the accessibility crawl),
  **People & releases**, and **History** (the trend and audit runs).
- **Bugs** (`#/bugs`): one queue for likely bugs and Jira bug candidates, with
  filters by source, confidence, status, repository and text; detector hit
  rates and the file-risk model fold away under "How reliable are these leads?".
- **Team** (`#/team`), in tabs: **Delivery** (DORA and the release log),
  **Contributors**, **Compare** and **Knowledge risk** (repositories one person
  carries, areas only one person knows).
- **Reference** (`#/reference`): how every number is measured.

Filters and tabs are in the URL, so a filtered view can be shared as a link.
Links from before the redesign (`#/contributors`, `#/triage`, `#/about`,
`bugrisk.html`, ...) land on their new place. Every grade and most numbers have
a **?** that explains what it means, its target and how it's measured.

Each repository is graded A–F in up to nine categories, with an overall grade.

| Category | Graded on |
|---|---|
| Security | secrets in current code, copied-in libraries with advisories, npm and Composer critical/high in production dependencies (these four also cap the grade), semgrep findings per 1,000 PHP/JS lines, ESLint security-rule findings per 1,000 JS/TS lines and PHPCS security findings per 1,000 PHP lines |
| Correctness | PHPStan level 6 errors, ESLint findings (security rules left out) and TypeScript type errors (tsc), each per kloc; weighted by the lines each covers (PHPStan the PHP, ESLint the JS/TS, tsc the TypeScript, which ESLint and tsc share half and half), so one PHP file doesn't count as much as a TypeScript app |
| Maintainability | share of functions over complexity 10, duplication, PHP maintainability index |
| Standards | PHPCS errors per kloc, formatting excluded |
| Testing | PHP/JS test lines per PHP/JS production line (stylesheets left out, as in the per-contributor grades); not graded when there is no PHP/JS production code |
| Delivery | of lint, static analysis and tests, how many CI runs automatically; whether the production deploy waits on checks (if it doesn't, Delivery is F however the rest scores); share of the repository-practice checks below passed |
| Performance | Lighthouse performance score and largest contentful paint of the live site (mobile); only for targets with `web.urls` |
| Accessibility | Lighthouse accessibility score, and from the crawl: how many kinds of critical or serious issue the site has (rules, not elements, so a repeated header problem or a large site isn't over-counted); a keyboard trap fails the category but isn't averaged in; only for targets with `web.urls` |
| Team & process | bus factor, changes with a Jira key (branch or commit), commits over 400 lines, commits waiting on a development branch; not graded for repositories idle a year, or when commit history couldn't be measured |

A category averages its measures (A 4 … F 0), Correctness weighted by lines;
overall averages the categories.
The thresholds are this audit's own targets, calibrated against these
repositories, in `CATEGORIES` in `dashboard/src/lib/grading/model.ts`. It reads the reports on
every page load, so a new `bin/audit` run shows up on refresh.

Code layout, in `dashboard/`: `src/App.tsx` (the shell: sidebar, repository
search, breadcrumbs, routing to views), `src/lib/router.ts` (URL ↔ route),
`src/lib/store.ts` (loads the three feeds), `src/components/` (shared pieces:
grade badges, metric tiles, findings lists, explainers, trend sparklines; `ui/`
holds the shadcn components, copied in and owned here) and `src/views/` (one
folder per place: Portfolio, Bugs, Team, Repo, Reference).
`src/lib/grading/` is the grading model every view reads: the metrics and
report card (`model.ts`), trends (`trend.ts`), the Fix-first rules behind the action items (`fix-first.ts`)
and the explainer text (`explain.ts`).

**Reference** (`#/reference`, `dashboard/src/views/reference/reference-page.tsx`) explains, for anyone
reading the dashboard, how each number is gathered, which tools run, how grades
are calculated and what the figures can't tell you. Tool versions come from the
latest reports and the grade table from `CATEGORIES`, so neither goes stale;
the prose is hand-written, so update it when a step changes.

**Action items** (the repository summary; `dashboard/src/views/repo/action-items.ts`) is one
ranked to-do list for the developer working in the repository: the Fix-first rules' items
(`dashboard/src/lib/grading/fix-first.ts`), plus any card answer tagged Fix now, next or later
that no rule covers (dev-only advisories, for example). The summary shows how many items sit at
each urgency and every item as one line; each opens to its detail and links to the card holding
its findings, and that card links back with "On the action list: #n". A Fix-first item says what is wrong,
where (up to four files or lines, marked when the file changed three or more
times this year), why it matters, a first step and a rough effort (S under an
hour, M about a day, L several days). It is built from data already on the
page, the practices step and `data/bugrisk.json`. The rules only choose, rank
and phrase. Priorities:

- **Now:** a live security exposure. Secrets still in the code, copied-in
  libraries with advisories, critical npm or Composer advisories, a committed
  `.env`, and command-line scripts or private files a browser can reach in the
  web root (`webroot` step).
- **Next:** likely bugs or nothing stopping broken code from shipping.
  Untriaged high/medium bug-risk leads (with the share of checked leads that
  were real so far), a production deploy with no checks, Semgrep errors,
  20+ escaping/nonce errors, high npm or Composer advisories, very complex
  functions in files that change often, `.env` not ignored, and critical
  axe issues or keyboard traps on the live site (from the `a11y` crawl:
  the worst rules with an example page each, site-wide ones first).
- **Later:** code health. PHPStan or ESLint findings at volume (with the most
  common error type), copy-pasted blocks (and copies that may have missed a
  fix), no tests (start with the busiest file), no CI checks, 50+ commits
  waiting on a development branch, a bus factor of 1, serious-only axe
  issues, live-site Lighthouse scores under target (accessibility only when
  there's no axe crawl).
  Architecture, in the same tier:
  - from the code map (`architecture` step): circular dependencies (module
    cycles first, with the loop shown), REST calls to routes the code doesn't
    register, and 20+ unreferenced functions (flagged as unreliable when the
    repository has no `config/architecture` file)
  - from phpmetrics: classes doing too much (complexity 50+ or 500+ lines)
  - from the `design` step: WordPress templates that run their own queries
    or HTTP calls, database access or raw request input spread across many
    files, an oversized `functions.php` or plugin main file, files over 1,000
    lines, 5+ classes registering hooks in their constructor, and custom
    globals in 4+ files
- **Basics:** failed repository-practice checks, as one item with a fix for
  each.

Within a priority, larger and more active problems come first. Five show, the
rest behind "Show all". A repository with no commits in a year shows only
Now and Next. The thresholds and wording are in `RULES` in `dashboard/src/lib/grading/fix-first.ts`.

The rules whose claim is inferred from a pattern rather than reported as fact
(Semgrep, PHPCS security, web-root scripts, WordPress entry points, and the
architecture items above) go through one calibration step
(`dashboard/src/lib/grading/calibrate.ts`) before they reach the list. Each rule
states its claims with how sure the audit is of each: confirmed, weakened or
unchecked, from evidence its step recorded. For example, a public REST route
that only accepts GET and makes no write one helper deep is weakened; so is
escaping done by functions the project declares in its own `phpcs.xml`, a class
whose methods all share their fields, or a loop no file of which changed this
year. Calibration then drops the item when every claim is weakened, and drops a
weakened security claim while keeping the rest at a lower rank. It shows the
switched-off checks that bear on the item with their reasons. It names the
project's own structure rules and written guidance, ranks the item lower when
there are rules, and phrases the fix as extending them. It leads with the
smallest guard (a test, a lint rule or a one-line check), adds the restructure
only when the evidence shows the problem has already happened (the files
change often, the class really has several jobs), and prices the effort on
what it suggests. "Not checked" lists every claim it couldn't verify and
anything an older report didn't record. The tests are in
`calibrate.test.mjs` (`node --test dashboard/src/lib/grading/`) and
`tests/test_claim_evidence.py`.

Clicking a file path opens the file as it was at the commit the run audited,
read from the local repo (`/api/source`), with the finding's line highlighted
(`dashboard/src/components/code-viewer.tsx`).
Paths in the secrets table, the "secrets still in the code" fix, Semgrep
credential findings and non-PHP files reachable from the web root aren't
linked, so a secret isn't put on screen. Syntax colouring is highlight.js 11.9.0
(BSD-3-Clause), vendored in `dashboard/public/vendor/`; the build bundles
everything else, so the dashboard loads nothing from outside this machine; files over 300 KB are shown plain.

It listens on 127.0.0.1 only and serves `dashboard/dist/` plus the summaries; raw
tool output is never served. The reports name authors and the files that
held secrets, so the dashboard is not meant to be hosted as is. The colour
bands are starting thresholds, set in `METRICS` in `dashboard/src/lib/grading/model.ts`.

## Adding a target

Add an entry to `targets.json`. `paths` is production code only; `test_paths`
is counted separately. Anything vendored or third-party (committed WordPress
plugins such as ACF, `vendor/`, build output) must be outside `paths` or listed
in `exclude`, or it will be measured as if the team wrote it.

Set `"public": true` on a target whose code is published outside the
organisation, so the `guidance` step counts LICENSE and SECURITY for it.

To retire a target that is no longer in production, set its `tier` to
`"archived"`. It stays on the scorecard and dashboard, tagged archived and
sorted last (the tier comes from targets.json, so no re-audit is needed), but
`bin/bugrisk` leaves it out unless named with `--targets`. Contributor history
still counts its past commits.

Per-target options under `php`: `test_version` (PHPCompatibility floor),
`prefixes` and `text_domain` (WordPress naming and i18n; the text domain is the
plugin slug, which WordPress requires), `phpstan_levels`, `phpstan_bootstrap`,
`phpstan_scan_files`, `standard: "psr12"` for plain PHP libraries that the
WordPress standard doesn't fit, and `composer_install: true` when PHPStan needs
third-party classes (installed with no scripts or plugins, scanned, never
analysed). `phpstan_php_version` analyses at a newer PHP than `test_version`
when the code's syntax is newer than the floor it declares (PHPStan can't parse
it otherwise; PHPCompatibility still reports the mismatch). `phpstan_scan_repos`
lists other workspace repos whose symbols the code calls, e.g. a child theme's
parent theme. ACF, Gravity Forms and WP-CLI stubs are always scanned for
WordPress targets. `ref` overrides the branch, e.g. `origin/master`.
`phpcs_base` and `phpstan_base` swap the shipped rule bases in `config/php/` for
your own (a path, with `~` or relative to this folder); set them under
`defaults.php` to hold every target to your organization's ruleset.

To tune the architecture map for a target, copy `config/architecture/example.json`
to `config/architecture/<target>.json` and edit it: entry points, composition
roots, module grouping, layer rules, and the `mmi` domain modules and layers.
The format is in [tools/application-viewer](tools/application-viewer)'s README.

`coverage` lists the coverage files the target's own test run writes, relative
to its repo: Clover XML (PHPUnit `--coverage-clover`, Jest/Istanbul `clover`)
or LCOV (`lcov.info`), e.g. `"coverage": ["build/logs/clover.xml"]`. The audit
doesn't run the tests: run them with coverage first, then audit. The files are
read from the repo as it is on disk (they're usually git-ignored, so the
audited commit doesn't have them) and give each function a CRAP score
(complexity² × (1 − line coverage)³ + complexity); above 30 is a change-risk
finding on the Architecture card. The card names the file and when it was
generated, and warns when code changed after the tests ran. History snapshots
leave coverage out, since today's tests don't describe a past commit.

`prod_exclude` lists directory names left out of production code only, for a
component that keeps its tests inside a production path. Lockfiles are audited
wherever a production path has one beside its manifest, so a monorepo's plugins
and theme are each covered.

Commit health reads every `origin/*` branch, since sites deploy `main` from a
`development` branch where most work happens, and reports how many commits
`development`/`stage` hold that the audited branch doesn't.

Third-party and compiled JS/CSS inside `paths` is left out automatically and
listed in the report: files with a licence banner at the top or a
`sourceMappingURL`, minified files, webpack bundles, and Sass output (a leading
`@charset "UTF-8";`). A theme's `style.css` ("Theme Name:" header) and inline
SVG markup are kept.

`steps` limits a target to some steps. Dormant sites use
`["size", "secrets", "dependencies", "vendored_libs", "git_health"]`: nobody is
changing them, so only what is exposed matters.

PHPStan "unresolved symbols" (class/function/constant not found) are counted
apart from the error rate: they're usually a dependency or generated file the
audit can't see, not a defect.

## What is measured

| Step | Tool | Measures |
|---|---|---|
| size | — | Non-blank lines by language, prod vs tests |
| complexity | lizard | Cyclomatic complexity per function (PHP, JS, TS): mean, p90, max, count over 10/20, long functions, long parameter lists |
| duplication | lizard `-Eduplicate` | Share of code lines in a duplicated block that does work (graded); largest such blocks. Import lists, file headers, declarations and registration skeletons (`add_action`, `register_rest_route`, `registerBlockType` and their option arrays, minus inline closures) are left out, and so are settings lines anywhere (`key: value,` with no function in the value), so a list of DataViews fields or table columns isn't reported as one entry copied into the next; settings copied word for word into every copy (the same fetch options, the same lookup table) still count. A block needs 3+ lines that do work. `.venv/bin/python -m unittest discover -s tests` checks which blocks are kept. Lizard's own rate, boilerplate included, is shown beside it |
| comments | `lib/comments.py`, git blame | Commented-out code lines (per kloc), TODO/FIXME/HACK markers with their age, doc comments whose `@param` names don't match the function. Not graded |
| phpcs | PHPCS + `config/php/phpcs-base.xml` (or your own base) | Errors/warnings per KLOC, split into security, debug-logging (`error_log`, `print_r`, `var_dump` left in), php-compat, db-performance, docs, naming, i18n, formatting (auto-fixable), other. Compare repos on errors *excluding* formatting: formatting depends on which style a repo follows and phpcbf fixes it |
| phpstan | PHPStan + WordPress extension | Errors at each configured level (default 6 and 8), highest clean level. Grades use level 6 only; level 8 adds unhandled false/null cases. Levels 9+ are left out: in WordPress code they are almost all `mixed` noise |
| phpmetrics | phpmetrics, `lib/cohesion_scan.php` | Maintainability index, WMC, coupling per class; method groups (LCOM) recounted to follow `self::`/`static::` calls and callbacks, which phpmetrics misses |
| semgrep | semgrep `p/php p/javascript p/typescript p/secrets p/owasp-top-ten p/wordpress`, and `config/security-rules.yml` (local rules) | Security findings by severity, worst first. The local rules add: request data reaching a database call, a shell call, an `include`, `unserialize`, an outbound URL or a file path, followed through assignments and string building (taint rules, so a hit is a lead to read — a sanitiser the rules don't know about still reads as a finding); a password or token hashed with md5/sha1/crypt; a hash or token compared with `==` or `strcmp` rather than `hash_equals`; a cipher in ECB mode; a token, key or nonce from `rand`/`mt_rand`/`uniqid`/`Math.random`; an outbound request with certificate checking turned off. Every finding carries its OWASP category (2025) and CWE, read from the rule's own metadata, so it can be ranked against the web-reachable and Slim findings. The detail table holds the 25 worst |
| logging | semgrep, `config/logging-rules.yml` (local rules) | Log calls by kind (bare `error_log`, a logger object, `console.*`); request data or credential/personal-data fields (password, token, card number, SSN, `$_POST` …) reaching a log or the console (taint rules: they match names, not values, so each hit is a lead); whole arrays/objects logged; debug output to the page; `display_errors`/`WP_DEBUG` turned on; empty catch blocks |
| secrets | gitleaks, `config/gitleaks.toml` | Secrets across all refs and full history (values redacted). The config adds allowlists for matches checked by hand and found harmless (test placeholders, vendor test suites, public client keys); never allowlist a real credential |
| webroot | `lib/webroot.py` + `lib/webroot_scan.php` (PHP tokenizer; nothing is run) | What a browser could request directly. Finds the web root (`web_root` in targets.json, else a `public/`-style folder, else a WordPress plugin or theme's paths, else `.` when there's a root `index.php`; skipped otherwise) and lists, from the committed tree only: **high** – command-line scripts (in `cron/`, `scripts/`, `bin/` …, or reading `$argv`) that run on request with no `php_sapi_name()`/`PHP_SAPI` check, and keys, logs, backups, SQL dumps and `.env` files; **medium** – committed `vendor/`/`node_modules/`, config files, data files in `data/`/`export/`-style folders, and PHP that runs code at the top level but reads no request input (classes, functions, `return function …` config and setup calls like `error_reporting()` don't count); **low** – template partials, WordPress files without an `ABSPATH` check, package manifests, example configs. A folder whose `.htaccess` denies every request is protected; files `.htaccess` rewrites to, and `index.php`, are entry points. Server config (vhost, nginx) isn't in the repo, so each finding is a lead to confirm against the server. Not graded; high findings feed the action items |
| slim | `lib/slim.py` + `lib/slim_scan.php` (PHP tokenizer) + semgrep with `config/slim-rules.yml` | Slim 4 apps only (`slim/slim` in a composer.json, or an `AppFactory::create` / `Bridge::create` / `new App` call; skipped otherwise). The tokenizer finds each app's bootstrap, follows its `require`s in order to list the app middleware as Slim adds it, and lists every route (`get`/`post`/…/`map`, inside `group`s) with the middleware chained onto it. A route is protected when middleware named like an auth check sits on it, its group or the app, or the bootstrap runs login code (SAML, auth, login, SSO, JWT) before the app runs. Set `slim.auth_middleware` in targets.json to name the auth middleware exactly, and `slim.public_paths` (a regex) for routes that are meant to be public; webhooks, login and health paths are public by default. **high** – `addErrorMiddleware(true, …)` or `'displayErrorDetails' => true`, `Access-Control-Allow-Origin` set from a variable, an app where no route is protected; **medium** – POST/PUT/PATCH/DELETE routes without auth when others in the app have it, middleware added after the error middleware (so it runs outside it), no error middleware, superglobals or `exit`/`die` inside a handler (a function taking a PSR-7 request), `html_entity_decode(json_encode(…))`; **low** – GET routes without auth, auth checked only inside the controller (a 401/403 or "invalid session"), `session_start()` in a handler, JSON written with no Content-Type in the same function, route closures over 15 lines, `Access-Control-Allow-Origin: *`. Login enforced by the web server isn't visible. Not graded; high findings feed the action items |
| wpauth | `lib/wpauth.py` + `lib/wpauth_scan.php` (PHP tokenizer; nothing is run) | WordPress entry points and what protects them. Lists every `wp_ajax_<action>` and `wp_ajax_nopriv_<action>` hook, every `admin_post_<name>`/`admin_post_nopriv_<name>` hook and every `register_rest_route` call, and for each hook follows the callback to its body — a closure written inline, a function name, `'Class::method'`, `[$this, 'method']`, `[Foo::class, 'method']` — to see which authorization calls it makes: a nonce check (`check_ajax_referer`, `check_admin_referer`, `wp_verify_nonce`), a capability check (`current_user_can` and friends) or a login check (`is_user_logged_in`). A check in a helper the handler calls counts too, one function deep, and the entry names the helper; a helper that delegates further still reads as unchecked. A nonce answers "did this come from our form" and a capability answers "is this user allowed", so a handler with only one of them is reported, at low severity, rather than treated as done. **high** – a REST route whose `permission_callback` is `__return_true` or that declares none at all, and a `wp_ajax_nopriv_` action whose handler checks nothing; **medium** – a logged-in `wp_ajax_` action with neither a nonce nor a capability check, an admin-post handler with no nonce; **low** – a handler with a nonce but no capability, one with a capability but no nonce, and a `register_rest_route` call holding several method configurations, of which this step reads the first. Skipped when the target registers no entry points at all. Not graded; high findings feed the action items |
| dependencies | composer audit/outdated, npm audit | Known advisory counts (all and prod-only) and each advisory (package, ID, title, severity, affected versions, link, production or dev-only), direct packages a major version behind |
| vendored_libs | — | Libraries copied into the tree rather than installed (PHPMailer, Braintree PHP SDK, jQuery): version, and the known advisories it predates |
| js_lint | ESLint 9, `tools/js-lint/eslint.config.mjs` | Findings per kloc and top rules, from a neutral rule set (no style rules) that includes react-hooks and eslint-plugin-security; security findings are counted on their own (`security_per_kloc`, graded under Security) and the rest as `correctness_per_kloc` (Correctness) |
| typecheck | tsc, the repo's own `tsconfig.json` | TypeScript type errors per kloc of the production .ts/.tsx files tsc checked. Uses the repo's own TypeScript when its checkout has it installed, else the audit's (`tools/js-lint`). The export has no `node_modules`, so the checkout's is linked in for this step only and removed after; missing-module and missing-type errors (and implicit-any errors in the files that have them) are counted as `unresolved` and not graded |
| tests | — | Test files, approximate case counts, test:prod SLOC ratio |
| git_health | git log + `config/mailmap` | Activity, authors, bus factor, commit size, message quality, merge use, fix/revert ratio, hotspots (churn × complexity) |
| mmi_review | Claude Code | MMI apps only: the five reviewer criteria as no/partial/yes with a reason and file:line refs |
| mmi | application-viewer + lizard + `mmi_review` | MMI apps only: Modularity Maturity Index 0–10, its three categories and all 25 criteria. Not graded |
| architecture_review | Claude Code + Lattice `architecture-compass` | Per app and the shared platform: current architecture, drift or wrong pattern, what to leave alone, a recommended direction and up to three first moves, with file:line. Not graded |
| narrative | Claude Code + Lattice `review`/`clean-code` | Plain-language review of the most-flagged files: overview, strengths, findings by severity with file:line and a fix. Not graded |

## Known limits

- **JS lint** uses one neutral ESLint rule set (`tools/js-lint`: eslint
  recommended, typescript-eslint, react, eslint-plugin-security; no style
  rules), not each repo's own
  config, so every repo is held to the same rules and no per-repo config
  packages need installing. React hooks rules come from
  eslint-plugin-react-hooks 4.6.2, the newest in the offline npm cache: it
  predates ESLint 9, so `package.json` overrides its peer dependency and the
  config adds back the two context methods it calls. Prettier is not run:
  formatting is not scored.
- **ESLint security rules** are eslint-plugin-security's recommended set,
  except `detect-object-injection`, which flags every `obj[variable]` lookup,
  and `detect-non-literal-fs-filename`, which flags every fs call with a
  variable path (all of a Node CLI's file handling); both would bury the real
  findings. Its findings are graded under Security, not Correctness. Reports
  from before the split (trend snapshots included) leave them out of
  Correctness and show the Security measure as "—", since their counts still
  include the fs-filename findings.
- **TypeScript types** depend on the target checkout's `node_modules`: if it
  isn't installed, imports go unresolved (counted apart, not graded); if it
  is ahead of or behind the audited commit (uncommitted dependency upgrades),
  the types tsc sees are the checkout's. A repo with a loose tsconfig reports
  fewer errors, since its own compiler settings are used.
- **Coverage** is not run by the audit; it needs each project's Docker WordPress
  stack. A target that names the coverage files its own test run writes gets
  CRAP change-risk findings from them (see Adding a target). Their numbers are
  as fresh as that test run: the map warns when files changed after it.
- **WordPress entry points** are read from code. The `wpauth` step counts a
  check the handler makes itself, and one made by a helper the handler calls
  — one function deep, with the helper named on the entry. It does not follow
  a second hop, so a helper that delegates the check further still reads as
  unchecked, and it does not look at whether the helper runs before the work
  or on every path, so a check behind an `if` counts the same as one at the
  top. The hop matches on the call alone: a function called for some other
  reason that happens to call `current_user_can()` will satisfy it, which
  under-reports. A check added by another plugin or by the web server isn't
  visible at all. A `[$this, 'method']` callback, and a `$obj->helper()` hop,
  are resolved only when exactly one class in the target has a method of that
  name, and a `register_rest_route` whose arguments are built in a variable
  can't be read. Handlers and routes it could not resolve are counted beside
  the findings and are not findings themselves, so a low count is not the same
  as a clean result — read the figures in the step's note.
- **The audit's own security rules** (`config/security-rules.yml`) trace
  request data into a dangerous call for PHP only. The JavaScript and
  TypeScript rules in that file are the predictable-token and
  certificate-check ones; request data reaching a dangerous call in JS is
  not followed. Three classes — SQL injection, shell injection and a
  skipped certificate check — are covered by `p/php` as well, so one of
  those findings is reported twice under two rule names. The local rule
  is kept because it knows the sanitisers used here (an `(int)` cast,
  `$wpdb->prepare`, `escapeshellarg`), where the pack rule reports a cast
  as a finding anyway. Rule sets for files outside the production `paths` (CI
  workflows, Dockerfiles) are deliberately not run: semgrep is pointed at
  those paths only, so such packs would scan nothing and imply coverage
  that isn't there.
- **semgrep** fetches rules from semgrep.dev. Behind a TLS-inspecting proxy it
  needs `.venv/system-ca.pem`, which `bin/setup` exports from the macOS trust
  store.
- **npm audit** can be slow behind a proxy (minutes per lockfile).
- **phpmetrics** counts classes only; procedural code shows up in `complexity`.
- Identities are normalized with `config/mailmap`; add new aliases there. It
  names people, so it's git-ignored and stays on this machine: copy
  `config/mailmap.example` to start one. Without it, someone who commits under
  several addresses counts as several authors.

## License

MIT. See [LICENSE](LICENSE).
