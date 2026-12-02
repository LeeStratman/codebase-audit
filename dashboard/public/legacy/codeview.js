// Code viewer: shows one file, as it was at the commit a run audited, over the
// current page. It opens from any file link path() draws (button.file-link)
// and reads the text from /api/source; closing it leaves the page untouched.
// Highlighting is highlight.js (vendor/highlight.min.js), coloured by style.css.
'use strict';

/**
 * @typedef {{ target: string, run: string }} FileContext
 * @typedef {number|string} LineRef  e.g. 42, or "12–20" for a range
 * @typedef {FileContext & { file: string, line?: LineRef }} FileRef
 * @typedef {'bad-request'|'unknown-run'|'not-git'|'repo-missing'|'not-found'|'binary'|'too-large'} SourceErrorKind
 * @typedef {{ ok: true, file: string, sha: string, text: string }
 *   | { ok: false, error: SourceErrorKind, message: string }} SourceResponse
 */

const CodeView = (() => {
  /** @type {HTMLDialogElement|null} */
  let dialog = null;
  /** @type {HTMLElement|null} */
  let opener = null;
  let request = 0;

  /** "42" → [42, 42]; "12–20" or "12-20" → [12, 20]; anything else → null. */
  function lineRange(line) {
    const m = String(line ?? '').match(/^(\d+)(?:\s*[–-]\s*(\d+))?$/);
    if (!m) return null;
    const a = Number(m[1]), b = Number(m[2] || m[1]);
    return [Math.min(a, b), Math.max(a, b)];
  }

  // highlight.js language by extension, or by file name; anything else is shown plain.
  const LANG_BY_EXT = {
    php: 'php-template', phtml: 'php-template', inc: 'php-template',
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
    css: 'css', scss: 'scss', less: 'less', json: 'json', yml: 'yaml', yaml: 'yaml', md: 'markdown',
    sh: 'bash', bash: 'bash', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', sql: 'sql', ini: 'ini', py: 'python',
  };
  const LANG_BY_NAME = { makefile: 'makefile', '.env': 'ini', '.env.example': 'ini' };
  const MAX_HIGHLIGHT = 300_000; // characters; past this a big or minified file would stall the page

  function languageOf(file) {
    const name = file.split('/').pop().toLowerCase();
    const ext = name.includes('.') ? name.split('.').pop() : '';
    const lang = LANG_BY_NAME[name] || LANG_BY_EXT[ext];
    return lang && window.hljs?.getLanguage(lang) ? lang : null;
  }

  /** The file as one HTML string per line: highlighted when the language is known,
   *  with any span still open at a line break closed there and reopened on the next line. */
  function htmlLines(file, text) {
    const lang = text.length <= MAX_HIGHLIGHT ? languageOf(file) : null;
    if (!lang) return text.split('\n').map(esc);
    let html;
    try { html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value; } catch { return text.split('\n').map(esc); }
    const lines = [];
    const open = [];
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

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.id = 'codeview';
    dialog.setAttribute('aria-labelledby', 'cv-title');
    dialog.innerHTML = `<header class="cv-head"><div><div id="cv-title" class="mono"></div><div class="cv-sub note"></div></div>
      <button type="button" class="cv-close" aria-label="Close">×</button></header><div class="cv-body"></div>`;
    dialog.querySelector('.cv-close').addEventListener('click', close);
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
    dialog.addEventListener('close', restoreFocus);
    document.getElementById('legacy-layer').appendChild(dialog);
    return dialog;
  }

  function restoreFocus() {
    opener?.focus({ preventScroll: true });
    opener = null;
  }

  function paint(ref, res) {
    const sub = dialog.querySelector('.cv-sub');
    const body = dialog.querySelector('.cv-body');
    if (!res.ok) {
      sub.textContent = `${ref.target} · run ${ref.run}`;
      body.innerHTML = `<p class="callout">${esc(res.message)}</p>`;
      return;
    }
    const range = lineRange(ref.line);
    sub.textContent = `${ref.target} at ${res.sha.slice(0, 8)}, the commit this run audited${range ? ` · line ${range[0] === range[1] ? range[0] : `${range[0]}–${range[1]}`}` : ''}`;
    const lines = htmlLines(res.file, res.text.replace(/\n$/, ''));
    const width = String(lines.length).length;
    body.innerHTML = `<pre class="cv-code hljs" style="--lg-cv-gutter:${width + 1}ch">${lines.map((l, i) => {
      const n = i + 1;
      const hit = range && n >= range[0] && n <= range[1];
      return `<span class="cv-line${hit ? ' cv-hit' : ''}" data-n="${n}">${l || ' '}</span>`;
    }).join('')}</pre>`;
    const first = range && body.querySelector(`.cv-line[data-n="${range[0]}"]`);
    if (first) first.scrollIntoView({ block: 'center' });
    else if (range) sub.textContent += ` (the file has only ${lines.length} lines now)`;
  }

  /** Opens the overlay for one file and fetches it. Replaces any open file. @param {FileRef} ref */
  async function open(ref) {
    const d = ensureDialog();
    d.querySelector('#cv-title').textContent = ref.file;
    d.querySelector('.cv-sub').textContent = `${ref.target} · loading…`;
    d.querySelector('.cv-body').innerHTML = '<p class="note">Loading…</p>';
    if (!d.open) d.showModal();
    const mine = ++request;
    /** @type {SourceResponse} */
    let res;
    try {
      const q = new URLSearchParams({ target: ref.target, run: ref.run, file: ref.file });
      res = await (await fetch(`api/source?${q}`)).json();
    } catch {
      res = { ok: false, error: 'bad-request', message: 'The dashboard server didn’t answer. Is bin/dashboard still running?' };
    }
    if (mine === request && d.open) paint(ref, res);
  }

  /** Removes the overlay and returns focus to the link that opened it. */
  function close() {
    if (dialog?.open) dialog.close();
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('button.file-link[data-file]');
    if (!btn) return;
    e.preventDefault(); // inside a <summary>, don't also toggle the <details>
    e.stopPropagation();
    opener = btn;
    const { target, run, file, line } = btn.dataset;
    open({ target, run, file, line });
  });

  return { open, close };
})();
