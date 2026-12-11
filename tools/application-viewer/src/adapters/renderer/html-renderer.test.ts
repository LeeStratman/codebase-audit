import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createReportRenderer, REPORT_DATA_ELEMENT_ID } from './html-renderer.ts';
import { detectIssues } from '../../core/detectors/index.ts';
import { detectionSettings } from '../../core/test-support/detection-fixture.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../../core/test-support/model-fixture.ts';
import type { ReportData } from './types.ts';

const ASSETS = { script: 'window.viewerLoaded = true;', styles: 'body { margin: 0; }' };

function reportWithMessage(message: string): ReportData {
  return {
    run: { toolVersion: '1.0.0', configFingerprint: 'abc', schemaVersion: 3 },
    elements: [], relationships: [], moduleRollups: [], fileRollups: [], containerRollups: [], contextRollups: [], issues: [],
    diagnostics: [{ path: 'evil.php', message }], unmatchedNames: [],
  };
}

function embeddedJson(html: string): string {
  const start = html.indexOf(`id="${REPORT_DATA_ELEMENT_ID}">`) + `id="${REPORT_DATA_ELEMENT_ID}">`.length;
  return html.slice(start, html.indexOf('</script>', start));
}

/** A report with every kind of content: modules, members, relationships, roll-ups, issues */
function populatedReport(): ReportData {
  const cart = fileInput('shop/Cart.php');
  const add = symbolInput('shop/Cart.php', 'Cart::add', { kind: 'method', cyclomaticComplexity: 14 });
  const price = fileInput('pricing/price.php');
  const format = symbolInput('pricing/price.php', 'format_price');
  const model = buildModel((builder) => {
    addAll(builder, [cart, symbolInput('shop/Cart.php', 'Cart', { kind: 'class' }), add, price, format]);
    builder.addRelationship(relationshipInput(add.id, format.id));
    builder.addRelationship(relationshipInput(format.id, add.id));
  });
  return {
    run: { toolVersion: '1.0.0', configFingerprint: 'abc', schemaVersion: 3 },
    elements: [...model.elements], relationships: [...model.relationships],
    moduleRollups: [...model.moduleRollups], fileRollups: [...model.fileRollups],
    containerRollups: [...model.containerRollups], contextRollups: [...model.contextRollups],
    issues: detectIssues(model, detectionSettings()), diagnostics: [], unmatchedNames: [],
  };
}

describe('HTML report renderer', () => {
  it('renders identical bytes for a fully populated report built twice', () => {
    const renderer = createReportRenderer(ASSETS);

    assert.equal(renderer.render(populatedReport()), renderer.render(populatedReport()));
  });

  it('escapes an HTML comment opener inside the viewer script', () => {
    const html = createReportRenderer({ ...ASSETS, script: 'const marker = "<!--";' }).render(reportWithMessage('x'));

    assert.ok(html.includes('const marker = "<\\x21--";'));
  });

  it('keeps source text that contains a closing script tag inside the data block', () => {
    const hostile = '</script><script>alert(1)</script><!--';

    const html = createReportRenderer(ASSETS).render(reportWithMessage(hostile));

    assert.equal(JSON.parse(embeddedJson(html)).diagnostics[0].message, hostile);
  });

  it('escapes a closing tag inside the viewer script', () => {
    const html = createReportRenderer({ ...ASSETS, script: 'const tag = "</script>";' }).render(reportWithMessage('x'));

    assert.ok(html.includes('const tag = "<\\/script>";'));
  });

  it('inlines the styles and viewer script so the report works offline', () => {
    const html = createReportRenderer(ASSETS).render(reportWithMessage('x'));

    assert.ok(html.includes(`<style>${ASSETS.styles}</style>`) && html.includes(`<script>${ASSETS.script}</script>`));
  });
});
