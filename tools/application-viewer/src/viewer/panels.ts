import type { Issue, UnmatchedName } from '../core/detectors/index.ts';
import type { Element, ElementId, Relationship } from '../core/model/index.ts';
import { sortConnections } from './connections.ts';
import type { Connection, ConnectionSort, Connections } from './connections.ts';
import { html } from './dom.ts';
import { involvedElementIds } from './issue-focus.ts';
import { ISSUE_STYLES, issueStyle } from './issue-style.ts';
import { stereotypeOf } from './node-geometry.ts';
import { externalsUsedBy } from './report-index.ts';
import type { ReportIndex } from './report-index.ts';
import { currentStep } from './trail.ts';
import type { Trail } from './trail.ts';
import type { Selection } from './view-state.ts';
import { isExternal } from './visible-graph.ts';
import type { VisibleEdge } from './visible-graph.ts';

export interface PanelHandlers {
  revealElement(id: ElementId): void;
  focusIssue(issue: Issue): void;
  clearIssueFocus(): void;
  toggle(id: ElementId): void;
  /** show only this box and its neighbours */
  focusOn(id: ElementId): void;
  /** moves the view to a box at a readable size, without opening or closing anything */
  zoomTo(id: ElementId): void;
  /** move the focus to a neighbour (starting focus from the selected box when not focusing) */
  step(id: ElementId): void;
  jumpTo(position: number): void;
  back(): void;
  leaveFocus(): void;
  sortConnections(by: ConnectionSort): void;
  /** open or close the list of a connection's issues (key from connectionIssuesKey) */
  toggleConnectionIssues(key: string): void;
}

/** Names one connection row's issue list, so it stays open while the panel is redrawn */
export function connectionIssuesKey(boxId: ElementId, connection: Connection): string {
  return `${boxId} ${connection.direction} ${connection.peer.id}`;
}

/** What the details of a selected box need besides the box itself */
export interface DetailsView {
  expandable: boolean;
  expanded: boolean;
  /** undefined for an arrow */
  connections: Connections | undefined;
  sort: ConnectionSort;
  /** connection rows whose issue lists are open (keys from connectionIssuesKey) */
  openIssueLists: ReadonlySet<string>;
  /** the box is the one being focused on */
  focused: boolean;
}

const SORT_OPTIONS: readonly [ConnectionSort, string][] = [['count', 'Most connections'], ['issues', 'Most issues'], ['size', 'Largest'], ['name', 'Name']];

export function detailsPanel(selection: Selection, index: ReportIndex, view: DetailsView, handlers: PanelHandlers): HTMLElement {
  if (!selection) return html('p', { class: 'hint' }, ['Click a box to see its details and fade everything it is not connected to. Double-click (or use its + button) to open it. Focus (F) shows one box and its neighbours, so you can walk the code one step at a time. Find (/) goes straight to a box by name.']);
  if (selection.kind === 'edge') return edgeDetails(selection.edge, index, handlers);
  const element = index.element(selection.id);
  return element ? elementDetails(element, index, view, handlers) : html('p', {}, ['Element not found.']);
}

function elementDetails(element: Element, index: ReportIndex, state: DetailsView, handlers: PanelHandlers): HTMLElement {
  const issues = index.data.issues.filter((issue) => involvedElementIds(issue, index).includes(element.id));
  const members = NESTING_KINDS.has(element.kind) ? [] : [...index.children(element.id)];
  return html('div', { class: 'details' }, [
    html('p', { class: 'details-kind' }, [stereotypeOf(element)?.replace(/^\[|\]$/g, '') ?? element.kind]),
    html('h2', {}, [element.qualifiedName]),
    ...(element.description ? [html('p', { class: 'description' }, [element.description])] : []),
    ...(element.location ? [html('p', { class: 'location' }, [`${element.location.path}:${element.location.startLine}–${element.location.endLine}`])] : []),
    html('div', { class: 'details-actions' }, [
      actionButton('Zoom to (Z)', 'action:zoom-to', () => handlers.zoomTo(element.id), 'Move the diagram to this box at a readable size'),
      ...(state.focused ? [] : [actionButton('Focus (F)', 'action:focus', () => handlers.focusOn(element.id), 'Show only this box and what it connects to')]),
      ...(state.expandable ? [actionButton(state.expanded ? 'Collapse' : 'Expand', 'action:toggle', () => handlers.toggle(element.id))] : []),
    ]),
    metricsTable(element),
    ...implementsSection(element, index, handlers),
    ...(state.connections ? [connectionsSection(element.id, state.connections, state.sort, state.openIssueLists, index, handlers)] : []),
    ...(issues.length > 0 ? [section('Issues', issues.map((issue) => issueItem(issue, handlers)))] : []),
    ...(members.length > 0 ? [section('Members', members.map((member) => elementLink(member, handlers)))] : []),
    ...externalSection(element, index, handlers),
    ...evidenceSection(element),
  ]);
}

/**
 * The box's neighbours at its own depth, one row per neighbour and direction; each row steps to the neighbour,
 * and the code lines behind it open underneath. Neighbours the diagram is hiding are counted, not listed.
 */
export function connectionsSection(boxId: ElementId, connections: Connections, sort: ConnectionSort, openIssueLists: ReadonlySet<string>, index: ReportIndex, handlers: PanelHandlers): HTMLElement {
  const sorter = html('select', { 'data-focus-key': 'action:sort-connections' }, SORT_OPTIONS.map(([value, label]) =>
    html('option', { value, ...(value === sort && { selected: '' }) }, [label])));
  sorter.addEventListener('change', () => handlers.sortConnections(sorter.value as ConnectionSort));
  return html('section', { class: 'panel-section connections' }, [
    html('div', { class: 'section-header' }, [html('h3', {}, ['Connections']), html('label', { class: 'sort' }, ['Sort by ', sorter])]),
    directionGroup('Uses', 'uses', connections.uses, { boxId, sort, openIssueLists }, index, handlers),
    directionGroup('Used by', 'used-by', connections.usedBy, { boxId, sort, openIssueLists }, index, handlers),
  ]);
}

interface RowOptions { boxId: ElementId; sort: ConnectionSort; openIssueLists: ReadonlySet<string>; }

function directionGroup(title: string, key: string, list: readonly Connection[], options: RowOptions, index: ReportIndex, handlers: PanelHandlers): HTMLElement {
  const shown = sortConnections(list.filter((connection) => !connection.hidden), options.sort);
  const hidden = list.filter((connection) => connection.hidden);
  const outside = hidden.filter((connection) => isExternal(index, connection.peer.id)).length;
  const notes = [
    ...(outside > 0 ? [`+${outside} outside code (Show outside code)`] : []),
    ...(hidden.length > outside ? [`+${hidden.length - outside} interfaces (Show interfaces)`] : []),
  ];
  return html('div', { class: 'connection-group' }, [
    html('h4', {}, [`${title} (${shown.length})`]),
    ...(shown.length > 0
      ? [html('ul', { class: 'plain-list connection-list' }, shown.map((connection) => connectionRow(connection, key, options, index, handlers)))]
      : notes.length === 0 ? [html('span', { class: 'hint' }, ['Nothing'])] : []),
    ...notes.map((note) => html('p', { class: 'hint' }, [note])),
  ]);
}

function connectionRow(connection: Connection, key: string, options: RowOptions, index: ReportIndex, handlers: PanelHandlers): HTMLElement {
  const { peer } = connection;
  const step = html('button', { class: 'link step', type: 'button', title: `Step to ${peer.qualifiedName}`, 'data-focus-key': `step:${key}:${peer.id}` }, [peer.name]);
  step.addEventListener('click', () => handlers.step(peer.id));
  const issues = connectionIssues(connection, options, handlers);
  const relationships = connection.relationshipIds.map((id) => index.relationship(id)).filter((rel): rel is Relationship => rel !== undefined);
  return html('li', { class: 'connection' }, [
    step,
    html('span', { class: 'connection-meta' }, [`${peer.kind} · ${connection.kinds.join(', ')} ×${connection.count}`, ...issues.toggle]),
    ...issues.list,
    html('details', {}, [
      html('summary', {}, ['Where in the code']),
      html('ul', { class: 'plain-list' }, relationships.map((rel) => relationshipItem(rel, index, handlers))),
    ]),
  ]);
}

/**
 * The neighbour's issues are about the neighbour as a whole, not these relationships, so the count says "inside"
 * and opens the list; each issue highlights on the diagram as it does on the Issues tab.
 */
function connectionIssues(connection: Connection, options: RowOptions, handlers: PanelHandlers): { toggle: (string | HTMLElement)[]; list: HTMLElement[] } {
  const count = connection.issues.length;
  if (count === 0) return { toggle: [], list: [] };
  const listKey = connectionIssuesKey(options.boxId, connection);
  const open = options.openIssueLists.has(listKey);
  const toggle = html('button', {
    class: 'link issue-toggle', type: 'button', 'aria-expanded': String(open), 'data-focus-key': `issues:${listKey}`,
    title: `Issues involving ${connection.peer.qualifiedName} or anything in it`,
  }, [`${count} ${count === 1 ? 'issue' : 'issues'} inside`]);
  toggle.addEventListener('click', () => handlers.toggleConnectionIssues(listKey));
  const list = open ? [html('div', { class: 'connection-issues' }, connection.issues.map((issue) => issueItem(issue, handlers)))] : [];
  return { toggle: [' · ', toggle], list };
}

/** The steps taken while focusing: Back, a breadcrumb per step (steps after the current one stay until a new step), Leave */
export function trailBar(trail: Trail, index: ReportIndex, handlers: PanelHandlers): HTMLElement {
  const backButton = actionButton('← Back', 'trail:back', handlers.back, 'Back one step (Backspace)');
  if (trail.position === 0) backButton.setAttribute('disabled', '');
  const current = currentStep(trail);
  const crumbs = trail.steps.map((id, position) => {
    const isCurrent = position === trail.position;
    const crumb = html('button', {
      type: 'button', class: `crumb${position > trail.position ? ' is-ahead' : ''}`, title: nameOf(id, index),
      'data-focus-key': `trail:${position}`, ...(isCurrent && { 'aria-current': 'step' }),
    }, [index.element(id)?.name ?? id]);
    crumb.addEventListener('click', () => handlers.jumpTo(position));
    return html('li', {}, [crumb]);
  });
  return html('nav', { class: 'trail', 'aria-label': 'Exploration trail' }, [
    backButton,
    html('ol', { class: 'trail-steps' }, crumbs),
    actionButton('✕ Leave focus', 'trail:leave', handlers.leaveFocus, `Back to the full diagram at ${index.element(current)?.name ?? current} (Esc)`),
  ]);
}

/** Boxes whose children are drawn as nested boxes rather than listed as members */
const NESTING_KINDS: ReadonlySet<Element['kind']> = new Set(['system', 'container', 'module', 'file']);

const PROVENANCE_NOTES: Record<NonNullable<Element['provenance']>, string> = {
  derived: 'Found in the code',
  configured: 'Declared in the config file',
  'derived+configured': 'Found in the code, corrected in the config file',
};

/** Why a box above the code level exists: where it came from and the code or manifest lines behind it */
function evidenceSection(element: Element): HTMLElement[] {
  if (!element.provenance) return [];
  const evidence = element.evidence ?? [];
  return [section('Where this comes from', [
    html('p', { class: 'hint' }, [PROVENANCE_NOTES[element.provenance]]),
    ...(evidence.length > 0 ? [html('ul', { class: 'plain-list' }, evidence.map((item) => html('li', {}, [
      item.note, html('span', { class: 'location' }, [` ${item.location.path}:${item.location.startLine}`]),
    ])))] : []),
  ])];
}

function edgeDetails(edge: VisibleEdge, index: ReportIndex, handlers: PanelHandlers): HTMLElement {
  const relationships = edge.relationshipIds.map((id) => index.relationship(id)).filter((rel): rel is Relationship => rel !== undefined);
  return html('div', { class: 'details' }, [
    html('p', { class: 'details-kind' }, ['dependency']),
    html('h2', {}, [`${nameOf(edge.from, index)} → ${nameOf(edge.to, index)}`]),
    html('ul', { class: 'plain-list' }, relationships.map((rel) => relationshipItem(rel, index, handlers))),
  ]);
}

/** One relationship: its kind, both ends, where it is written, and the WordPress event it is about */
function relationshipItem(rel: Relationship, index: ReportIndex, handlers: PanelHandlers): HTMLElement {
  return html('li', {}, [
    html('span', { class: 'rel-kind' }, [rel.kind]), ' ',
    linkTo(rel.from, index, handlers), ' → ', linkTo(rel.to, index, handlers),
    html('span', { class: 'location' }, [` ${rel.location.path}:${rel.location.startLine}`]),
    ...(rel.hookName ? [html('span', { class: 'hook-name' }, [eventLabel(rel, rel.hookName)])] : []),
  ]);
}

/** ` fires action "x"` for an event fired, ` on "x"` for a hook callback */
function eventLabel(rel: Relationship, hookName: string): string {
  return rel.kind === 'triggers' ? ` fires ${rel.detail} "${hookName}"` : ` on "${hookName}"`;
}

export function issuesPanel(
  issues: readonly Issue[], unmatched: readonly UnmatchedName[], focusedIssue: Issue | undefined, handlers: PanelHandlers,
): HTMLElement {
  const note = unmatchedNamesNote(unmatched);
  if (issues.length === 0) return html('div', {}, [...(note ? [note] : []), html('p', { class: 'hint' }, ['No issues found.'])]);
  const clear = focusedIssue ? [actionButton('Clear highlight (Esc)', 'action:clear-focus', handlers.clearIssueFocus)] : [];
  const groups = ISSUE_STYLES.flatMap((style) => {
    const ofKind = issues.filter((issue) => issue.kind === style.kind);
    if (ofKind.length === 0) return [];
    return [section(`${style.icon} ${style.plural} (${ofKind.length})`, ofKind.map((issue) => issueItem(issue, handlers)), `issue-group issue-group-${style.kind}`)];
  });
  // Beside the dead code it explains: a name that matches nothing protects nothing, so its code is listed as dead
  const deadGroup = groups.findIndex((group) => group.classList.contains('issue-group-dead-code'));
  if (note) groups.splice(deadGroup === -1 ? 0 : deadGroup, 0, note);
  return html('div', {}, [...clear, ...groups]);
}

/** The bundled viewer can't import the CLI's config module; this is its CONFIG_FILE_NAME */
const CONFIG_NAME = 'application-viewer.config.json';

/** Config names that match no code; undefined when every name matched */
export function unmatchedNamesNote(names: readonly UnmatchedName[]): HTMLElement | undefined {
  if (names.length === 0) return undefined;
  return html('div', { class: 'config-warning', role: 'note' }, [
    html('p', {}, [`${names.length === 1 ? 'A name' : `${names.length} names`} in ${CONFIG_NAME} ${names.length === 1 ? 'matches' : 'match'} no code, so ${names.length === 1 ? 'it protects' : 'they protect'} nothing from the dead-code check:`]),
    html('ul', { class: 'plain-list' }, names.map(({ setting, name }) => html('li', {}, [html('code', {}, [name]), ` in "${setting}"`]))),
  ]);
}

export function warningsPanel(index: ReportIndex): HTMLElement {
  const diagnostics = index.data.diagnostics;
  if (diagnostics.length === 0) return html('p', { class: 'hint' }, ['Every file parsed cleanly.']);
  return html('ul', { class: 'plain-list' }, diagnostics.map((diagnostic) => html('li', {}, [
    html('span', { class: 'location' }, [`${diagnostic.path}${diagnostic.line ? `:${diagnostic.line}` : ''}`]), ` — ${diagnostic.message}`,
  ])));
}

export function legendPanel(): HTMLElement {
  const edgeRow = (className: string, label: string) => html('li', {}, [html('span', { class: `legend-line ${className}` }), label]);
  const boxRow = (className: string, label: string) => html('li', {}, [html('span', { class: `legend-box node ${className}`, 'aria-hidden': 'true' }), label]);
  return html('div', { class: 'legend' }, [
    html('h3', {}, ['Issues']),
    html('ul', { class: 'plain-list' }, ISSUE_STYLES.map((style) => html('li', {}, [
      html('span', { class: `legend-badge badge-${style.kind}` }, [style.icon]), style.label,
    ]))),
    html('h3', {}, ['Boxes (C4 levels)']),
    html('ul', { class: 'plain-list' }, [
      boxRow('node-system', 'Software system — everything in this repository'),
      boxRow('node-container', 'Container — runs separately: server code, a browser script, the database'),
      boxRow('node-database', 'Database — a container that stores data (the cylinder)'),
      boxRow('node-module', 'Module — a folder or configured group inside one container'),
      boxRow('node-endpoint', 'REST endpoint — a route registered in the file that holds it'),
      boxRow('node-endpoint is-unregistered', 'Called route that nothing registers (dashed)'),
      boxRow('node-event is-unregistered', 'Event the code fires that nothing in the repo listens for (dashed)'),
      boxRow('node-library is-external', 'Library — outside code a container uses (npm, Composer)'),
      boxRow('node-external-system', 'External system — outside software your code reaches, such as WordPress, or that calls your routes'),
      boxRow('node-person', 'Person — someone who uses the system'),
    ]),
    html('p', { class: 'hint' }, ['The line above each name gives its type and technology, e.g. [Container · PHP]. Context, Containers, Components and Code open the boxes for that level.']),
    html('h3', {}, ['Arrows']),
    html('ul', { class: 'plain-list' }, [
      edgeRow('edge-dependency', 'Depends on (calls, imports, instantiates)'),
      edgeRow('edge-generalization', 'Extends (hollow triangle)'),
      edgeRow('edge-realization', 'Implements (dashed, hollow triangle)'),
      edgeRow('edge-trait', 'Uses trait (dashed)'),
      edgeRow('edge-hook', 'WordPress hook callback (dotted)'),
      edgeRow('edge-trigger', 'Fires a WordPress event the target listens for (dash-dot)'),
      edgeRow('edge-reference', 'References a type or passes a function (light dashed)'),
      edgeRow('edge-dependency legend-revealed', 'Straight, lighter line: a connection of the selected box that is hidden to keep a dense view readable; "Show all" lays them all out'),
    ]),
    html('p', { class: 'hint' }, ['Each arrow says what it means and how many relationships it combines, e.g. "calls ×3"; "uses" combines several kinds. Faded dashed boxes are libraries outside your code; "Show outside code" draws them and external systems. Selecting a box fades everything it is not connected to; click empty space to see it all again. Interfaces are hidden until "Show interfaces" is on; a class\'s details list the interfaces it implements either way.']),
  ]);
}

function metricsTable(element: Element): HTMLElement {
  const { lineCoverage, crap } = element.metrics;
  const rows: [string, number | string | undefined][] = [
    ['Lines', element.metrics.lines],
    ['Cyclomatic complexity', element.metrics.cyclomaticComplexity],
    ['Lines tested', lineCoverage === undefined ? undefined : `${Math.round(lineCoverage * 100)}%`],
    ['CRAP score', crap],
    ['Fan-in (used by)', element.metrics.fanIn],
    ['Fan-out (depends on)', element.metrics.fanOut],
  ];
  return html('table', { class: 'metrics' }, rows.filter(([, value]) => value !== undefined).map(([label, value]) =>
    html('tr', {}, [html('th', { scope: 'row' }, [label]), html('td', {}, [String(value)])])));
}

/** Near the top, because the interface arrows are hidden from the diagram by default */
function implementsSection(element: Element, index: ReportIndex, handlers: PanelHandlers): HTMLElement[] {
  const interfaces = index.outgoing(element.id).filter((rel) => rel.kind === 'implements');
  if (interfaces.length === 0) return [];
  return [section('Implements', [
    html('ul', { class: 'plain-list' }, interfaces.map((rel) => html('li', {}, [linkTo(rel.to, index, handlers)]))),
  ])];
}

/**
 * Boxes summarize what their contents use from outside the repo, so that stays readable with the (external)
 * box hidden. A single function or method already lists it under Connections.
 */
function externalSection(element: Element, index: ReportIndex, handlers: PanelHandlers): HTMLElement[] {
  if (element.kind === 'external' || index.children(element.id).length === 0) return [];
  const externals = externalsUsedBy(index, element.id);
  if (externals.length === 0) return [];
  return [section(`Uses from outside your code (${externals.length})`, [
    html('ul', { class: 'plain-list' }, externals.map((external) => html('li', {}, [linkTo(external.id, index, handlers)]))),
  ])];
}

function issueItem(issue: Issue, handlers: PanelHandlers): HTMLElement {
  const style = issueStyle(issue.kind);
  const button = html('button', { class: `issue-item issue-${issue.kind}`, type: 'button', title: style.label, 'data-focus-key': `issue:${issue.id}` }, [
    html('span', { class: `legend-badge badge-${issue.kind}`, 'aria-hidden': 'true' }, [style.icon]),
    issue.message,
  ]);
  button.addEventListener('click', () => handlers.focusIssue(issue));
  return button;
}

function elementLink(element: Element, handlers: PanelHandlers): HTMLElement {
  return linkButton(`${element.kind === 'method' ? `${element.name}()` : element.name}`, element.qualifiedName, element.id, () => handlers.revealElement(element.id));
}

function linkTo(id: ElementId, index: ReportIndex, handlers: PanelHandlers): HTMLElement {
  const element = index.element(id);
  return linkButton(element?.qualifiedName ?? id, element?.kind ?? '', id, () => handlers.revealElement(id));
}

function linkButton(label: string, title: string, target: ElementId, onClick: () => void): HTMLElement {
  const button = html('button', { class: 'link', type: 'button', title, 'data-focus-key': `link:${target}` }, [label]);
  button.addEventListener('click', onClick);
  return button;
}

function actionButton(label: string, focusKey: string, onClick: () => void, title?: string): HTMLElement {
  const button = html('button', { class: 'action', type: 'button', 'data-focus-key': focusKey, title }, [label]);
  button.addEventListener('click', onClick);
  return button;
}

function section(title: string, items: Node[], className = ''): HTMLElement {
  return html('section', { class: `panel-section ${className}`.trim() }, [html('h3', {}, [title]), ...items]);
}

function nameOf(id: ElementId, index: ReportIndex): string {
  return index.element(id)?.qualifiedName ?? id;
}
