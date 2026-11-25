// Accessibility crawl of one live site for the audit's a11y step.
//
//   node crawl.mjs <config.json>   → JSON on stdout, progress on stderr
//
// Picks pages from the site's sitemap (a couple per top-level section, so each
// template is covered without loading hundreds of near-identical posts), then
// on each page:
//   1. axe-core on the page as loaded;
//   2. opens up to N disclosure controls (menus, accordions, modals: anything
//      with aria-expanded="false") and runs axe again, keeping what only shows
//      up in that state;
//   3. tabs through the page and notes focus that has no visible indicator,
//      focus landing on hidden elements, keyboard traps, and whether the first
//      stop is a skip link.
//
// Read-only against production: every request other than GET/HEAD is
// aborted, so nothing it clicks can submit a form or post data, and a click
// that navigates away is undone and skipped.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';

const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const MAX_PAGES = cfg.max_pages ?? 30;
const PER_SECTION = cfg.per_section ?? 2;
const TOGGLES = cfg.toggles ?? 4;
const TABS = cfg.keyboard_tabs ?? 40;
const DELAY = cfg.delay_ms ?? 500;
const TAGS = cfg.axe_tags ?? ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const SKIP_EXT = /\.(pdf|jpe?g|png|gif|svg|webp|zip|docx?|xlsx?|pptx?|mp4|mp3|xml|txt|ics)$/i;
const SKIP_PATH = /\/(wp-admin|wp-login|wp-json|feed|xmlrpc|cart|checkout|my-account|login|logout)(\/|$)|[?&](replytocom|s)=/i;

const log = (...a) => process.stderr.write(a.join(' ') + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idOf = (...parts) => createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 10);
const clip = (s, n = 200) => (s && s.length > n ? s.slice(0, n) + '…' : s || '');

// ---- choosing pages --------------------------------------------------------

async function getText(url) {
  try {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
    return r.ok ? await r.text() : null;
  } catch { return null; }
}

async function sitemapUrls(origin) {
  const robots = await getText(`${origin}/robots.txt`);
  const fromRobots = [...(robots || '').matchAll(/^sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  const queue = [...new Set([...fromRobots, `${origin}/sitemap_index.xml`, `${origin}/wp-sitemap.xml`, `${origin}/sitemap.xml`])];
  const seen = new Set(), pages = new Set();
  let fetched = 0;
  while (queue.length && fetched < 25) {
    const sm = queue.shift();
    if (seen.has(sm)) continue;
    seen.add(sm);
    const xml = await getText(sm);
    fetched++;
    if (!xml || !/<(urlset|sitemapindex)/.test(xml)) continue;
    const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
    if (/<sitemapindex/.test(xml)) queue.push(...locs);
    else locs.forEach((u) => pages.add(u));
    if (pages.size > 5000) break;
  }
  return { pages: [...pages], sitemaps: [...seen].filter((u) => !queue.includes(u)) };
}

function choosePages(starts, candidates, host) {
  const ok = (u) => {
    try {
      const x = new URL(u);
      return x.host.replace(/^www\./, '') === host && !SKIP_EXT.test(x.pathname) && !SKIP_PATH.test(x.pathname + x.search);
    } catch { return false; }
  };
  const norm = (u) => { const x = new URL(u); x.hash = ''; return x.href; };
  const chosen = new Map(starts.map((u) => [norm(u), 'configured']));
  const bySection = new Map();
  for (const u of candidates.filter(ok).map(norm)) {
    const seg = new URL(u).pathname.split('/').filter(Boolean);
    const section = seg.length ? seg[0] : '';
    if (!bySection.has(section)) bySection.set(section, []);
    bySection.get(section).push(u);
  }
  // Shallow pages first in each section (the section's landing page, then
  // the shortest children), sections in turn so every template gets a look.
  for (const list of bySection.values()) list.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length);
  for (let round = 0; round < PER_SECTION && chosen.size < MAX_PAGES; round++) {
    for (const [section, list] of bySection) {
      if (chosen.size >= MAX_PAGES) break;
      const next = list.find((u) => !chosen.has(u));
      if (next && list.filter((u) => chosen.has(u)).length <= round) chosen.set(next, `sitemap: /${section}`);
    }
  }
  return [...chosen].map(([url, via]) => ({ url, via }));
}

async function linkedPages(page, starts, host) {
  const found = new Set();
  for (const u of starts) {
    try {
      await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 });
      (await page.$$eval('a[href]', (as) => as.map((a) => a.href))).forEach((h) => found.add(h));
    } catch { /* the page scan reports it */ }
  }
  return [...found].filter((h) => { try { return new URL(h).host.replace(/^www\./, '') === host; } catch { return false; } });
}

// ---- checks on one page ----------------------------------------------------

async function axe(page) {
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return r.violations;
}

// Disclosure controls: anything declaring aria-expanded, plus buttons and
// in-page links that look like menu/nav toggles (most of these sites' menus
// don't declare their state, which is itself an issue: a screen reader can't
// tell the menu opened). A click counts as a toggle when it reveals content.
const TOGGLE_SEL = '[aria-expanded="false"], [data-toggle], [data-bs-toggle], button, [role="button"], a[href="#"], a[href^="#"]:not([href="#main"]):not([href="#content"]), a[href^="javascript:"]';
const TOGGLE_NAME = /menu|nav|hamburger|toggle|burger|expand|open|more|search|accordion/i;
const visibleCount = (page) => page.evaluate(() => [...document.querySelectorAll('a[href], button, input, p, li')]
  .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }).length);

async function openToggles(page, url) {
  const handles = await page.$$(TOGGLE_SEL);
  const out = [];
  for (const h of handles) {
    if (out.length >= TOGGLES) break;
    const info = await h.evaluate((el, nameRe) => {
      const r = el.getBoundingClientRect();
      const href = el.tagName === 'A' ? el.getAttribute('href') || '' : '';
      const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      const hint = `${name} ${el.id} ${typeof el.className === 'string' ? el.className : ''} ${el.getAttribute('data-toggle') || ''} ${el.getAttribute('data-bs-toggle') || ''}`;
      return {
        visible: r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden',
        safe: el.tagName !== 'A' || href === '' || href.startsWith('#') || href.startsWith('javascript:'),
        declared: el.hasAttribute('aria-expanded'),
        looksLike: el.hasAttribute('aria-expanded') || el.hasAttribute('data-toggle') || el.hasAttribute('data-bs-toggle') || new RegExp(nameRe, 'i').test(hint),
        name: name || el.id || (typeof el.className === 'string' ? el.className.split(' ')[0] : '') || el.tagName.toLowerCase(),
        inForm: !!el.closest('form'),
      };
    }, TOGGLE_NAME.source).catch(() => null);
    if (!info || !info.visible || !info.safe || !info.looksLike || info.inForm) continue;
    try {
      const before = await visibleCount(page);
      await h.click({ timeout: 3000 });
      await sleep(600);
      if (new URL(page.url()).pathname !== new URL(url).pathname) {
        await page.goto(url, { waitUntil: 'load', timeout: 45000 });
        continue;
      }
      if (await visibleCount(page) <= before) { await page.keyboard.press('Escape').catch(() => {}); continue; }
      const selector = await h.evaluate((el) => {
        const parts = [];
        for (let n = el, d = 0; n && n.nodeType === 1 && d < 3; d++, n = n.parentElement) {
          let p = n.tagName.toLowerCase();
          if (n.id) { parts.unshift(`${p}#${n.id}`); break; }
          if (typeof n.className === 'string' && n.className.trim()) p += '.' + n.className.trim().split(/\s+/).slice(0, 2).join('.');
          parts.unshift(p);
        }
        return parts.join(' > ');
      }).catch(() => info.name);
      out.push({ name: info.name, selector, declared: info.declared, violations: await axe(page) });
      // Close it again so the next control starts from the page's normal state.
      if (await h.getAttribute('aria-expanded').catch(() => null) === 'true') await h.click({ timeout: 3000 }).catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
      await sleep(300);
    } catch { /* not clickable (covered, detached): move on */ }
  }
  return out;
}

async function keyboardWalk(page) {
  // Start from the top of the document: no click (it could land on a link).
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  const startUrl = page.url();
  const stops = [];
  let same = 0, last = null, trap = null;
  for (let i = 0; i < TABS; i++) {
    await page.keyboard.press('Tab');
    if (page.url() !== startUrl) break;
    const s = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const sel = (() => {
        const parts = [];
        let n = el;
        for (let d = 0; n && n.nodeType === 1 && d < 4; d++, n = n.parentElement) {
          let p = n.tagName.toLowerCase();
          if (n.id) { parts.unshift(`${p}#${n.id}`); break; }
          const cls = [...n.classList].filter((c) => !/^(is-|has-|active|focus|hover|open)/.test(c)).slice(0, 2);
          if (cls.length) p += '.' + cls.join('.');
          const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
          if (same.length > 1) p += `:nth-of-type(${same.indexOf(n) + 1})`;
          parts.unshift(p);
        }
        return parts.join(' > ');
      })();
      const props = ['outlineStyle', 'outlineWidth', 'outlineColor', 'boxShadow', 'backgroundColor', 'color', 'borderTopColor', 'borderBottomColor', 'textDecorationLine', 'borderBottomWidth'];
      const pick = (cs) => props.map((p) => cs[p]).join('|');
      const focused = getComputedStyle(el);
      const outline = focused.outlineStyle !== 'none' && parseFloat(focused.outlineWidth) > 0;
      const a = pick(focused);
      el.blur();
      const b = pick(getComputedStyle(el));
      el.focus({ focusVisible: true });
      const r = el.getBoundingClientRect();
      const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('alt') || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      // Identity, not selector, decides whether focus moved.
      window.__a11yStop = window.__a11yStop || 0;
      if (!el.dataset.a11yStop) el.dataset.a11yStop = String(++window.__a11yStop);
      return {
        key: el.dataset.a11yStop,
        selector: sel, tag: el.tagName.toLowerCase(), label,
        href: el.getAttribute('href') || '',
        indicator: outline || a !== b,
        hidden: r.width < 1 || r.height < 1 || getComputedStyle(el).visibility === 'hidden' || getComputedStyle(el).opacity === '0',
      };
    }).catch(() => null);
    if (!s) { last = null; continue; }
    // Inside an iframe (a video embed) the outer page keeps reporting the
    // iframe as focused while Tab moves through the player's own controls,
    // which we can't see cross-origin. Not a trap; skip those stops.
    if (s.tag === 'iframe') {
      if (!last || last.key !== s.key) stops.push(s);
      last = s; same = 0;
      continue;
    }
    if (last && s.key === last.key) {
      if (++same >= 3) { trap = s; break; }
    } else same = 0;
    last = s;
    stops.push(s);
  }
  const first = stops[0];
  return {
    stops: stops.length,
    skip_link: !!(first && first.tag === 'a' && first.href.startsWith('#')),
    no_indicator: stops.filter((s) => !s.indicator && !s.hidden),
    hidden_focus: stops.filter((s) => s.hidden),
    trap,
  };
}

// ---- main ------------------------------------------------------------------

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.route('**/*', (route) => (['GET', 'HEAD'].includes(route.request().method()) ? route.continue() : route.abort()));
const page = await context.newPage();

const starts = cfg.start_urls;
const startHost = new URL(starts[0]).host.replace(/^www\./, '');
const sm = await sitemapUrls(new URL(starts[0]).origin);
let candidates = sm.pages;
const source = candidates.length ? 'sitemap' : 'links on the start pages';
if (!candidates.length) candidates = await linkedPages(page, starts, startHost);
const pages = choosePages(starts, candidates, startHost);
log(`${pages.length} pages from ${source} (${candidates.length} candidates)`);

const issues = new Map();
const keyboard = new Map();
const pageResults = [];
const add = (v, url, state) => {
  for (const node of v.nodes) {
    const sel = [].concat(node.target).flat().join(' ');
    const id = idOf('axe', v.id, sel);
    if (!issues.has(id)) {
      issues.set(id, {
        id, kind: 'axe', rule: v.id, impact: v.impact, help: v.help, help_url: v.helpUrl,
        wcag: v.tags.filter((t) => /^wcag\d/.test(t)), selector: sel, html: clip(node.html),
        summary: clip(node.failureSummary, 300), state, pages: [],
      });
    }
    const it = issues.get(id);
    if (!it.pages.includes(url)) it.pages.push(url);
    if (state === 'loaded') it.state = 'loaded';
  }
};
const addKey = (kind, s, url, title, impact) => {
  const id = idOf(kind, s.selector);
  if (!keyboard.has(id)) keyboard.set(id, { id, kind, rule: kind, impact, help: title, selector: s.selector, label: s.label, pages: [] });
  const it = keyboard.get(id);
  if (!it.pages.includes(url)) it.pages.push(url);
};

for (const [i, p] of pages.entries()) {
  log(`[${i + 1}/${pages.length}] ${p.url}`);
  const res = { url: p.url, via: p.via };
  try {
    const resp = await page.goto(p.url, { waitUntil: 'load', timeout: 45000 });
    res.http = resp?.status();
    await sleep(1000);
    const loaded = await axe(page);
    loaded.forEach((v) => add(v, p.url, 'loaded'));
    res.violations = loaded.reduce((n, v) => n + v.nodes.length, 0);
    const toggled = (list, layout) => {
      for (const t of list) {
        t.violations.forEach((v) => add(v, p.url, `${layout}, after opening “${t.name}”`));
        if (!t.declared) addKey('toggle-state-not-exposed', { selector: t.selector, label: t.name }, p.url,
          'A menu or toggle opens content but has no aria-expanded, so screen readers can\'t tell it opened', 'serious');
      }
      return list.map((t) => `${t.name} (${layout})`);
    };
    res.toggles_opened = toggled(await openToggles(page, p.url), 'desktop');
    await page.goto(p.url, { waitUntil: 'load', timeout: 45000 });
    await sleep(500);
    const kb = await keyboardWalk(page);
    res.keyboard = { stops: kb.stops, skip_link: kb.skip_link, no_indicator: kb.no_indicator.length, hidden_focus: kb.hidden_focus.length, trap: !!kb.trap };
    kb.no_indicator.forEach((s) => addKey('focus-not-visible', s, p.url, 'Keyboard focus has no visible indicator', 'serious'));
    kb.hidden_focus.forEach((s) => addKey('focus-on-hidden', s, p.url, 'Keyboard focus lands on an invisible element', 'moderate'));
    if (kb.trap) addKey('keyboard-trap', kb.trap, p.url, 'Tab stops moving: possible keyboard trap', 'critical');
    if (!kb.skip_link && kb.stops > 5) addKey('no-skip-link', { selector: 'body', label: '' }, p.url, 'No skip link: keyboard users tab through the whole header on every page', 'moderate');

    // Phone width: the layout (and the hamburger menu) most visitors get.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(p.url, { waitUntil: 'load', timeout: 45000 });
    await sleep(800);
    (await axe(page)).forEach((v) => add(v, p.url, 'phone layout'));
    res.toggles_opened.push(...toggled(await openToggles(page, p.url), 'phone'));
    await page.setViewportSize({ width: 1280, height: 900 });
  } catch (e) {
    res.error = clip(String(e.message || e), 200);
    await page.setViewportSize({ width: 1280, height: 900 }).catch(() => {});
  }
  pageResults.push(res);
  await sleep(DELAY);
}
await browser.close();

const all = [...issues.values(), ...keyboard.values()];
const IMPACT = { critical: 0, serious: 1, moderate: 2, minor: 3 };
all.sort((a, b) => (IMPACT[a.impact] ?? 9) - (IMPACT[b.impact] ?? 9) || b.pages.length - a.pages.length);
process.stdout.write(JSON.stringify({
  page_source: source,
  sitemaps: sm.sitemaps,
  candidates: candidates.length,
  pages: pageResults,
  issues: all,
}));
