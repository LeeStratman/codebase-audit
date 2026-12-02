// Ownership map: the production code tree of one repository as a treemap.
// Each box is a file or folder sized by its non-blank lines; colour shows how
// concentrated its ownership is (git blame of the production branch, formatting
// and bulk-import commits skipped) or how much of it former team members wrote.
// Names appear only on hover and in the file detail. Loaded before app.js and
// uses its helpers (esc, num, pct, tile) at render time.
'use strict';

const Ownership = (() => {
  const FORMER = 'Former team member';
  const state = { target: null, root: null, path: [], mode: 'risk', selected: null };

  // ---- data: a folder tree whose nodes carry summed lines per owner

  function build(files) {
    const root = { name: '', dir: true, kids: new Map(), owners: new Map(), credited: 0, imported: 0 };
    for (const [path, imported, owners] of files) {
      const parts = path.split('/');
      let node = root;
      const add = (n) => {
        n.imported += imported;
        for (const [who, k] of owners) {
          n.owners.set(who, (n.owners.get(who) || 0) + k);
          n.credited += k;
        }
      };
      add(node);
      parts.forEach((name, i) => {
        const leaf = i === parts.length - 1;
        if (!node.kids.has(name)) {
          node.kids.set(name, { name, path: parts.slice(0, i + 1).join('/'), dir: !leaf, kids: new Map(), owners: new Map(), credited: 0, imported: 0 });
        }
        node = node.kids.get(name);
        add(node);
      });
    }
    // Collapse single-child folder chains (src/ -> src/app/) so the first view isn't one box.
    const collapse = (n) => {
      for (const k of n.kids.values()) collapse(k);
      if (n.dir && n.kids.size === 1) {
        const [only] = n.kids.values();
        if (only.dir) {
          n.name = n.name ? `${n.name}/${only.name}` : only.name;
          n.path = only.path;
          n.kids = only.kids;
        }
      }
    };
    collapse(root);
    return root;
  }

  const size = (n) => n.credited + n.imported;
  const ranked = (n) => [...n.owners.entries()].sort((a, b) => b[1] - a[1]);
  const topShare = (n) => (n.credited ? ranked(n)[0][1] / n.credited : null);
  const formerShare = (n) => (n.credited ? (n.owners.get(FORMER) || 0) / n.credited : null);

  // ---- colour

  const RISK = [
    { max: 0.5, cls: 'own-shared', label: 'Shared: no one wrote half' },
    { max: 0.8, cls: 'own-mostly', label: 'Mostly one person (50–80%)' },
    { max: 0.95, cls: 'own-one', label: 'One main owner (80–95%)' },
    { max: Infinity, cls: 'own-sole', label: 'Sole owner (95%+)' },
  ];
  const FORMER_BANDS = [
    { max: 0.01, cls: 'own-shared', label: 'None by former members' },
    { max: 0.5, cls: 'own-mostly', label: 'Under half' },
    { max: 0.9, cls: 'own-one', label: 'Half or more' },
    { max: Infinity, cls: 'own-sole', label: '90%+ by former members' },
  ];

  function colourClass(n) {
    const v = state.mode === 'risk' ? topShare(n) : formerShare(n);
    if (v == null) return 'own-none';
    return (state.mode === 'risk' ? RISK : FORMER_BANDS).find((b) => v < b.max || b.max === Infinity).cls;
  }

  // ---- squarified treemap layout (Bruls, Huizing, van Wijk)

  function squarify(items, x, y, w, h) {
    const total = items.reduce((a, it) => a + it.v, 0);
    if (!total || w <= 0 || h <= 0) return [];
    const scale = (w * h) / total;
    const rest = items.map((it) => ({ ...it, a: it.v * scale }));
    const out = [];
    const worst = (row, side) => {
      const s = row.reduce((a, r) => a + r.a, 0);
      const mx = Math.max(...row.map((r) => r.a));
      const mn = Math.min(...row.map((r) => r.a));
      return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
    };
    while (rest.length) {
      const side = Math.min(w, h);
      const row = [rest.shift()];
      while (rest.length && worst([...row, rest[0]], side) <= worst(row, side)) row.push(rest.shift());
      const s = row.reduce((a, r) => a + r.a, 0);
      const thick = s / side;
      let off = 0;
      for (const r of row) {
        const len = r.a / thick;
        out.push(w >= h ? { ...r, x, y: y + off, w: thick, h: len } : { ...r, x: x + off, y, w: len, h: thick });
        off += len;
      }
      if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
    }
    return out;
  }

  // ---- rendering

  const current = () => state.path.reduce((n, name) => n.kids.get(name), state.root);
  const children = (n) => [...n.kids.values()].filter((k) => size(k) > 0).sort((a, b) => size(b) - size(a));

  function tileHtml(n, r, depth) {
    const label = n.dir ? `${n.name}/` : n.name;
    const showLabel = r.w > 46 && r.h > 16;
    const inner = n.dir && depth === 0 && r.w > 60 && r.h > 44
      ? squarify(children(n).map((k) => ({ n: k, v: size(k) })), 2, 18, r.w - 4, r.h - 20)
        .map((c) => tileHtml(c.n, c, 1)).join('')
      : '';
    const tag = depth === 0 ? 'button' : 'div';
    return `<${tag} class="own-tile ${n.dir ? 'own-dir' : ''} ${colourClass(n)}${state.selected === n.path ? ' own-sel' : ''}"
      data-path="${esc(n.path)}" data-name="${esc(n.name)}" style="left:${r.x}px;top:${r.y}px;width:${Math.max(0, r.w - 1)}px;height:${Math.max(0, r.h - 1)}px"
      ${depth === 0 ? `type="button" aria-label="${esc(`${label} ${num(size(n))} lines`)}"` : ''}>
      ${showLabel ? `<span class="own-label">${esc(label)}</span>` : ''}${inner}</${tag}>`;
  }

  function draw() {
    const box = document.getElementById('own-map');
    if (!box || !state.root) return;
    const node = current();
    const w = box.clientWidth;
    const h = box.clientHeight;
    const rects = squarify(children(node).map((k) => ({ n: k, v: size(k) })), 0, 0, w, h);
    box.innerHTML = rects.map((r) => tileHtml(r.n, r, 0)).join('') || '<p class="empty">No code files.</p>';
    const crumbs = [state.root.name ? `${state.target}/${state.root.name}` : state.target, ...state.path.map((_, i) => pathNode(i + 1).name)];
    document.getElementById('own-crumbs').innerHTML = crumbs.map((c, i) => (i < crumbs.length - 1
      ? `<a href="#" data-up="${i}">${esc(c)}</a> / ` : `<b>${esc(c)}</b>`)).join('');
    document.getElementById('own-legend').innerHTML = (state.mode === 'risk' ? RISK : FORMER_BANDS)
      .map((b) => `<span><i class="own-swatch ${b.cls}"></i>${esc(b.label)}</span>`).join('')
      + '<span><i class="own-swatch own-none"></i>Imported or generated only</span>';
    detail();
  }

  const pathNode = (depth) => state.path.slice(0, depth).reduce((n, name) => n.kids.get(name), state.root);

  function find(path) {
    const walk = (n) => {
      if (n.path === path) return n;
      for (const k of n.kids.values()) {
        if (k.path === path || path.startsWith(`${k.path}/`)) return walk(k);
      }
      return null;
    };
    return walk(state.root);
  }

  function ownersTable(n) {
    const rows = ranked(n).map(([who, k]) => [esc(who), num(k), pct(Math.round((1000 * k) / n.credited) / 10)]);
    return table(['Written by', 'Lines', 'Share'], rows, { empty: 'Nothing credited to a person.' });
  }

  function detail() {
    const el = document.getElementById('own-detail');
    const n = state.selected && find(state.selected);
    if (!n || n.dir) { el.innerHTML = '<p class="note">Click a folder to open it; click a file for who wrote it.</p>'; return; }
    el.innerHTML = `<h3 class="mono own-path">${esc(n.path)}</h3>
      <p class="note">${num(size(n))} non-blank lines${n.imported ? `, ${num(n.imported)} imported or generated (credited to no one)` : ''}.</p>
      ${ownersTable(n)}`;
  }

  function tip(e) {
    const el = document.getElementById('own-tip');
    const t = e.target.closest('.own-tile');
    if (!t) { el.hidden = true; return; }
    const n = find(t.dataset.path);
    if (!n) return;
    const top = ranked(n).slice(0, 3).map(([who, k]) => `<span>${esc(who)} · ${pct(Math.round((1000 * k) / n.credited) / 10)}</span>`).join('');
    el.innerHTML = `<b class="mono">${esc(n.dir ? `${n.path}/` : n.path)}</b><span>${num(size(n))} lines${n.imported ? ` · ${num(n.imported)} imported` : ''}</span>${top}`;
    el.hidden = false;
    const pad = 14;
    const vw = document.documentElement.clientWidth;
    const x = e.clientX + pad + el.offsetWidth > vw ? e.clientX - el.offsetWidth - pad : e.clientX + pad;
    el.style.left = `${Math.max(4, x)}px`;
    el.style.top = `${e.clientY + pad}px`;
  }

  // ---- summary tiles: how much of production sits with one person

  function summary(root) {
    let total = 0; let single = 0; let former = 0; let files = 0;
    const walk = (n) => {
      if (n.dir) { n.kids.forEach(walk); return; }
      if (!n.credited) return;
      files += 1;
      total += n.credited;
      if (topShare(n) >= 0.8) single += n.credited;
      if (formerShare(n) >= 0.5) former += n.credited;
    };
    walk(root);
    const share = (k) => (total ? Math.round((1000 * k) / total) / 10 : null);
    return { total, files, single: share(single), former: share(former) };
  }

  function section(target, pr) {
    if (!pr?.ownership?.length) return '';
    if (state.target !== target) Object.assign(state, { target, root: build(pr.ownership), path: [], selected: null });
    const s = summary(state.root);
    return `
      <section class="card wide own-card"><h2>Ownership map</h2>
        <div class="tiles">
          ${tile('Code with one main owner', pct(s.single), 'lines in files where one person wrote 80%+', s.single >= 60 ? 'warn' : '')}
          ${tile('Code mostly by former members', pct(s.former), 'lines in files where former members wrote half or more', s.former >= 30 ? 'warn' : '')}
          ${tile('Files with credited code', num(s.files), `${num(s.total)} lines credited to people`)}
        </div>
        <div class="own-bar">
          <span class="own-crumbs" id="own-crumbs"></span>
          <label class="note">Colour by
            <select id="own-mode" class="search">
              <option value="risk"${state.mode === 'risk' ? ' selected' : ''}>Single-owner risk</option>
              <option value="former"${state.mode === 'former' ? ' selected' : ''}>Former team members' code</option>
            </select></label>
        </div>
        <div id="own-map" class="own-map" role="group" aria-label="Ownership treemap"></div>
        <div class="legend" id="own-legend"></div>
        <div id="own-detail" class="own-detail"></div>
        <div id="own-tip" class="own-tip" hidden></div>
        <p class="note">Box size: non-blank lines in production. Colour: how much of the box one person wrote (git blame at the production branch; whitespace, formatting, merge and bulk-import commits skipped, moved code keeps its author). Blame credits whoever last changed a line substantively, so this shows who knows the code today, not who did the most work. Former team members are combined.</p>
      </section>`;
  }

  let resizeTimer;
  function bind() {
    const box = document.getElementById('own-map');
    if (!box) return;
    draw();
    box.addEventListener('click', (e) => {
      const t = e.target.closest('button.own-tile');
      if (!t) return;
      const inner = e.target.closest('.own-tile');
      const n = find(t.dataset.path);
      if (n.dir) {
        state.path.push(...relPath(n));
        // A click on a file inside a folder opens the folder and selects the file.
        const sub = find(inner.dataset.path);
        state.selected = sub && !sub.dir ? sub.path : null;
      } else {
        state.selected = n.path;
      }
      document.getElementById('own-tip').hidden = true;
      draw();
    });
    box.addEventListener('mousemove', tip);
    box.addEventListener('mouseleave', () => { document.getElementById('own-tip').hidden = true; });
    document.getElementById('own-crumbs').addEventListener('click', (e) => {
      const a = e.target.closest('[data-up]');
      if (!a) return;
      e.preventDefault();
      state.path = state.path.slice(0, Number(a.dataset.up));
      state.selected = null;
      draw();
    });
    document.getElementById('own-mode').addEventListener('change', (e) => { state.mode = e.target.value; draw(); });
    window.removeEventListener('resize', onResize);
    window.addEventListener('resize', onResize);
  }

  // Keys from the current folder down to node n (one, since we only open children).
  function relPath(n) {
    const cur = current();
    for (const [key, k] of cur.kids) if (k === n) return [key];
    return [];
  }

  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(draw, 120);
  }

  return { section, bind };
})();
