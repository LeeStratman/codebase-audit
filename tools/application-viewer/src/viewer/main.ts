import type { Issue } from '../core/detectors/index.ts';
import type { ElementId, RelationshipId } from '../core/model/index.ts';
import type { ReportData } from '../adapters/renderer/types.ts';
import { projectView, revealedArrows } from './arrow-budget.ts';
import type { ViewProjection } from './arrow-budget.ts';
import { connectionsOf } from './connections.ts';
import type { ConnectionSort } from './connections.ts';
import { detailChanges, detailLevels } from './detail-levels.ts';
import type { DetailLevel } from './detail-levels.ts';
import { html, svg } from './dom.ts';
import { explorationKey, hidesFocus, isStep, leave, stepTowards, withTrail } from './exploration.ts';
import type { Exploration } from './exploration.ts';
import { focusGraph } from './focus-graph.ts';
import { containersToOpen, involvedElementIds, involvedRelationshipIds, issueBadges } from './issue-focus.ts';
import type { IssueKind } from './issue-focus.ts';
import { ISSUE_STYLES } from './issue-style.ts';
import { createItemFinder } from './item-finder.ts';
import type { FindMatch, ItemFinder } from './item-finder.ts';
import { createLayoutEngine, straightArrows } from './layout.ts';
import { expansionForLevel, initialLevel, largeModuleStart, levelShowing, openClosingOthers, scopeLine, showsOutsideCode, VIEW_LEVELS } from './levels.ts';
import type { ViewLevel } from './levels.ts';
import type { DiagramLayout, PositionedNode } from './layout.ts';
import { attachPanZoom } from './pan-zoom.ts';
import type { ViewMotion } from './pan-zoom.ts';
import { detailsPanel, issuesPanel, legendPanel, trailBar, warningsPanel } from './panels.ts';
import type { PanelHandlers } from './panels.ts';
import { applyDetailLevels, applySelection, FOCUS_KEY_ATTRIBUTE, markerDefinitions, MOVING_CLASS, renderDiagram, renderRevealed } from './render-diagram.ts';
import type { DiagramDecorations, DiagramHandlers } from './render-diagram.ts';
import { createReportIndex } from './report-index.ts';
import type { ReportIndex } from './report-index.ts';
import { neighborhoodOf } from './neighborhood.ts';
import { back as stepBack, currentStep, jumpTo } from './trail.ts';
import type { Trail } from './trail.ts';
import { mergeViewRequests, reconcileSelection } from './view-state.ts';
import type { Selection, ViewRequest } from './view-state.ts';
import { buildVisibleGraph, isExpandable, isExternal, isInInterface } from './visible-graph.ts';
import type { VisibilityOptions, VisibleGraph } from './visible-graph.ts';

type Tab = 'details' | 'issues' | 'warnings' | 'legend';

const TABS: readonly [Tab, string][] = [['details', 'Details'], ['issues', 'Issues'], ['warnings', 'Warnings'], ['legend', 'Legend']];
const ZOOM_STEP = 1.25;
const PAN_STEP = 60;
const PANEL_ID = 'sidebar-panel';
const FIND_LIST_ID = 'find-results';
const FIND_LIMIT = 12;
/** Used before the diagram area has a size */
const DEFAULT_ASPECT_RATIO = 1.6;

interface ViewState {
  /** the last level picked; boxes opened or closed by hand since then don't change it */
  level: ViewLevel;
  expanded: Set<ElementId>;
  showExternal: boolean;
  showInterfaces: boolean;
  selection: Selection;
  focusedIssue: Issue | undefined;
  tab: Tab;
  /** focusing on one box at a time; undefined when the full diagram is shown */
  exploration: Exploration | undefined;
  /** kept across steps */
  connectionSort: ConnectionSort;
  /** connection rows whose issue lists are open (keys from connectionIssuesKey) */
  openIssueLists: Set<string>;
  /** lay out every arrow even in a dense view; a reader preference, kept across levels */
  showAllArrows: boolean;
}

/**
 * Everything drawn from one layout pass; replaced as a whole so graph, layout and badges never disagree. `graph` keeps
 * every arrow, for fading and badges; the layout holds only the arrows the budget draws.
 */
interface Rendered { graph: VisibleGraph; layout: DiagramLayout; badges: Map<ElementId, Map<IssueKind, number>>; view: ViewProjection; }

function readReportData(): ReportData {
  const source = document.getElementById('report-data')?.textContent;
  if (!source) throw new Error('Report data is missing from this file.');
  return JSON.parse(source) as ReportData;
}


class ViewerApp {
  private readonly index: ReportIndex;
  private readonly state: ViewState;
  private readonly deadElements: ReadonlySet<ElementId>;
  private readonly layoutEngine = createLayoutEngine();
  private readonly diagramLayer = svg('g', { class: 'viewport' });
  private readonly svgRoot = svg('svg', {
    class: 'diagram', tabindex: 0, role: 'group', 'aria-roledescription': 'diagram',
    'aria-label': 'Codebase diagram. Tab through boxes and arrows; Enter selects, Space opens or closes a box; +, - and 0 zoom; Z zooms to the selected box; / finds a box by name; arrow keys pan; Escape clears.',
  }, [markerDefinitions(), this.diagramLayer]);
  private readonly status = html('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  private readonly trailHost = html('div', { class: 'trail-host' });
  /** what a deep level shows and how many arrows it leaves out; a live region, rewritten only when its text changes */
  private readonly scopeHost = html('p', { class: 'scope-line', 'aria-live': 'polite' });
  private readonly issueRelationshipIds: ReadonlySet<RelationshipId>;
  private readonly sidebarBody = html('div', { class: 'sidebar-body', id: PANEL_ID, role: 'tabpanel', 'aria-live': 'polite' });
  private readonly tabBar = html('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Panels' });
  private readonly panZoom = attachPanZoom(this.svgRoot, this.diagramLayer, { onMotion: (motion) => this.onMotion(motion) });
  private readonly finder: ItemFinder;
  private readonly findInput = html('input', {
    class: 'find-input', type: 'search', placeholder: 'Find a box…', 'aria-label': 'Find a box by name',
    role: 'combobox', 'aria-autocomplete': 'list', 'aria-controls': FIND_LIST_ID, 'aria-expanded': 'false', autocomplete: 'off',
  }) as HTMLInputElement;
  private readonly findList = html('ul', { class: 'find-results', id: FIND_LIST_ID, role: 'listbox', 'aria-label': 'Matching boxes' });
  private findMatches: FindMatch[] = [];
  private findActive = -1;
  /** the zoom the view last settled at, and the detail each drawn box shows at it */
  private scale = 1;
  private detail: Map<ElementId, DetailLevel> | undefined;
  private readonly externalToggle = this.toggleButton('Show outside code', 'Draw libraries, external systems such as WordPress, and other code outside the repository', () => this.setShowExternal(!this.state.showExternal));
  private readonly levelButtons = new Map<ViewLevel, HTMLElement>();
  private readonly interfacesToggle = this.toggleButton('Show interfaces', 'Draw interfaces and the arrows to them; class details list them either way', () => this.setShowInterfaces(!this.state.showInterfaces));
  private rendered: Rendered | undefined;
  /** shown in the status line after the next draw, e.g. why focus ended */
  private notice: string | undefined;
  private appRoot: HTMLElement | undefined;
  private renderRequest = 0;
  private pendingView: ViewRequest | undefined;

  constructor(index: ReportIndex) {
    this.index = index;
    this.deadElements = new Set(index.data.issues.flatMap((issue) => (issue.kind === 'dead-code' ? [issue.elementId] : [])));
    this.issueRelationshipIds = new Set(index.data.issues.flatMap(involvedRelationshipIds));
    this.finder = createItemFinder(index);
    const level = initialLevel(index);
    this.state = {
      level, expanded: expansionForLevel(index, level), showExternal: showsOutsideCode(level), showInterfaces: false,
      selection: undefined, focusedIssue: undefined, tab: index.data.issues.length > 0 ? 'issues' : 'legend',
      exploration: undefined, connectionSort: 'count', openIssueLists: new Set(), showAllArrows: false,
    };
  }

  mount(root: HTMLElement): void {
    this.svgRoot.addEventListener('click', () => this.clearAll());
    this.svgRoot.addEventListener('keydown', (event) => this.onDiagramKey(event));
    /** On the document, so the keys keep working when a step re-renders the control that had keyboard focus */
    document.addEventListener('keydown', (event) => this.onExplorationKey(event));
    document.addEventListener('keydown', (event) => this.onFindShortcut(event));
    this.findInput.addEventListener('input', () => this.onFindInput(this.findInput.value));
    this.findInput.addEventListener('keydown', (event) => this.onFindKey(event));
    this.findInput.addEventListener('blur', () => this.closeFind());
    this.appRoot = root;
    root.replaceChildren(
      this.header(),
      html('main', { class: 'workspace' }, [
        html('div', { class: 'canvas' }, [this.trailHost, this.scopeHost, this.svgRoot, this.status]),
        html('aside', { class: 'sidebar' }, [this.tabBar, this.sidebarBody]),
      ]),
    );
    this.renderSidebar();
    this.markLevel();
    void this.refresh({ fit: true });
  }

  /** C4 levels: Context → Containers → Components → Code; each opens the boxes that level is about */
  private levelSwitcher(): HTMLElement {
    const buttons = VIEW_LEVELS.map(({ level, label, description }) => {
      const button = html('button', { class: 'action level', type: 'button', title: description, 'aria-pressed': 'false' }, [label]);
      button.addEventListener('click', () => this.setLevel(level));
      this.levelButtons.set(level, button);
      return button;
    });
    return html('span', { class: 'levels', role: 'group', 'aria-label': 'Zoom level' }, buttons);
  }

  /** Leaves focus first; the deep levels open the container and module around the selected box, if there is one */
  private setLevel(level: ViewLevel): void {
    this.endFocus();
    this.state.level = level;
    this.state.expanded = expansionForLevel(this.index, level, this.selectedElementId());
    this.state.showExternal = showsOutsideCode(level);
    this.externalToggle.setAttribute('aria-pressed', String(this.state.showExternal));
    this.markLevel();
    const openModule = [...this.state.expanded].find((id) => this.index.element(id)?.kind === 'module');
    if (openModule && this.startLargeModule(openModule)) return;
    void this.refresh(level === 'code' && openModule ? { fit: false, zoomTo: openModule } : { fit: true });
  }

  /**
   * At the code level a module too large to draw opens one file at a time, starting at its most-connected file;
   * leaving focus shows the whole module. True when focus started.
   */
  private startLargeModule(moduleId: ElementId): boolean {
    const start = this.state.level === 'code' ? largeModuleStart(this.index, moduleId) : undefined;
    if (!start) return false;
    const files = this.index.children(moduleId).filter((child) => child.kind === 'file').length;
    this.notice = `${this.index.element(moduleId)?.name ?? moduleId} has ${files} files, so it opens one at a time; Esc shows the whole module.`;
    this.focusOn(start);
    return true;
  }

  private markLevel(): void {
    for (const [level, button] of this.levelButtons) button.setAttribute('aria-pressed', String(level === this.state.level));
    this.externalToggle.setAttribute('aria-pressed', String(this.state.showExternal));
  }

  private header(): HTMLElement {
    const { data } = this.index;
    const count = (kind: string) => data.elements.filter((element) => element.kind === kind).length;
    /** Without coverage there are no CRAP scores, and "0 change risks" would wrongly read as "all tested";
     *  without history, "0 hidden couplings" would wrongly read as "none" */
    const chips = ISSUE_STYLES.filter((style) => (style.kind !== 'change-risk' || data.run.coverage) && (style.kind !== 'hidden-coupling' || data.run.history)).map((style) => {
      const total = data.issues.filter((issue) => issue.kind === style.kind).length;
      return html('span', { class: `chip badge-${style.kind}`, title: style.plural }, [`${style.icon} ${total} ${style.plural.toLowerCase()}`]);
    });
    return html('header', { class: 'topbar' }, [
      html('h1', {}, ['Application Viewer']),
      html('span', { class: 'summary' }, [`${count('container')} containers · ${count('module')} modules · ${count('file')} files · ${count('class')} classes · ${count('function')} functions`]),
      html('span', { class: 'chips' }, chips),
      ...(data.run.coverage ? [html('span', { class: 'coverage-note', title: data.run.coverage.map((source) => source.path).join(', ') }, [
        `tests run ${oldestCoverageDate(data.run.coverage)}`,
      ])] : []),
      this.levelSwitcher(),
      html('span', { class: 'toolbar' }, [
        html('span', { class: 'find' }, [this.findInput, this.findList]),
        this.toolbarButton('Zoom in', '+', () => this.panZoom.zoomBy(ZOOM_STEP)),
        this.toolbarButton('Zoom out', '−', () => this.panZoom.zoomBy(1 / ZOOM_STEP)),
        this.toolbarButton('Fit to screen', 'Fit to screen', () => this.fit()),
        this.toolbarButton('Collapse all', 'Collapse all', () => this.collapseAll()),
        this.externalToggle,
        this.interfacesToggle,
      ]),
    ]);
  }

  private toolbarButton(label: string, text: string, onClick: () => void): HTMLElement {
    const button = html('button', { class: 'action', type: 'button', 'aria-label': label, title: label }, [text]);
    button.addEventListener('click', onClick);
    return button;
  }

  /** A toggle button: its name stays fixed and aria-pressed carries the on/off state */
  private toggleButton(label: string, title: string, onClick: () => void): HTMLElement {
    const button = this.toolbarButton(label, label, onClick);
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('title', title);
    return button;
  }

  private readonly panelHandlers: PanelHandlers = {
    revealElement: (id) => this.revealElement(id),
    focusIssue: (issue) => this.focusIssue(issue),
    clearIssueFocus: () => this.clearIssueFocus(),
    toggle: (id) => this.toggle(id),
    focusOn: (id) => this.focusOn(id),
    zoomTo: (id) => this.zoomTo(id),
    step: (id) => this.step(id),
    jumpTo: (position) => this.moveAlong((trail) => jumpTo(trail, position)),
    back: () => this.moveAlong(stepBack),
    leaveFocus: () => this.leaveFocus(),
    sortConnections: (by) => { this.state.connectionSort = by; this.renderSidebar(); },
    toggleConnectionIssues: (key) => {
      if (!this.state.openIssueLists.delete(key)) this.state.openIssueLists.add(key);
      this.renderSidebar();
    },
  };

  /** True when handled; the diagram's own keys run only otherwise */
  private onExplorationKey(event: KeyboardEvent): boolean {
    if (event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement) return false;
    const selected = this.selectedElementId();
    const key = explorationKey(event, this.state.exploration !== undefined, selected !== undefined);
    if (!key) return false;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'focus') this.focusOn(selected!);
    else if (key === 'back') this.moveAlong(stepBack);
    else this.leaveFocus();
    return true;
  }

  private onDiagramKey(event: KeyboardEvent): void {
    if (this.onExplorationKey(event)) return;
    const actions: Record<string, () => void> = {
      '+': () => this.panZoom.zoomBy(ZOOM_STEP),
      '=': () => this.panZoom.zoomBy(ZOOM_STEP),
      '-': () => this.panZoom.zoomBy(1 / ZOOM_STEP),
      '0': () => this.fit(),
      z: () => this.zoomToSelected(),
      Z: () => this.zoomToSelected(),
      ArrowLeft: () => this.panZoom.panBy(PAN_STEP, 0),
      ArrowRight: () => this.panZoom.panBy(-PAN_STEP, 0),
      ArrowUp: () => this.panZoom.panBy(0, PAN_STEP),
      ArrowDown: () => this.panZoom.panBy(0, -PAN_STEP),
      Escape: () => this.clearAll(),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  private fit(): void {
    if (this.rendered) this.panZoom.fit(this.rendered.layout.width, this.rendered.layout.height);
  }

  /** Small text is skipped while the view moves; once it settles, each box gets the detail its new size allows */
  private onMotion(motion: ViewMotion): void {
    this.svgRoot.classList.toggle(MOVING_CLASS, motion.phase === 'moving');
    if (motion.phase === 'settled') {
      this.scale = motion.scale;
      this.applyDetail();
    }
  }

  /** Only boxes whose detail changed are touched; after a redraw (`detail` cleared) every box is */
  private applyDetail(): void {
    if (!this.rendered) return;
    const next = detailLevels(this.rendered.layout, this.scale);
    applyDetailLevels(this.diagramLayer, detailChanges(this.detail, next), this.scale);
    this.detail = next;
  }

  /** The selected box (or the one it is drawn in), moved to at a readable size */
  private zoomToSelected(): void {
    const id = this.selectedElementId();
    if (id) this.zoomTo(id);
  }

  private zoomTo(id: ElementId): void {
    const box = this.rendered && laidOutBoxOf(this.rendered.layout, this.index, id);
    if (box) this.panZoom.showRegion(box, { animate: true });
  }

  /** "/" anywhere outside a text field goes to the find box */
  private onFindShortcut(event: KeyboardEvent): void {
    if (event.key !== '/' || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return;
    event.preventDefault();
    this.findInput.focus();
    this.findInput.select();
  }

  private onFindInput(query: string): void {
    this.findMatches = this.finder.find(query, FIND_LIMIT);
    this.findActive = this.findMatches.length > 0 ? 0 : -1;
    this.status.textContent = query.trim() !== '' && this.findMatches.length === 0 ? `No box named “${query.trim()}”.` : '';
    this.renderFindList();
  }

  /** Combobox keys: arrows move through the matches, Enter goes to one, Escape closes the list */
  private onFindKey(event: KeyboardEvent): void {
    const count = this.findMatches.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (count === 0) return;
      event.preventDefault();
      this.findActive = (this.findActive + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
      this.renderFindList();
    } else if (event.key === 'Enter') {
      const match = this.findMatches[Math.max(this.findActive, 0)];
      if (!match) return;
      event.preventDefault();
      this.goTo(match);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.closeFind();
    }
  }

  private closeFind(): void {
    this.findMatches = [];
    this.findActive = -1;
    this.renderFindList();
  }

  private renderFindList(): void {
    const options = this.findMatches.map((match, position) => {
      const option = html('li', {
        id: `find-option-${position}`, role: 'option', class: position === this.findActive ? 'find-option is-active' : 'find-option',
        'aria-selected': String(position === this.findActive), title: match.path ? `${match.path} › ${match.name}` : match.name,
      }, [
        html('span', { class: 'find-name' }, [match.name]),
        html('span', { class: 'find-meta' }, [match.path ? `${match.kind} · ${match.path}` : match.kind]),
      ]);
      // mousedown, not click: the input's blur would close the list before a click lands
      option.addEventListener('mousedown', (event) => { event.preventDefault(); this.goTo(match); });
      return option;
    });
    this.findList.replaceChildren(...options);
    this.findInput.setAttribute('aria-expanded', String(options.length > 0));
    if (this.findActive >= 0) this.findInput.setAttribute('aria-activedescendant', `find-option-${this.findActive}`);
    else this.findInput.removeAttribute('aria-activedescendant');
  }

  /**
   * Opens the level that draws the match, if the current one is shallower, then the boxes around it, and moves to it.
   * A match inside a module too large to draw whole is shown the way that module opens anyway: focused on, with its
   * neighbours.
   */
  private goTo(match: FindMatch): void {
    this.closeFind();
    const target = match.target;
    if (!this.index.element(target)) return;
    this.endFocus();
    const module = this.index.ancestorsOrSelf(target).slice(1).find((id) => this.index.element(id)?.kind === 'module');
    const moduleWasOpen = module !== undefined && this.state.expanded.has(module);
    const needed = levelShowing(this.index, target);
    if (levelDepth(needed) > levelDepth(this.state.level)) {
      this.state.level = needed;
      this.state.expanded = expansionForLevel(this.index, needed, target);
      this.state.showExternal = showsOutsideCode(needed);
      this.markLevel();
    }
    if (this.state.level === 'code' && module && !moduleWasOpen && largeModuleStart(this.index, module)) {
      this.notice = `${this.index.element(module)?.name ?? module} is too large to draw whole, so ${match.name} is shown with its neighbours; Esc shows the whole module.`;
      return this.focusOn(target);
    }
    this.revealElement(target, { fit: false, zoomTo: target, animate: true });
  }

  /** Nothing opens or closes while focusing: going inside a box is a step. At the deep levels opening one closes its rival */
  private toggle(id: ElementId): void {
    if (this.state.exploration) return;
    if (this.state.expanded.has(id)) this.state.expanded.delete(id);
    else {
      this.state.expanded = openClosingOthers(this.index, this.state.level, this.state.expanded, [id]);
      if (this.startLargeModule(id)) return;
    }
    void this.refresh({ fit: false });
  }

  /** Lays the hidden arrows out too, or goes back to the budget; the layout changes, so the view refits */
  private setShowAllArrows(show: boolean): void {
    this.state.showAllArrows = show;
    void this.refresh({ fit: true });
  }

  /** Hiding external code is display-only: the issues and the details panel are the same either way */
  private setShowExternal(show: boolean): void {
    this.state.showExternal = show;
    this.externalToggle.setAttribute('aria-pressed', String(show));
    this.endFocusIfHidden('Show outside code');
    void this.refresh({ fit: true });
  }

  /** Hiding interfaces is display-only too */
  private setShowInterfaces(show: boolean): void {
    this.state.showInterfaces = show;
    this.interfacesToggle.setAttribute('aria-pressed', String(show));
    this.endFocusIfHidden('Show interfaces');
    void this.refresh({ fit: true });
  }

  /** Jumping to something hidden (outside the repo, or an interface) turns it on, so the jump has somewhere to land */
  private showHiddenFor(ids: readonly ElementId[]): void {
    if (!this.state.showExternal && ids.some((id) => isExternal(this.index, id))) {
      this.state.showExternal = true;
      this.externalToggle.setAttribute('aria-pressed', 'true');
    }
    if (!this.state.showInterfaces && ids.some((id) => isInInterface(this.index, id))) {
      this.state.showInterfaces = true;
      this.interfacesToggle.setAttribute('aria-pressed', 'true');
    }
  }

  private visibility(): VisibilityOptions {
    return { showExternal: this.state.showExternal, showInterfaces: this.state.showInterfaces };
  }

  private collapseAll(): void {
    this.endFocus();
    this.state.expanded.clear();
    this.state.selection = undefined;
    this.state.focusedIssue = undefined;
    void this.refresh({ fit: true });
  }

  private clearAll(): void {
    const hadFocus = this.state.focusedIssue !== undefined;
    this.state.focusedIssue = undefined;
    this.select(undefined);
    if (hadFocus) this.renderDiagramOnly();
  }

  private clearIssueFocus(): void {
    this.state.focusedIssue = undefined;
    this.renderDiagramOnly();
    this.renderSidebar();
  }

  /** Selection only restyles what is already drawn, so the focused box and any double-click in progress survive */
  private select(selection: Selection): void {
    this.state.selection = selection;
    if (selection) this.state.tab = 'details';
    this.applySelection();
    this.renderSidebar();
  }

  /** While focusing, a link to another box is a step to it */
  private revealElement(id: ElementId, view: ViewRequest = { fit: false, centerOn: id }): void {
    if (this.state.exploration) return this.step(id);
    this.showHiddenFor([id]);
    this.state.expanded = openClosingOthers(this.index, this.state.level, this.state.expanded, this.index.ancestorsOrSelf(id).slice(1));
    this.state.selection = { kind: 'element', id };
    this.state.tab = 'details';
    void this.refresh(view);
  }

  private focusIssue(issue: Issue): void {
    this.endFocus();
    this.showHiddenFor(involvedElementIds(issue, this.index));
    this.state.expanded = openClosingOthers(this.index, this.state.level, this.state.expanded, containersToOpen(issue, this.index));
    this.state.focusedIssue = issue;
    const first = involvedElementIds(issue, this.index)[0];
    void this.refresh({ fit: false, ...(first && { centerOn: first }) });
  }

  private selectedElementId(): ElementId | undefined {
    return this.state.selection?.kind === 'element' ? this.state.selection.id : undefined;
  }

  private focusOn(id: ElementId): void {
    this.explore(stepTowards(this.index, this.state.exploration, this.state.expanded, id, id));
  }

  /** From the full diagram, the trail starts at the selected box, so Back returns to it */
  private step(id: ElementId): void {
    this.explore(stepTowards(this.index, this.state.exploration, this.state.expanded, this.selectedElementId() ?? id, id));
  }

  private moveAlong(move: (trail: Trail) => Trail): void {
    const { exploration } = this.state;
    if (exploration) this.explore(withTrail(exploration, move(exploration.trail)));
  }

  /** Enter, step, back and jump all land here: the current box is selected and drawn with its neighbours */
  private explore(exploration: Exploration): void {
    if (exploration === this.state.exploration) return;
    const current = currentStep(exploration.trail);
    this.showHiddenFor([current]);
    this.state.exploration = exploration;
    this.state.selection = { kind: 'element', id: current };
    this.state.focusedIssue = undefined;
    this.state.tab = 'details';
    void this.refresh({ fit: true });
  }

  /** Back to the full diagram as it was, with the last focused box opened into view, selected and centred */
  private leaveFocus(): void {
    const { exploration } = this.state;
    if (!exploration) return;
    this.endFocus();
    this.revealElement(leave(exploration).reveal);
  }

  /** Drops the trail and opens again the boxes open before focus; the caller redraws */
  private endFocus(): void {
    const { exploration } = this.state;
    if (!exploration) return;
    this.state.exploration = undefined;
    this.state.expanded = leave(exploration).expanded;
  }

  /** A toggle that hides the focused box itself ends focus rather than leave an empty picture */
  private endFocusIfHidden(toggle: string): void {
    const { exploration } = this.state;
    if (!exploration || !hidesFocus(this.index, exploration, this.visibility())) return;
    const name = this.index.element(currentStep(exploration.trail))?.name;
    this.endFocus();
    this.notice = `Left focus: ${name} is hidden while ${toggle} is off.`;
  }

  /**
   * A step re-renders the control that started it (a Connections row, a breadcrumb), which drops keyboard focus to
   * the page. It goes to the current breadcrumb while focusing, or to the diagram after leaving.
   */
  private keepKeyboardFocus(wasInApp: boolean): void {
    if (!wasInApp || (document.activeElement && document.activeElement !== document.body)) return;
    const crumb = this.trailHost.querySelector<HTMLElement>('[aria-current="step"]');
    (crumb ?? this.svgRoot).focus({ preventScroll: true });
  }

  /** "Focused on Cart — uses 2, used by 3 · step 2 of 4" */
  private announceFocus(trail: Trail, notice: string | undefined): void {
    const current = currentStep(trail);
    const { uses, usedBy } = connectionsOf(this.index, current, this.visibility());
    const shown = (list: typeof uses) => list.filter((connection) => !connection.hidden).length;
    this.status.textContent = `${notice ? `${notice} ` : ''}Focused on ${this.index.element(current)?.name ?? current} — uses ${shown(uses)}, used by ${shown(usedBy)} · step ${trail.position + 1} of ${trail.steps.length}`;
  }

  private renderTrail(): void {
    const { exploration } = this.state;
    withFocusPreserved(this.trailHost, () => {
      this.trailHost.replaceChildren(...(exploration ? [trailBar(exploration.trail, this.index, this.panelHandlers)] : []));
    });
  }

  /** Only the latest request draws; older ones still contribute their fit/center intent */
  private async refresh(request: ViewRequest): Promise<void> {
    const requestNumber = ++this.renderRequest;
    this.pendingView = mergeViewRequests(this.pendingView, request);
    try {
      const trail = this.state.exploration?.trail;
      const graph = trail ? focusGraph(this.index, currentStep(trail), this.visibility()) : buildVisibleGraph(this.index, this.state.expanded, this.visibility());
      const badges = issueBadges(graph, this.index.data.issues, this.index);
      const view: ViewProjection = trail
        ? { laidOut: graph, budget: { drawn: graph.edges, hidden: [] }, leftOut: 0 }
        : projectView(graph, this.issueRelationshipIds, this.openModuleTest(), this.state.showAllArrows);
      const layout = await this.layoutEngine.layout(view.laidOut, (id) => badges.get(id)?.size ?? 0, this.aspectRatio());
      if (requestNumber !== this.renderRequest) return;
      this.rendered = { graph, layout, badges, view };
      this.state.selection = reconcileSelection(this.state.selection, graph);
      const wasInApp = this.appRoot?.contains(document.activeElement) ?? false;
      const notice = this.notice;
      this.notice = undefined;
      this.status.textContent = notice ?? '';
      if (trail) this.announceFocus(trail, notice);
      this.renderDiagramOnly();
      this.renderSidebar();
      this.renderTrail();
      this.renderScope();
      this.keepKeyboardFocus(wasInApp);
      this.applyView(this.pendingView, graph, layout);
      this.pendingView = undefined;
    } catch (error) {
      if (requestNumber !== this.renderRequest) return;
      this.status.textContent = `The diagram could not be laid out: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private aspectRatio(): number {
    const { width, height } = this.svgRoot.getBoundingClientRect();
    return width > 0 && height > 0 ? width / height : DEFAULT_ASPECT_RATIO;
  }

  private applyView(view: ViewRequest, graph: VisibleGraph, layout: DiagramLayout): void {
    if (view.fit) this.panZoom.fit(layout.width, layout.height);
    const region = view.zoomTo && laidOutBoxOf(layout, this.index, view.zoomTo);
    if (region) this.panZoom.showRegion(region, { animate: view.animate ?? false });
    const target = view.centerOn && findPositioned(layout.nodes, graph.boxOf(view.centerOn));
    if (target) this.panZoom.centerOn(target.x + target.width / 2, target.y + target.height / 2);
  }

  private renderDiagramOnly(): void {
    if (!this.rendered) return;
    const { graph, layout, badges } = this.rendered;
    withFocusPreserved(this.svgRoot, () => {
      renderDiagram(this.diagramLayer, layout, this.decorations(graph, badges), this.diagramHandlers());
      this.detail = undefined;
      this.applyDetail();
      this.applySelection();
    });
  }

  /**
   * At the code level the open module is what the view is about: arrows that don't touch it repeat the component
   * level, and boxes they alone connect only widen the picture. Undefined at other levels or with no module open.
   */
  private openModuleTest(): ((id: ElementId) => boolean) | undefined {
    const openModules = this.state.level === 'code' ? [...this.state.expanded].filter((id) => this.index.element(id)?.kind === 'module') : [];
    if (openModules.length === 0) return undefined;
    return (id) => this.index.ancestorsOrSelf(id).some((ancestor) => openModules.includes(ancestor));
  }

  private diagramHandlers(): DiagramHandlers {
    return {
      selectElement: (id) => this.onBoxChosen(id),
      toggle: (id) => this.toggle(id),
      selectEdge: (edge) => this.select({ kind: 'edge', edge }),
      focused: (bounds) => this.panZoom.ensureVisible(bounds),
    };
  }

  /**
   * "Showing … · 38 of 157 connections" with Show all / Show fewer, while the budget has something to hide; nothing while
   * focusing, where the trail bar says where the reader is
   */
  private renderScope(): void {
    const { view: { budget, leftOut }, graph } = this.rendered!;
    const total = graph.edges.length;
    const showAll = this.state.showAllArrows;
    const counts = budget.hidden.length > 0 || leftOut > 0 ? { drawn: showAll ? total : budget.drawn.length, total, leftOut: showAll ? 0 : leftOut } : undefined;
    const line = this.state.exploration ? '' : scopeLine(this.index, this.state.level, this.state.expanded, counts);
    if (this.scopeHost.dataset['line'] === line) return;
    this.scopeHost.dataset['line'] = line;
    const toggle = counts && this.toolbarButton(
      this.state.showAllArrows ? 'Show fewer connections' : 'Show all connections',
      this.state.showAllArrows ? 'Show fewer' : 'Show all',
      () => this.setShowAllArrows(!this.state.showAllArrows),
    );
    toggle?.setAttribute(FOCUS_KEY_ATTRIBUTE, 'scope:show-all');
    withFocusPreserved(this.scopeHost, () => this.scopeHost.replaceChildren(...(line ? [html('span', {}, [line]), ...(toggle ? [toggle] : [])] : [])));
  }

  private onBoxChosen(id: ElementId): void {
    const framed = (this.rendered && findPositioned(this.rendered.layout.nodes, id)?.node.framed) ?? false;
    if (isStep(this.state.exploration, id, framed)) this.step(id);
    else this.select({ kind: 'element', id });
  }

  private applySelection(): void {
    const { selection } = this.state;
    const nodeId = selection?.kind === 'element' ? this.rendered?.graph.boxOf(selection.id) : undefined;
    const neighborhood = this.rendered && neighborhoodOf(selection, this.rendered.graph, this.index);
    if (this.rendered) {
      const { graph, layout, badges, view } = this.rendered;
      const hidden = this.state.showAllArrows ? [] : view.budget.hidden;
      const revealed = straightArrows(revealedArrows(hidden, selection, this.index), layout);
      renderRevealed(this.diagramLayer, revealed, this.decorations(graph, badges), this.diagramHandlers());
    }
    applySelection(this.diagramLayer, {
      ...(nodeId && { nodeId }),
      ...(selection?.kind === 'edge' && { edgeId: selection.edge.id }),
      ...(neighborhood && { neighborhood }),
    });
  }

  private decorations(graph: VisibleGraph, badges: Map<ElementId, Map<IssueKind, number>>): DiagramDecorations {
    const { focusedIssue } = this.state;
    return {
      badges,
      focus: focusedIssue && focusOf(focusedIssue, graph, this.index),
      deadElements: this.deadElements,
      nameOf: (id) => this.index.element(id)?.qualifiedName ?? id,
    };
  }

  private renderSidebar(): void {
    const counts: Partial<Record<Tab, number>> = { issues: this.index.data.issues.length, warnings: this.index.data.diagnostics.length };
    withFocusPreserved(this.tabBar.parentElement ?? this.tabBar, () => {
      this.tabBar.replaceChildren(...TABS.map(([tab, label]) => this.tabButton(tab, counts[tab] === undefined ? label : `${label} (${counts[tab]})`)));
      this.sidebarBody.replaceChildren(this.panelFor(this.state.tab));
      this.sidebarBody.setAttribute('aria-labelledby', `tab-${this.state.tab}`);
    });
  }

  private tabButton(tab: Tab, label: string): HTMLElement {
    const selected = tab === this.state.tab;
    const button = html('button', {
      type: 'button', role: 'tab', id: `tab-${tab}`, class: selected ? 'tab is-active' : 'tab',
      'aria-selected': String(selected), 'aria-controls': PANEL_ID, tabindex: selected ? 0 : -1, [FOCUS_KEY_ATTRIBUTE]: `tab:${tab}`,
    }, [label]);
    button.addEventListener('click', () => { this.state.tab = tab; this.renderSidebar(); });
    button.addEventListener('keydown', (event) => this.onTabKey(event, tab));
    return button;
  }

  /** WAI-ARIA tabs: arrow keys move between tabs */
  private onTabKey(event: KeyboardEvent, tab: Tab): void {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const position = TABS.findIndex(([candidate]) => candidate === tab);
    this.state.tab = TABS[(position + step + TABS.length) % TABS.length]![0];
    this.renderSidebar();
    document.getElementById(`tab-${this.state.tab}`)?.focus();
  }

  private panelFor(tab: Tab): HTMLElement {
    if (tab === 'issues') return issuesPanel(this.index.data.issues, this.index.data.unmatchedNames, this.state.focusedIssue, this.panelHandlers);
    if (tab === 'warnings') return warningsPanel(this.index);
    if (tab === 'legend') return legendPanel();
    const { selection } = this.state;
    const element = selection?.kind === 'element' ? this.index.element(selection.id) : undefined;
    const trail = this.state.exploration?.trail;
    return detailsPanel(selection, this.index, {
      expandable: !trail && element !== undefined && isExpandable(this.index, element, this.visibility()),
      expanded: element !== undefined && this.state.expanded.has(element.id),
      connections: element && connectionsOf(this.index, element.id, this.visibility()),
      sort: this.state.connectionSort,
      openIssueLists: this.state.openIssueLists,
      focused: trail !== undefined && element !== undefined && currentStep(trail) === element.id,
    }, this.panelHandlers);
  }
}

/**
 * Re-renders replace DOM nodes, which would throw keyboard focus back to the page. The focused element's key is
 * remembered and the element with the same key is focused again afterwards.
 */
function withFocusPreserved(container: Element, rerender: () => void): void {
  const active = document.activeElement;
  const key = active && container.contains(active) ? active.getAttribute(FOCUS_KEY_ATTRIBUTE) : null;
  rerender();
  if (!key) return;
  const replacement = container.querySelector<HTMLElement | SVGElement>(`[${FOCUS_KEY_ATTRIBUTE}="${CSS.escape(key)}"]`);
  replacement?.focus({ preventScroll: true });
}

function focusOf(issue: Issue, graph: VisibleGraph, index: ReportIndex): { kind: IssueKind; elements: Set<ElementId>; edges: Set<string> } {
  const involved = involvedElementIds(issue, index);
  const elements = new Set([...involved, ...involved.map(graph.boxOf).filter((id): id is ElementId => id !== undefined)]);
  const relationshipIds = new Set(involvedRelationshipIds(issue));
  const edges = new Set(graph.edges.filter((edge) => edge.relationshipIds.some((id) => relationshipIds.has(id))).map((edge) => edge.id));
  return { kind: issue.kind, elements, edges };
}

/** The oldest of the coverage files, since that one limits how current the CRAP scores are */
function oldestCoverageDate(sources: readonly { generatedAt: string }[]): string {
  return sources.map((source) => source.generatedAt.slice(0, 10)).sort()[0]!;
}

/** The element's own box, or the closest box around it that was laid out (a view may leave unconnected boxes out) */
function laidOutBoxOf(layout: DiagramLayout, index: ReportIndex, id: ElementId): PositionedNode | undefined {
  for (const candidate of index.ancestorsOrSelf(id)) {
    const box = findPositioned(layout.nodes, candidate);
    if (box) return box;
  }
  return undefined;
}

function levelDepth(level: ViewLevel): number {
  return VIEW_LEVELS.findIndex((candidate) => candidate.level === level);
}

function findPositioned(nodes: readonly PositionedNode[], id: ElementId | undefined): PositionedNode | undefined {
  for (const node of nodes) {
    if (node.node.element.id === id) return node;
    const nested = findPositioned(node.children, id);
    if (nested) return nested;
  }
  return undefined;
}

function showStartupError(root: HTMLElement, error: unknown): void {
  root.replaceChildren(html('p', { class: 'startup-error', role: 'alert' }, [
    `This report could not be opened: ${error instanceof Error ? error.message : String(error)}`,
  ]));
}

const root = document.getElementById('app');
if (root) {
  try {
    new ViewerApp(createReportIndex(readReportData())).mount(root);
  } catch (error) {
    showStartupError(root, error);
  }
}
