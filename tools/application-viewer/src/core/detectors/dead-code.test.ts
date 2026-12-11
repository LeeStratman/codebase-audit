import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ElementInput, ModelBuilder, RelationshipInput } from '../model/index.ts';
import { detectionSettings } from '../test-support/detection-fixture.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { deadCodeDetector } from './dead-code.ts';

const PLUGIN = fileInput('plugin.php');
const PLUGIN_BOOT = symbolInput('plugin.php', 'boot_plugin');
const HELPERS = fileInput('inc/helpers.php');
const ORDER_FILE = fileInput('inc/Order.php');
const ORDER = symbolInput('inc/Order.php', 'Order', { kind: 'class', parentId: ORDER_FILE.id });

function helper(name: string, options: Parameters<typeof symbolInput>[2] = {}): ElementInput {
  return symbolInput('inc/helpers.php', name, options);
}

function orderMethod(name: string): ElementInput {
  return symbolInput('inc/Order.php', `Order::${name}`, { kind: 'method', parentId: ORDER.id });
}

function deadIds(
  elements: readonly ElementInput[],
  relationships: readonly RelationshipInput[] = [],
  entryPoints: string[] = [],
  populate: (builder: ModelBuilder) => void = () => {},
) {
  const model = buildModel((builder: ModelBuilder) => {
    addAll(builder, [PLUGIN, PLUGIN_BOOT, HELPERS, ORDER_FILE, ...elements]);
    for (const relationship of relationships) builder.addRelationship(relationship);
    populate(builder);
  });
  return deadCodeDetector.detect(model, detectionSettings({ entryPoints: ['plugin.php', ...entryPoints] }))
    .map((issue) => issue.kind === 'dead-code' && issue.elementId);
}

describe('dead-code detector', () => {
  it('flags a function nothing references', () => {
    const unused = helper('unused_helper');

    assert.deepEqual(deadIds([unused]), [unused.id]);
  });

  it('does not flag a function called from another file', () => {
    const used = helper('used_helper');

    assert.deepEqual(deadIds([used], [relationshipInput(PLUGIN_BOOT.id, used.id)]), []);
  });

  it('flags a function referenced only by itself', () => {
    const recursive = helper('walk_tree');

    assert.deepEqual(deadIds([recursive], [relationshipInput(recursive.id, recursive.id)]), [recursive.id]);
  });

  it('does not flag a class whose only reference is to one of its methods', () => {
    const create = orderMethod('create');

    assert.deepEqual(deadIds([ORDER, create], [relationshipInput(PLUGIN_BOOT.id, create.id)]), []);
  });

  it('flags a public method nothing references', () => {
    const create = orderMethod('create');
    const archive = orderMethod('archive');

    assert.deepEqual(deadIds([ORDER, create, archive], [relationshipInput(PLUGIN_BOOT.id, create.id)]), [archive.id]);
  });

  it('does not flag a WordPress hook callback', () => {
    const callback = helper('enqueue_assets');
    const hook = { ...relationshipInput(PLUGIN_BOOT.id, callback.id, 'hooked'), hookName: 'wp_enqueue_scripts' };

    assert.deepEqual(deadIds([callback], [hook]), []);
  });

  it('does not flag PHP magic methods, which the runtime invokes implicitly', () => {
    const create = orderMethod('create');
    const magic = ['__construct', '__toString'].map(orderMethod);

    assert.deepEqual(deadIds([ORDER, create, ...magic], [relationshipInput(PLUGIN_BOOT.id, create.id)]), []);
  });

  it('does not flag a JS/TS constructor but does flag a JS/TS method named with a leading __', () => {
    const file = fileInput('src/store.ts');
    const store = symbolInput('src/store.ts', 'Store', { kind: 'class', parentId: file.id });
    const ctor = symbolInput('src/store.ts', 'Store.constructor', { kind: 'method', parentId: store.id });
    const reset = symbolInput('src/store.ts', 'Store.__reset', { kind: 'method', parentId: store.id });

    assert.deepEqual(deadIds([file, store, ctor, reset], [relationshipInput(PLUGIN_BOOT.id, store.id, 'instantiates')]), [reset.id]);
  });

  it('reports an unused class once rather than once per member', () => {
    const archive = orderMethod('archive');

    assert.deepEqual(deadIds([ORDER, archive]), [ORDER.id]);
  });

  it('does not flag a method that overrides a method of an in-repo parent class', () => {
    const baseFile = fileInput('inc/Base.php');
    const base = symbolInput('inc/Base.php', 'Base', { kind: 'class', parentId: baseFile.id });
    const baseStep = symbolInput('inc/Base.php', 'Base::step', { kind: 'method', parentId: base.id });
    const step = orderMethod('step');

    const ids = deadIds([baseFile, base, baseStep, ORDER, step], [
      relationshipInput(ORDER.id, base.id, 'extends'),
      relationshipInput(PLUGIN_BOOT.id, ORDER.id, 'instantiates'),
      relationshipInput(PLUGIN_BOOT.id, baseStep.id),
    ]);

    assert.ok(!ids.includes(step.id));
  });

  it('does not flag a base-class method whose override in a subclass is called', () => {
    const baseFile = fileInput('inc/Base.php');
    const base = symbolInput('inc/Base.php', 'Base', { kind: 'class', parentId: baseFile.id });
    const baseStep = symbolInput('inc/Base.php', 'Base::step', { kind: 'method', parentId: base.id });
    const step = orderMethod('step');

    const ids = deadIds([baseFile, base, baseStep, ORDER, step], [
      relationshipInput(ORDER.id, base.id, 'extends'),
      relationshipInput(PLUGIN_BOOT.id, step.id),
    ]);

    assert.ok(!ids.includes(baseStep.id));
  });

  it('flags a base-class method and its override when neither is called', () => {
    const baseFile = fileInput('inc/Base.php');
    const base = symbolInput('inc/Base.php', 'Base', { kind: 'class', parentId: baseFile.id });
    const baseStep = symbolInput('inc/Base.php', 'Base::step', { kind: 'method', parentId: base.id });
    const step = orderMethod('step');
    const other = orderMethod('other');

    const ids = deadIds([baseFile, base, baseStep, ORDER, step, other], [
      relationshipInput(ORDER.id, base.id, 'extends'),
      relationshipInput(PLUGIN_BOOT.id, other.id),
    ]);

    assert.ok(ids.includes(baseStep.id));
  });

  it('does not flag a non-private method of a class built on an external parent', () => {
    const widget = orderMethod('widget');

    const ids = deadIds([ORDER, widget], [], [], (builder) => {
      const wpWidget = builder.ensureExternal('php', 'WP_Widget');
      builder.addRelationship(relationshipInput(ORDER.id, wpWidget, 'extends'));
      builder.addRelationship(relationshipInput(PLUGIN_BOOT.id, ORDER.id, 'instantiates'));
    });

    assert.deepEqual(ids, []);
  });

  it('does not flag methods declared by an interface', () => {
    const file = fileInput('inc/Saves.php');
    const saves = symbolInput('inc/Saves.php', 'Saves', { kind: 'interface', parentId: file.id });
    const save = symbolInput('inc/Saves.php', 'Saves::save', { kind: 'method', parentId: saves.id });

    assert.deepEqual(deadIds([file, saves, save], [relationshipInput(PLUGIN_BOOT.id, saves.id)]), []);
  });

  it('does not flag elements in an entry-point file', () => {
    const unused = helper('unused_helper');

    assert.deepEqual(deadIds([unused], [], ['inc/helpers.php']), []);
  });

  it('does not flag a method named as an entry point', () => {
    const uninstall = orderMethod('uninstall');

    assert.deepEqual(deadIds([ORDER, uninstall], [relationshipInput(PLUGIN_BOOT.id, ORDER.id)], ['Order::uninstall']), []);
  });

  it('still flags the other unused methods of a class with a method entry point', () => {
    const uninstall = orderMethod('uninstall');
    const unused = orderMethod('unused');

    assert.deepEqual(deadIds([ORDER, uninstall, unused], [relationshipInput(PLUGIN_BOOT.id, ORDER.id)], ['Order::uninstall']), [unused.id]);
  });

  it('never flags properties', () => {
    const create = orderMethod('create');
    const total = symbolInput('inc/Order.php', 'Order::$total', { kind: 'property', parentId: ORDER.id });

    assert.deepEqual(deadIds([ORDER, create, total], [relationshipInput(PLUGIN_BOOT.id, create.id)]), []);
  });

  describe('interfaces that are only implemented', () => {
    const SAVES_FILE = fileInput('inc/Saves.php');
    const SAVES = symbolInput('inc/Saves.php', 'Saves', { kind: 'interface', parentId: SAVES_FILE.id });
    const SAVE = symbolInput('inc/Saves.php', 'Saves::save', { kind: 'method', parentId: SAVES.id });
    const implementsSaves = relationshipInput(ORDER.id, SAVES.id, 'implements');

    function deadInterfaceIds(relationships: RelationshipInput[], entryPoints: string[] = []) {
      return deadIds([SAVES_FILE, SAVES, SAVE, ORDER], [relationshipInput(PLUGIN_BOOT.id, ORDER.id), ...relationships], entryPoints);
    }

    it('flags an interface that classes implement but nothing names as a type', () => {
      assert.deepEqual(deadInterfaceIds([implementsSaves, relationshipInput(ORDER_FILE.id, SAVES.id, 'imports')]), [SAVES.id]);
    });

    it('does not flag it once code names it as a type', () => {
      assert.deepEqual(deadInterfaceIds([implementsSaves, relationshipInput(PLUGIN_BOOT.id, SAVES.id, 'references')]), []);
    });

    it('does not flag it once code calls through one of its methods', () => {
      assert.deepEqual(deadInterfaceIds([implementsSaves, relationshipInput(PLUGIN_BOOT.id, SAVE.id)]), []);
    });

    it('does not flag it in an entry-point file, where outside code may use it', () => {
      assert.deepEqual(deadInterfaceIds([implementsSaves], ['inc/Saves.php']), []);
    });

    it('explains the finding differently from an unreferenced element', () => {
      const model = buildModel((builder) => {
        addAll(builder, [PLUGIN, PLUGIN_BOOT, ORDER_FILE, SAVES_FILE, SAVES, SAVE, ORDER]);
        builder.addRelationship(relationshipInput(PLUGIN_BOOT.id, ORDER.id));
        builder.addRelationship(implementsSaves);
      });

      const [issue] = deadCodeDetector.detect(model, detectionSettings({ entryPoints: ['plugin.php'] }));

      assert.equal(issue?.message, 'interface Saves is implemented but never used as a type');
    });
  });

  describe('code only tests use', () => {
    function findings(elements: readonly ElementInput[], testUses: ElementInput[], relationships: RelationshipInput[] = []) {
      const model = buildModel((builder) => {
        addAll(builder, [PLUGIN, PLUGIN_BOOT, HELPERS, ORDER_FILE, ...elements]);
        for (const relationship of relationships) builder.addRelationship(relationship);
      });
      return deadCodeDetector.detect(model, detectionSettings({ entryPoints: ['plugin.php'], testUses: new Set(testUses.map((element) => element.id)) }))
        .map((issue) => issue.message);
    }

    it('says a method only tests call is used only by tests, not never referenced', () => {
      const forPost = orderMethod('for_post');

      assert.deepEqual(findings([ORDER, forPost], [forPost], [relationshipInput(PLUGIN_BOOT.id, ORDER.id)]), ['method Order::for_post is used only by tests']);
    });

    it('says a class is used only by tests when tests call only its methods', () => {
      const create = orderMethod('create');

      assert.deepEqual(findings([ORDER, create], [create]), ['class Order is used only by tests']);
    });

    it('still says never referenced when neither the application nor its tests use it', () => {
      const unused = helper('unused_helper');

      assert.deepEqual(findings([unused], []), ['function unused_helper is never referenced']);
    });

    it('reports nothing for code the application uses, whatever the tests do', () => {
      const used = helper('used_helper');

      assert.deepEqual(findings([used], [used], [relationshipInput(PLUGIN_BOOT.id, used.id)]), []);
    });
  });
});
