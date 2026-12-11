// Code viewer: one file as it was at the commit a run audited, over the current
// page. Any FileLink opens it; the text comes from /api/source, and closing it
// leaves the page as it was. Highlighting is highlight.js 11.9.0, vendored in
// public/vendor/ and loaded by index.html, so nothing loads from elsewhere.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { Callout } from '@/components/kit';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

/** `note`, when given, is shown above the code: why this file, and these lines, were opened. */
export type FileRef = { target: string; run: string; file: string; line?: number | string | null; note?: string };
type SourceErrorKind = 'bad-request' | 'unknown-run' | 'not-git' | 'repo-missing' | 'not-found' | 'binary' | 'too-large';
type SourceResponse = { ok: true; file: string; sha: string; text: string } | { ok: false; error: SourceErrorKind; message: string };

type Hljs = {
  getLanguage(name: string): unknown;
  highlight(code: string, opts: { language: string; ignoreIllegals: boolean }): { value: string };
};
const hljs = () => (window as unknown as { hljs?: Hljs }).hljs;

/** Opens a file in the viewer; `opener` gets focus back when it closes. */
type OpenFile = (ref: FileRef, opener?: HTMLElement | null) => void;
const Ctx = createContext<OpenFile>(() => {});
export const useOpenFile = () => useContext(Ctx);

/** "42" → [42, 42]; "12–20" or "12-20" → [12, 20]; anything else → null. */
function lineRange(line: FileRef['line']): [number, number] | null {
  const m = String(line ?? '').match(/^(\d+)(?:\s*[–-]\s*(\d+))?$/);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2] || m[1]);
  return [Math.min(a, b), Math.max(a, b)];
}

// highlight.js language by extension, or by file name; anything else is shown plain.
const LANG_BY_EXT: Record<string, string> = {
  php: 'php-template', phtml: 'php-template', inc: 'php-template',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  css: 'css', scss: 'scss', less: 'less', json: 'json', yml: 'yaml', yaml: 'yaml', md: 'markdown',
  sh: 'bash', bash: 'bash', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', sql: 'sql', ini: 'ini', py: 'python',
};
const LANG_BY_NAME: Record<string, string> = { makefile: 'makefile', '.env': 'ini', '.env.example': 'ini' };
const MAX_HIGHLIGHT = 300_000; // characters; past this a big or minified file would stall the page

function languageOf(file: string) {
  const name = file.split('/').pop()!.toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  const lang = LANG_BY_NAME[name] || LANG_BY_EXT[ext];
  return lang && hljs()?.getLanguage(lang) ? lang : null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The file as one HTML string per line: highlighted when the language is known,
 *  with any span still open at a line break closed there and reopened on the next line. */
function htmlLines(file: string, text: string) {
  let lang = text.length <= MAX_HIGHLIGHT ? languageOf(file) : null;
  const plain = () => text.split('\n').map(esc);
  if (!lang) return plain();
  // php-template doesn't know // comments, so an apostrophe in one ("isn't") opens a
  // string that never closes and nothing is highlighted. A file that never leaves PHP
  // (no ?>) needs no template grammar; for one that does, fall back to php if the
  // template grammar gave up.
  if (lang === 'php-template' && !text.includes('?>')) lang = 'php';
  let html: string;
  try {
    html = hljs()!.highlight(text, { language: lang, ignoreIllegals: true }).value;
    if (lang === 'php-template' && !html.includes('<span')) html = hljs()!.highlight(text, { language: 'php', ignoreIllegals: true }).value;
  } catch { return plain(); }
  const lines: string[] = [];
  const open: string[] = [];
  let cur = '';
  for (const part of html.split(/(<span[^>]*>|<\/span>|\n)/)) {
    if (part === '\n') { lines.push(cur + '</span>'.repeat(open.length)); cur = open.join(''); }
    else if (part.startsWith('<span')) { open.push(part); cur += part; }
    else if (part === '</span>') { open.pop(); cur += part; }
    else cur += part;
  }
  lines.push(cur);
  return lines;
}

export function CodeViewerProvider({ children }: { children: React.ReactNode }) {
  const [ref, setRef] = useState<FileRef | null>(null);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const openFile = useCallback<OpenFile>((r, el) => { opener.current = el ?? null; setRef(r); setOpen(true); }, []);
  return (
    <Ctx.Provider value={openFile}>
      {children}
      {ref && <CodeViewer fileRef={ref} open={open} onOpenChange={setOpen} opener={opener} />}
    </Ctx.Provider>
  );
}

function CodeViewer({ fileRef, open, onOpenChange, opener }: {
  fileRef: FileRef; open: boolean; onOpenChange: (open: boolean) => void; opener: React.RefObject<HTMLElement | null>;
}) {
  const [res, setRes] = useState<SourceResponse | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const range = lineRange(fileRef.line);

  useEffect(() => {
    setRes(null);
    const ctl = new AbortController();
    const q = new URLSearchParams({ target: fileRef.target, run: fileRef.run, file: fileRef.file });
    fetch(`api/source?${q}`, { signal: ctl.signal })
      .then((r) => r.json() as Promise<SourceResponse>)
      .then(setRes, () => {
        if (!ctl.signal.aborted) setRes({ ok: false, error: 'bad-request', message: 'The dashboard server didn’t answer. Is bin/dashboard still running?' });
      });
    return () => ctl.abort();
  }, [fileRef]);

  const lines = useMemo(() => (res?.ok ? htmlLines(res.file, res.text.replace(/\n$/, '')) : null), [res]);
  const html = useMemo(() => lines?.map((l, i) => {
    const n = i + 1;
    const hit = range && n >= range[0] && n <= range[1];
    return `<span class="cv-line${hit ? ' cv-hit' : ''}" data-n="${n}">${l || ' '}</span>`;
  }).join(''), [lines, fileRef.line]);

  // The finding's first line, in the middle of the view.
  useLayoutEffect(() => {
    if (range) body.current?.querySelector(`.cv-line[data-n="${range[0]}"]`)?.scrollIntoView({ block: 'center' });
  }, [html]);

  let sub = `${fileRef.target} · loading…`;
  if (res && !res.ok) sub = `${fileRef.target} · run ${fileRef.run}`;
  if (res?.ok && lines) {
    sub = `${fileRef.target} at ${res.sha.slice(0, 8)}, the commit this run audited`;
    if (range) sub += ` · line ${range[0] === range[1] ? range[0] : `${range[0]}–${range[1]}`}`;
    if (range && range[0] > lines.length) sub += ` (the file has only ${lines.length} lines now)`;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(85vh,900px)] w-[min(1100px,calc(100vw-32px))] max-w-none flex-col gap-0 p-0 sm:max-w-none max-[600px]:h-dvh max-[600px]:w-screen max-[600px]:rounded-none"
        onCloseAutoFocus={(e) => { if (opener.current) { e.preventDefault(); opener.current.focus({ preventScroll: true }); } }}
      >
        <header className="border-b py-3 pr-12 pl-4">
          <DialogTitle className="font-mono text-[12.5px] font-semibold [overflow-wrap:anywhere]">{fileRef.file}</DialogTitle>
          <DialogDescription className="mt-1 text-fine">{sub}</DialogDescription>
          {fileRef.note && <Callout className="mt-3 mb-0 max-w-[85ch] text-foreground">{fileRef.note}</Callout>}
        </header>
        <div ref={body} className="min-h-0 flex-1 overflow-auto">
          {!res && <p className="m-4 text-fine text-muted-foreground">Loading…</p>}
          {res && !res.ok && <Callout className="m-4">{res.message}</Callout>}
          {html != null && (
            <pre
              className="hljs m-0 py-2 font-mono text-[12.5px] leading-normal [tab-size:4]"
              style={{ '--cv-gutter': `${String(lines!.length).length + 1}ch` } as React.CSSProperties}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
