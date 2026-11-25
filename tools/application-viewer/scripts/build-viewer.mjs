// Bundles the browser viewer (TS + ELK) into dist/viewer/, which the report renderer inlines into each report.
import { build } from 'esbuild';

const OUT_DIR = new URL('../dist/viewer/', import.meta.url).pathname;

await build({
  entryPoints: { viewer: 'src/viewer/main.ts', 'viewer-styles': 'src/viewer/styles.css' },
  outdir: OUT_DIR,
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2020',
  legalComments: 'eof',
  // ELK's own header is a plain comment that minification drops; EPL-2.0 requires the notice and a source pointer
  banner: { js: '/*! Includes elkjs (Eclipse Layout Kernel), licensed EPL-2.0 OR GPL-3.0-or-later. Source: https://github.com/kieler/elkjs */' },
  logLevel: 'warning',
});
console.log(`Viewer built to ${OUT_DIR}`);
