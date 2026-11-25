import type { ReportData, ReportRenderer, ViewerAssets } from './types.ts';

export const REPORT_DATA_ELEMENT_ID = 'report-data';

/** Marks a file as a report, so the CLI only ever overwrites its own output */
export const GENERATOR_META = '<meta name="generator" content="application-viewer">';

export function createReportRenderer(assets: ViewerAssets): ReportRenderer {
  const styles = escapeClosingTag(assets.styles, 'style');
  const script = escapeScript(assets.script);
  return {
    render: (data) => [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      GENERATOR_META,
      '<title>Application Viewer report</title>',
      `<style>${styles}</style>`,
      '</head>',
      '<body>',
      '<div id="app"></div>',
      `<script type="application/json" id="${REPORT_DATA_ELEMENT_ID}">${embeddedJson(data)}</script>`,
      `<script>${script}</script>`,
      '</body>',
      '</html>',
      '',
    ].join('\n'),
  };
}

/**
 * Analyzed source code ends up in names, paths and messages, so the JSON must never be able to close its
 * <script> element or open a comment. Escaping every '<', '>' and '&' as a JSON unicode escape keeps the value identical.
 */
function embeddedJson(data: ReportData): string {
  return JSON.stringify(data)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
}

/** `</style` would end the style element early; CSS reads `<\/style` the same */
function escapeClosingTag(content: string, tagName: 'script' | 'style'): string {
  return content.replace(new RegExp(`</(${tagName})`, 'gi'), '<\\/$1');
}

/**
 * `</script` would end the element early, and `<!--` can switch the HTML parser into a state where the real
 * closing tag is ignored. `<\/script` and `<\x21--` mean the same to JS in strings, templates and regular
 * expressions (unlike `<\!--`, which a unicode-mode regex rejects).
 */
function escapeScript(content: string): string {
  return escapeClosingTag(content, 'script').replaceAll('<!--', '<\\x21--');
}
