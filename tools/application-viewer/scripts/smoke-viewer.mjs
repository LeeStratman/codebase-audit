// Browser smoke test for the built viewer: generates a report from the WordPress fixture (plus a file whose name is
// an HTML injection attempt), drives it in headless Chrome, and checks behavior that unit tests cannot reach.
// Usage: npm run build && npm run smoke        (skips with exit 0 when Chrome is not installed)
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const HOSTILE_FILE = '<img src=x onerror=alert(1)>.js';

const chrome = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
if (!chrome) {
  console.log('Smoke test skipped: no Chrome found (set CHROME_PATH to run it).');
  process.exit(0);
}

const work = await mkdtemp(path.join(tmpdir(), 'app-viewer-smoke-'));
const repo = path.join(work, 'repo');
await cp(new URL('../src/cli/test-fixtures/wp-plugin/', import.meta.url), repo, { recursive: true });
await writeFile(path.join(repo, 'blocks', 'cart', HOSTILE_FILE), 'export const x = 1;\n');
execFileSync(process.execPath, [new URL('../dist/cli/main.js', import.meta.url).pathname, repo], { stdio: 'ignore' });

const report = await readFile(path.join(repo, 'reports', 'map.html'), 'utf8');
const driven = path.join(work, 'driven.html');
await writeFile(driven, report.replace('</body>', `<script>${driver.toString()}; driver();</script></body>`));

const dom = runChrome([
  '--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(work, 'profile')}`,
  '--virtual-time-budget=80000', '--window-size=1400,900', '--dump-dom', `file://${driven}`,
]);

const verdict = dom.match(/<title>(SMOKE[^<]*)<\/title>/)?.[1] ?? 'SMOKE FAIL: driver did not finish';
console.log(verdict.replaceAll(' | ', '\n  '));
process.exit(verdict.startsWith('SMOKE PASS') ? 0 : 1);

/** Headless Chrome can exit non-zero after a successful page dump; the dumped page is what matters */
function runChrome(args) {
  try {
    return execFileSync(chrome, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (error) {
    return String(error.stdout ?? '');
  }
}

/** Runs inside the report page; reports through document.title */
function driver() {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Headless Chrome under a virtual time budget draws no frames, so requestAnimationFrame never fires; a 16 ms timer
  // stands in, which still exercises the viewer's one-write-per-frame batching
  window.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16);
  window.cancelAnimationFrame = (handle) => clearTimeout(handle);
  const box = (prefix) => [...document.querySelectorAll('.node')].find((node) => node.getAttribute('aria-label').startsWith(prefix));
  const failures = [];
  let lastCheck = 'none';
  // The title is overwritten as checks run, so a driver that stalls still reports how far it got
  const check = (name, ok) => { lastCheck = name; if (!ok) failures.push(name); document.title = `SMOKE FAIL: driver stalled after "${name}" | ${failures.join(' | ')}`; };
  const levelButton = (label) => [...document.querySelectorAll('.levels button')].find((button) => button.textContent === label);
  const key = (name, options = {}) => document.querySelector('.diagram').dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...options }));
  const crumbs = () => [...document.querySelectorAll('.trail .crumb')];
  const pointer = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1, button: 0, isPrimary: true }));

  (async () => {
    await wait(1500);
    check('a file name containing HTML never becomes markup', document.querySelectorAll('img').length === 0);
    check('a WordPress plugin with people and outside systems opens at the context level',
      levelButton('Context')?.getAttribute('aria-pressed') === 'true' && Boolean(box('system Fixture Shop')) && Boolean(box('person Administrator'))
      && Boolean(box('external-system WordPress')) && !box('container'));
    check('a configured outside system that calls the plugin\'s routes is drawn at the context level', Boolean(box('external-system Shop Hub')));

    levelButton('Containers').click();
    await wait(1500);
    check('the container level shows the plugin, its scripts and the database', Boolean(box('container Fixture Shop')) && Boolean(box('container Block editor scripts')) && !box('module'));
    check('the container level button is marked', levelButton('Containers')?.getAttribute('aria-pressed') === 'true');
    check('boxes carry a C4 type and technology line', [...document.querySelectorAll('.node-stereotype')].some((text) => text.textContent === '[Container · PHP · WordPress plugin]'));
    check('the database is drawn as a cylinder', Boolean(box('container WordPress database')?.querySelector('.node-rim')));
    check('people and external systems sit beside the system', Boolean(box('person Site visitor')) && Boolean(box('external-system api.stripe.com')));
    check('the API call from the view script is an arrow between containers', [...document.querySelectorAll('.edge-count')].some((label) => label.textContent.startsWith('calls API')));

    levelButton('Components').click();
    await wait(1500);
    check('the component level opens only the container with the most files', Boolean(box('module inc,')) && !box('module blocks/cart')
      && box('container Block editor scripts')?.getAttribute('aria-expanded') === 'false');
    check('outside code is hidden at the component level', !box('library') && !box('external-system'));
    check('arrows say what they mean', [...document.querySelectorAll('.edge-count')].some((label) => /^(calls|imports|uses|hooks|creates|references)/.test(label.textContent)));
    check('the scope line names the open container', document.querySelector('.scope-line')?.textContent.startsWith('Showing Fixture Shop'));

    box('container Block editor scripts').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await wait(1500);
    check('opening another container closes the one before', Boolean(box('module blocks/cart')) && !box('module inc,'));
    const blocks = box('module blocks/cart');
    blocks.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    blocks.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await wait(1500);
    check('double-click opens a module', box('module blocks/cart').getAttribute('aria-expanded') === 'true' && Boolean(box('file blocks/cart/')));

    key('Escape');
    levelButton('Code').click();
    await wait(1500);
    check('the code level opens only the module with the most issues when nothing is selected', Boolean(box('file inc/pricing/')) && !box('file inc/rest.php') && !box('file blocks/cart/'));
    box('module inc,').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await wait(1500);
    check('opening another module closes the one before', Boolean(box('file inc/rest.php')) && !box('file inc/pricing/'));
    box('file inc/rest.php').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await wait(1500);
    check('a REST route is drawn inside the file that registers it', Boolean(box('endpoint /shop/v1/stats')));
    check('firing an event another file listens for is an arrow that says so', [...document.querySelectorAll('.edge-count')].some((label) => label.textContent.startsWith('triggers')));
    box('file inc/class-cart.php').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await wait(1500);
    check('an event nothing listens for is drawn dashed in the file that fires it', Boolean(box('event shop_cart_total')?.classList.contains('is-unregistered')));
    box('container Front-end scripts').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await wait(1500);
    box('module blocks/cart').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await wait(1500);
    box('file blocks/cart/view.js').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await wait(1500);
    check('a called route nothing registers is drawn dashed', Boolean(box('endpoint /shop/v1/wishlist')?.classList.contains('is-unregistered')));

    check('the code level leaves out containers with no arrow to the open module, and counts them', !box('container Not bundled')
      && /unconnected box(es)? left out/.test(document.querySelector('.scope-line')?.textContent ?? ''));
    const scopeButton = () => document.querySelector('.scope-line button');
    scopeButton()?.click();
    await wait(1500);
    check('Show all keeps a way back: the scope line offers Show fewer', scopeButton()?.textContent === 'Show fewer' && Boolean(box('container Not bundled')));
    scopeButton()?.click();
    await wait(1500);
    levelButton('Components').click();
    await wait(1500);
    for (const name of ['container Not bundled', 'module blocks/cart']) {
      box(name).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await wait(1500);
    }
    check('the HTML-like file name appears as plain text', [...document.querySelectorAll('.node-name')].some((text) => text.textContent === '<img src=x onerror=alert(1)>.js'));

    // The levels above Components open boxes freely (and show outside code, turned off here as the deep levels do): set up both containers side by side for the checks below
    levelButton('Containers').click();
    await wait(1500);
    for (const name of ['container Fixture Shop', 'container Block editor scripts', 'module blocks/cart']) {
      box(name).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await wait(1500);
    }
    const outside = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Show outside code');
    outside.click();
    await wait(1500);

    const inc = box('module inc,');
    inc.focus();
    inc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await wait(300);
    check('keyboard focus survives selecting a box', document.activeElement?.getAttribute('data-focus-key') === 'node:module:fixture-shop/inc');
    check('selected box is marked', document.activeElement?.classList.contains('is-selected'));

    const viewport = document.querySelector('.viewport');
    const before = viewport.getAttribute('transform');
    const container = box('module blocks/cart').querySelector('.node-frame');
    const rect = container.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.bottom - 6;
    pointer(container, 'pointerdown', x, y);
    pointer(container, 'pointermove', x + 80, y + 40);
    pointer(container, 'pointerup', x + 80, y + 40);
    await wait(100);
    check('dragging inside an open box pans the diagram', viewport.getAttribute('transform') !== before);

    const diagram = document.querySelector('.diagram');
    const transformBeforeWheel = viewport.getAttribute('transform');
    for (let i = 0; i < 5; i++) diagram.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    check('a burst of wheel events waits for the next frame instead of redrawing on each event', viewport.getAttribute('transform') === transformBeforeWheel);
    check('small text is skipped while the view moves', diagram.classList.contains('is-moving'));
    await wait(400);
    check('the view settles once the wheel stops', !diagram.classList.contains('is-moving') && viewport.getAttribute('transform') !== transformBeforeWheel);
    // Step out from a fitted view: on the way down, boxes still big enough on screen trade their header for one large label
    key('0');
    let sawGroupLabel = false;
    for (let i = 0; i < 14; i++) {
      key('-');
      sawGroupLabel ||= document.querySelectorAll('.group-labels .group-label').length > 0;
    }
    await wait(100);
    check('zoomed far out, boxes too small to read show an outline or one large label', document.querySelectorAll('.node.detail-outline').length > 0
      && document.querySelectorAll('.node.detail-full').length === 0);
    check('zooming out, the boxes that still have room get a large label', sawGroupLabel);
    key('0');
    await wait(100);
    for (let i = 0; i < 4; i++) key('+');
    await wait(100);
    check('zoomed back in, boxes show their full detail again', document.querySelectorAll('.node.detail-full').length > 0 && document.querySelectorAll('.group-labels .group-label').length === 0);

    document.getElementById('tab-issues').click();
    [...document.querySelectorAll('.issue-item')].find((item) => item.textContent.includes('templates-use-api-only')).click();
    await wait(1500);
    check('focusing an issue highlights it', document.querySelectorAll('.is-focused').length > 0);
    document.querySelector('.diagram').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(200);
    check('Escape clears the issue highlight', document.querySelectorAll('.is-focused').length === 0);

    check('arrows are keyboard-focusable', [...document.querySelectorAll('.edge')].every((edge) => edge.getAttribute('tabindex') === '0'));
    check('boxes announce whether they are open', box('module blocks/cart').getAttribute('aria-expanded') === 'true');

    box('module blocks/cart').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(300);
    check('a module lists what it uses from outside the repo', [...document.querySelectorAll('.panel-section h3')].some((heading) => heading.textContent.startsWith('Uses from outside your code')));
    const toggle = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Show outside code');
    toggle.click();
    await wait(1500);
    check('Show outside code draws external system boxes', Boolean(box('external-system WordPress')) && toggle.getAttribute('aria-pressed') === 'true');
    toggle.click();
    await wait(1500);
    check('turning it off hides them again', !box('external-system'));

    box('module inc,').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(300);
    key('f');
    await wait(1500);
    check('F focuses on the selected box and frames its neighbours', crumbs().length === 1 && !box('module inc,').classList.contains('is-framed')
      && Boolean(box('module blocks/cart')) && box('container Front-end scripts')?.classList.contains('is-framed'));
    const drawnNames = [...document.querySelectorAll('.node:not(.is-framed) .node-name')].map((text) => text.textContent).sort();
    const neighbourNames = [...new Set([...document.querySelectorAll('.connection .step')].map((row) => row.textContent))];
    check('focus draws exactly the focused box and its neighbours', JSON.stringify(drawnNames) === JSON.stringify(['inc', ...neighbourNames].sort()));
    check('each step is announced', document.querySelector('.status').textContent.startsWith('Focused on inc'));
    const firstRow = document.querySelector('.connection .step');
    const neighbour = firstRow?.textContent;
    firstRow?.focus();
    firstRow?.click();
    await wait(1500);
    check('a Connections row steps to the neighbour', crumbs().length === 2 && crumbs()[1].getAttribute('aria-current') === 'step' && crumbs()[1].textContent === neighbour);
    check('keyboard focus moves to the current breadcrumb after a step from the panel', document.activeElement === crumbs()[1]);
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    await wait(1500);
    check('Backspace goes back one step and keeps the step ahead', crumbs().length === 2 && crumbs()[0].getAttribute('aria-current') === 'step');
    key('Escape');
    await wait(1500);
    check('Escape leaves focus and selects the last focused box', crumbs().length === 0 && box('module inc,')?.classList.contains('is-selected') && Boolean(box('file blocks/cart/edit.js')));

    const outsideToggle = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Show outside code');
    outsideToggle.click();
    await wait(1500);
    (box('library') ?? box('external-system')).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(300);
    key('f');
    await wait(1500);
    const focusedOutside = crumbs().length === 1;
    outsideToggle.click();
    await wait(1500);
    check('hiding outside code while focused on it leaves focus and says why', focusedOutside && crumbs().length === 0
      && document.querySelector('.status').textContent.startsWith('Left focus:') && Boolean(box('module inc,')));
    box('module inc,').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(300);

    levelButton('Code').click();
    await wait(1500);
    check('the code level opens only around the selected box', Boolean(box('file inc/rest.php')) && !box('file blocks/cart/edit.js'));

    levelButton('Context').click();
    await wait(1500);
    check('returning to the context level closes the system again', Boolean(box('system Fixture Shop')) && !box('container'));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
    const find = document.querySelector('.find-input');
    check('/ goes to the find box', document.activeElement === find);
    find.value = 'class-price';
    find.dispatchEvent(new Event('input', { bubbles: true }));
    check('typing in the find box lists matching boxes with where they live', document.querySelectorAll('.find-option').length > 0
      && find.getAttribute('aria-expanded') === 'true' && document.querySelector('.find-option .find-meta').textContent.includes('›'));
    find.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await wait(1500);
    check('Enter in the find box switches to the level that draws the match and selects it', levelButton('Code')?.getAttribute('aria-pressed') === 'true'
      && box('file inc/pricing/class-price.php')?.classList.contains('is-selected') && document.querySelectorAll('.find-option').length === 0);
    find.value = 'no-such-box-anywhere';
    find.dispatchEvent(new Event('input', { bubbles: true }));
    check('a search with no match says so', document.querySelector('.status').textContent.startsWith('No box named'));
    find.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    key('0');
    await wait(100);
    const fitted = viewport.getAttribute('transform');
    key('z');
    await wait(600);
    check('Z moves the view to the selected box', viewport.getAttribute('transform') !== fitted);
    check('the Zoom to button is offered for a selected box', [...document.querySelectorAll('.details-actions button')].some((button) => button.textContent === 'Zoom to (Z)'));

    document.title = failures.length === 0 ? 'SMOKE PASS (all browser checks)' : `SMOKE FAIL | ${failures.join(' | ')}`;
  })().catch((error) => { document.title = `SMOKE FAIL | driver error after "${lastCheck}": ${error.message} | ${failures.join(' | ')}`; });
}
