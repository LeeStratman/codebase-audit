import type { ReportData } from '../../adapters/renderer/types.ts';
import { detectIssues } from '../../core/detectors/index.ts';
import type { CodeModel } from '../../core/model/index.ts';
import { detectionSettings } from '../../core/test-support/detection-fixture.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../../core/test-support/model-fixture.ts';
import { createReportIndex } from '../report-index.ts';
import type { ReportIndex } from '../report-index.ts';

export function reportDataFrom(model: CodeModel): ReportData {
  return {
    run: { toolVersion: '0.0.0-test', configFingerprint: 'test', schemaVersion: 3 },
    elements: [...model.elements],
    relationships: [...model.relationships],
    moduleRollups: [...model.moduleRollups],
    fileRollups: [...model.fileRollups],
    containerRollups: [...model.containerRollups],
    contextRollups: [...model.contextRollups],
    issues: detectIssues(model, detectionSettings({ entryPoints: ['plugin.php'] })),
    diagnostics: [],
    unmatchedNames: [],
  };
}

export const SHOP = {
  plugin: fileInput('plugin.php'),
  boot: symbolInput('plugin.php', 'boot'),
  cartFile: fileInput('shop/Cart.php'),
  cart: symbolInput('shop/Cart.php', 'Cart', { kind: 'class' }),
  cartAdd: symbolInput('shop/Cart.php', 'Cart::add', { kind: 'method' }),
  cartUnused: symbolInput('shop/Cart.php', 'Cart::unused', { kind: 'method' }),
  priceFile: fileInput('pricing/price.php'),
  format: symbolInput('pricing/price.php', 'format_price'),
};

/**
 * plugin.php boot() → Cart::add → format_price, and format_price → Cart::add (a shop ↔ pricing cycle).
 * Cart::unused is dead code. Cart::add also uses WP_Query, which lives outside the repo.
 */
export function shopIndex(): ReportIndex {
  const model = buildModel((builder) => {
    addAll(builder, [
      SHOP.plugin, SHOP.boot, SHOP.cartFile,
      { ...SHOP.cart, parentId: SHOP.cartFile.id },
      { ...SHOP.cartAdd, parentId: SHOP.cart.id },
      { ...SHOP.cartUnused, parentId: SHOP.cart.id },
      SHOP.priceFile, SHOP.format,
    ]);
    builder.addRelationship(relationshipInput(SHOP.boot.id, SHOP.cartAdd.id));
    builder.addRelationship(relationshipInput(SHOP.cartAdd.id, SHOP.format.id));
    builder.addRelationship(relationshipInput(SHOP.format.id, SHOP.cartAdd.id));
    builder.addRelationship(relationshipInput(SHOP.cartAdd.id, builder.ensureExternal('php', 'WP_Query')));
  });
  return createReportIndex(reportDataFrom(model));
}

export const PRICEABLE = {
  file: fileInput('shop/Priceable.php'),
  priceable: symbolInput('shop/Priceable.php', 'Priceable', { kind: 'interface' }),
  price: symbolInput('shop/Priceable.php', 'Priceable::price', { kind: 'method' }),
};

/** The shop, plus a Priceable interface that Cart implements and format_price calls through */
export function shopWithInterfaceIndex(): ReportIndex {
  const model = buildModel((builder) => {
    addAll(builder, [
      SHOP.plugin, SHOP.boot, SHOP.cartFile,
      { ...SHOP.cart, parentId: SHOP.cartFile.id },
      { ...SHOP.cartAdd, parentId: SHOP.cart.id },
      { ...SHOP.cartUnused, parentId: SHOP.cart.id },
      SHOP.priceFile, SHOP.format,
      PRICEABLE.file,
      { ...PRICEABLE.priceable, parentId: PRICEABLE.file.id },
      { ...PRICEABLE.price, parentId: PRICEABLE.priceable.id },
    ]);
    builder.addRelationship(relationshipInput(SHOP.boot.id, SHOP.cartAdd.id));
    builder.addRelationship(relationshipInput(SHOP.cart.id, PRICEABLE.priceable.id, 'implements'));
    builder.addRelationship(relationshipInput(SHOP.format.id, PRICEABLE.price.id));
  });
  return createReportIndex(reportDataFrom(model));
}
