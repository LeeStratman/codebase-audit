// Ownership map: the production code tree of one repository as a treemap.
// Each box is a file or folder sized by its non-blank lines; colour shows how
// concentrated its ownership is (git blame of the production branch, formatting
// and bulk-import commits skipped) or how much of it former team members wrote.
// Names appear only on hover and in the file detail.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { H3, Note, Section, Tiles, num, pct } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Summary } from '@/lib/store';
import { cn } from '@/lib/utils';

const FORMER = 'Former team member';

// ---- data: a folder tree whose nodes carry summed lines per owner -------------

type Node = { name: string; path: string; dir: boolean; kids: Map<string, Node>; owners: Map<string, number>; credited: number; imported: number };
type FileRow = [path: string, imported: number, owners: [string, number][]];

function build(files: FileRow[]): Node {
  const root: Node = { name: '', path: '', dir: true, kids: new Map(), owners: new Map(), credited: 0, imported: 0 };
  for (const [path, imported, owners] of files) {
    const parts = path.split('/');
    let node = root;
    const add = (n: Node) => {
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
      node = node.kids.get(name)!;
      add(node);
    });
  }
  // Collapse single-child folder chains (src/ -> src/app/) so the first view isn't one box.
  const collapse = (n: Node) => {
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

const size = (n: Node) => n.credited + n.imported;
const ranked = (n: Node) => [...n.owners.entries()].sort((a, b) => b[1] - a[1]);
const topShare = (n: Node) => (n.credited ? ranked(n)[0][1] / n.credited : null);
const formerShare = (n: Node) => (n.credited ? (n.owners.get(FORMER) || 0) / n.credited : null);
const children = (n: Node) => [...n.kids.values()].filter((k) => size(k) > 0).sort((a, b) => size(b) - size(a));
const share = (k: number, n: Node) => pct(Math.round((1000 * k) / n.credited) / 10);

// ---- colour ----------------------------------------------------------------------

type Mode = 'risk' | 'former';
const SHADE = {
  shared: 'bg-[color-mix(in_srgb,var(--good)_30%,var(--card))]',
  mostly: 'bg-[color-mix(in_srgb,var(--warn)_32%,var(--card))]',
  one: 'bg-[color-mix(in_srgb,var(--bad)_32%,var(--card))]',
  sole: 'bg-[color-mix(in_srgb,var(--bad)_62%,var(--card))]',
  none: 'bg-[color-mix(in_srgb,var(--foreground)_6%,var(--card))]',
};
type Band = { max: number; shade: keyof typeof SHADE; label: string };
const BANDS: Record<Mode, Band[]> = {
  risk: [
    { max: 0.5, shade: 'shared', label: 'Shared: no one wrote half' },
    { max: 0.8, shade: 'mostly', label: 'Mostly one person (50–80%)' },
    { max: 0.95, shade: 'one', label: 'One main owner (80–95%)' },
    { max: Infinity, shade: 'sole', label: 'Sole owner (95%+)' },
  ],
  former: [
    { max: 0.01, shade: 'shared', label: 'None by former members' },
    { max: 0.5, shade: 'mostly', label: 'Under half' },
    { max: 0.9, shade: 'one', label: 'Half or more' },
    { max: Infinity, shade: 'sole', label: '90%+ by former members' },
  ],
};

function shadeOf(n: Node, mode: Mode) {
  const v = mode === 'risk' ? topShare(n) : formerShare(n);
  if (v == null) return SHADE.none;
  return SHADE[BANDS[mode].find((b) => v < b.max || b.max === Infinity)!.shade];
}

// ---- squarified treemap layout (Bruls, Huizing, van Wijk) -------------------------

type Rect<T> = T & { x: number; y: number; w: number; h: number };
function squarify<T extends { v: number }>(items: T[], x: number, y: number, w: number, h: number): Rect<T>[] {
  const total = items.reduce((a, it) => a + it.v, 0);
  if (!total || w <= 0 || h <= 0) return [];
  const scale = (w * h) / total;
  const rest = items.map((it) => ({ ...it, a: it.v * scale }));
  const out: Rect<T>[] = [];
  const worst = (row: { a: number }[], side: number) => {
    const s = row.reduce((a, r) => a + r.a, 0);
    const mx = Math.max(...row.map((r) => r.a));
    const mn = Math.min(...row.map((r) => r.a));
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  while (rest.length) {
    const side = Math.min(w, h);
    const row = [rest.shift()!];
    while (rest.length && worst([...row, rest[0]], side) <= worst(row, side)) row.push(rest.shift()!);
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

// ---- summary tiles: how much of production sits with one person --------------------

function summary(root: Node) {
  let total = 0, single = 0, former = 0, files = 0;
  const walk = (n: Node) => {
    if (n.dir) { n.kids.forEach(walk); return; }
    if (!n.credited) return;
    files += 1;
    total += n.credited;
    if (topShare(n)! >= 0.8) single += n.credited;
    if (formerShare(n)! >= 0.5) former += n.credited;
  };
  walk(root);
  const sh = (k: number) => (total ? Math.round((1000 * k) / total) / 10 : null);
  return { total, files, single: sh(single), former: sh(former) };
}

function find(root: Node, path: string): Node | null {
  const walk = (n: Node): Node | null => {
    if (n.path === path) return n;
    for (const k of n.kids.values()) {
      if (k.path === path || path.startsWith(`${k.path}/`)) return walk(k);
    }
    return null;
  };
  return walk(root);
}

// Where you were, per repository, and the colour mode, kept across visits as before.
const saved: { target: string | null; path: string[]; selected: string | null; mode: Mode } = { target: null, path: [], selected: null, mode: 'risk' };

// ---- the map -------------------------------------------------------------------------

function Tile({ n, r, depth, mode, selected, onOpen }: {
  n: Node; r: { x: number; y: number; w: number; h: number }; depth: number; mode: Mode; selected: string | null;
  onOpen: (n: Node, inner: Node) => void;
}) {
  const label = n.dir ? `${n.name}/` : n.name;
  const inner = n.dir && depth === 0 && r.w > 60 && r.h > 44
    ? squarify(children(n).map((k) => ({ n: k, v: size(k) })), 2, 18, r.w - 4, r.h - 20) : [];
  const cls = cn(
    'absolute m-0 overflow-hidden rounded-[2px] border border-[color-mix(in_srgb,var(--foreground)_18%,transparent)] p-0 text-left text-foreground',
    n.dir && 'border-[color-mix(in_srgb,var(--foreground)_40%,transparent)]',
    shadeOf(n, mode),
    selected === n.path && 'z-[1] outline-2 -outline-offset-2 outline-foreground',
  );
  const style = { left: r.x, top: r.y, width: Math.max(0, r.w - 1), height: Math.max(0, r.h - 1) };
  const body = (
    <>
      {r.w > 46 && r.h > 16 && (
        <span className={cn('pointer-events-none absolute top-px right-0.5 left-1 truncate text-fine leading-[15px]', n.dir && 'font-semibold')}>{label}</span>
      )}
      {inner.map((c) => <Tile key={c.n.path} n={c.n} r={c} depth={1} mode={mode} selected={selected} onOpen={onOpen} />)}
    </>
  );
  if (depth > 0) return <div data-path={n.path} className={cls} style={style}>{body}</div>;
  return (
    <button
      type="button"
      data-path={n.path}
      aria-label={`${label} ${num(size(n))} lines`}
      className={cn(cls, 'cursor-pointer hover:z-[1] hover:outline-2 hover:-outline-offset-2 hover:outline-link focus-visible:z-[1] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-link')}
      style={style}
      onClick={(e) => {
        const innerPath = (e.target as HTMLElement).closest<HTMLElement>('[data-path]')?.dataset.path;
        onOpen(n, (innerPath && n.dir ? find(n, innerPath) : null) || n);
      }}
    >
      {body}
    </button>
  );
}

function OwnersTable({ n }: { n: Node }) {
  return <SimpleTable headers={['Written by', 'Lines', 'Share']} rows={ranked(n).map(([who, k]) => [who, num(k), share(k, n)])} empty="Nothing credited to a person." />;
}

export function OwnershipMap({ target, pr }: { target: string; pr: Summary }) {
  const root = useMemo(() => (pr?.ownership?.length ? build(pr.ownership) : null), [pr]);
  if (saved.target !== target) Object.assign(saved, { target, path: [], selected: null });
  const [path, setPath] = useState<string[]>(saved.path);
  const [selected, setSelected] = useState<string | null>(saved.selected);
  const [mode, setMode] = useState<Mode>(saved.mode);
  const [size2, setSize] = useState({ w: 0, h: 0 });
  const [tip, setTip] = useState<{ n: Node; x: number; y: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [root]);

  if (!root) return null;
  Object.assign(saved, { path, selected, mode });
  const node = path.reduce((n, name) => n.kids.get(name)!, root);
  const s = summary(root);
  const rects = squarify(children(node).map((k) => ({ n: k, v: size(k) })), 0, 0, size2.w, size2.h);
  const pathNode = (depth: number) => path.slice(0, depth).reduce((n, name) => n.kids.get(name)!, root);
  const crumbs = [root.name ? `${target}/${root.name}` : target, ...path.map((_, i) => pathNode(i + 1).name)];
  const sel = selected ? find(root, selected) : null;

  const open = (n: Node, inner: Node) => {
    if (n.dir) {
      const key = [...node.kids].find(([, k]) => k === n)?.[0];
      setPath(key ? [...path, key] : path);
      // A click on a file inside a folder opens the folder and selects the file.
      setSelected(inner !== n && !inner.dir ? inner.path : null);
    } else setSelected(n.path);
    setTip(null);
  };
  const move = (e: React.MouseEvent) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-path]');
    const n = t ? find(root, t.dataset.path!) : null;
    setTip(n ? { n, x: e.clientX, y: e.clientY } : null);
  };
  const pad = 14;
  const tipW = tipRef.current?.offsetWidth ?? 200;
  const tipLeft = tip ? Math.max(4, tip.x + pad + tipW > document.documentElement.clientWidth ? tip.x - tipW - pad : tip.x + pad) : 0;

  return (
    <Section title="Ownership map" wide>
      <Tiles>
        <MetricTile label="Code with one main owner" value={pct(s.single)} band={s.single != null && s.single >= 60 ? 'warn' : 'na'} meaning="lines in files where one person wrote 80%+" />
        <MetricTile label="Code mostly by former members" value={pct(s.former)} band={s.former != null && s.former >= 30 ? 'warn' : 'na'} meaning="lines in files where former members wrote half or more" />
        <MetricTile label="Files with credited code" value={num(s.files)} meaning={`${num(s.total)} lines credited to people`} />
      </Tiles>
      <div className="mt-3 mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[0.92em] [overflow-wrap:anywhere]">
          {crumbs.map((c, i) => (i < crumbs.length - 1 ? (
            <span key={i}>
              <button type="button" className="cursor-pointer text-link hover:underline" onClick={() => { setPath(path.slice(0, i)); setSelected(null); }}>{c}</button>{' / '}
            </span>
          ) : <b key={i}>{c}</b>))}
        </span>
        <label className="flex items-center gap-2 text-fine text-muted-foreground">
          Colour by
          <Select value={mode} onValueChange={(v) => setMode(v as Mode)}>
            <SelectTrigger size="sm" aria-label="Colour by" className="w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="risk">Single-owner risk</SelectItem>
              <SelectItem value="former">Former team members' code</SelectItem>
            </SelectContent>
          </Select>
        </label>
      </div>
      <div
        ref={box}
        role="group"
        aria-label="Ownership treemap"
        className="relative h-[380px] overflow-hidden rounded-lg border bg-background sm:h-[520px]"
        onMouseMove={move}
        onMouseLeave={() => setTip(null)}
      >
        {rects.length
          ? rects.map((r) => <Tile key={r.n.path} n={r.n} r={r} depth={0} mode={mode} selected={selected} onOpen={open} />)
          : size2.w > 0 && <p className="p-3 text-sm text-muted-foreground">No code files.</p>}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-fine text-muted-foreground">
        {[...BANDS[mode].map((b) => [b.shade, b.label] as const), ['none', 'Imported or generated only'] as const].map(([shade, label]) => (
          <span key={label} className="inline-flex items-center"><i className={cn('mr-1.5 inline-block size-[11px] rounded-[2px] border', SHADE[shade])} />{label}</span>
        ))}
      </div>
      <div className="mt-2.5">
        {!sel || sel.dir ? <Note className="mt-0">Click a folder to open it; click a file for who wrote it.</Note> : (
          <>
            <H3><span className="font-mono [overflow-wrap:anywhere]">{sel.path}</span></H3>
            <Note className="mt-0 mb-2">{num(size(sel))} non-blank lines{sel.imported ? `, ${num(sel.imported)} imported or generated (credited to no one)` : ''}.</Note>
            <OwnersTable n={sel} />
          </>
        )}
      </div>
      {tip && (
        <div
          ref={tipRef}
          className="pointer-events-none fixed z-10 max-w-[340px] rounded-lg border bg-popover px-2.5 py-1.5 text-fine text-popover-foreground shadow-md"
          style={{ left: tipLeft, top: tip.y + pad }}
        >
          <b className="mb-0.5 block font-mono [overflow-wrap:anywhere]">{tip.n.dir ? `${tip.n.path}/` : tip.n.path}</b>
          <span className="block text-muted-foreground">{num(size(tip.n))} lines{tip.n.imported ? ` · ${num(tip.n.imported)} imported` : ''}</span>
          {ranked(tip.n).slice(0, 3).map(([who, k]) => <span key={who} className="block text-muted-foreground">{who} · {share(k, tip.n)}</span>)}
        </div>
      )}
      <Note>
        Box size: non-blank lines in production. Colour: how much of the box one person wrote (git blame at the production branch; whitespace,
        formatting, merge and bulk-import commits skipped, moved code keeps its author). Blame credits whoever last changed a line substantively, so this
        shows who knows the code today, not who did the most work. Former team members are combined.
      </Note>
    </Section>
  );
}
