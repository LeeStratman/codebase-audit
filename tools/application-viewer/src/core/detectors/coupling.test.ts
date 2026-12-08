import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { endpointElementId } from '../model/index.ts';
import type { ElementId, ElementInput, ModelBuilder, RelationshipKind } from '../model/index.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { analyzeCoupling, DEFAULT_COUPLING_THRESHOLDS } from './coupling.ts';
import type { ClassChangeHistory } from './coupling.ts';
import { couplingUnits } from './coupling-units.ts';
import { classifyInformationSharing, LINK_KINDS, pairKey, pairKeyString } from './information-sharing.ts';

/** Classes A, B, C … each in its own file `src/<Name>.php`, with one method `<Name>::run` */
function classes(names: readonly string[], extra: (builder: ModelBuilder, ids: Map<string, { cls: ElementId; method: ElementId }>) => void = () => {}) {
  const ids = new Map<string, { cls: ElementId; method: ElementId }>();
  const inputs: ElementInput[] = [];
  for (const name of names) {
    const path = `src/${name}.php`;
    const file = fileInput(path);
    const cls = symbolInput(path, name, { kind: 'class' });
    const method = symbolInput(path, `${name}::run`, { kind: 'method', parentId: cls.id });
    inputs.push(file, cls, method);
    ids.set(name, { cls: cls.id, method: method.id });
  }
  const model = buildModel((builder) => {
    addAll(builder, inputs);
    extra(builder, ids);
  });
  return { model, ids };
}

function link(kind: RelationshipKind, from: string, to: string) {
  return (builder: ModelBuilder, ids: Map<string, { cls: ElementId; method: ElementId }>) => {
    builder.addRelationship(relationshipInput(ids.get(from)!.method, kind === 'extends' ? ids.get(to)!.cls : ids.get(to)!.method, kind));
  };
}

/** `commits` as lists of class names; every class's change count follows from them */
function history(commits: readonly string[][], ids: Map<string, { cls: ElementId }>): ClassChangeHistory {
  const sets = commits.map((names) => new Set(names.map((name) => ids.get(name)!.cls)));
  const changeCounts = new Map<ElementId, number>();
  for (const set of sets) for (const unit of set) changeCounts.set(unit, (changeCounts.get(unit) ?? 0) + 1);
  return {
    window: { since: '2025-12-08', until: '2026-12-08' }, commits: sets, changeCounts, sharedFiles: [],
    skipped: { sweeps: 0, hubFiles: [], maxFilesPerCommit: 20, hubShare: 0.25 },
  };
}

function analyze(model: ReturnType<typeof classes>['model'], commits: ClassChangeHistory) {
  const units = couplingUnits(model);
  return analyzeCoupling(commits, classifyInformationSharing(model, units, []), DEFAULT_COUPLING_THRESHOLDS, { fileOf: units.fileOf, describe: (unit) => model.get(unit)?.qualifiedName ?? unit });
}

const times = (n: number, commit: string[]) => Array.from({ length: n }, () => commit);

describe('information sharing', () => {
  it('records each kind of link between two classes, with the tightest one', () => {
    const { model, ids } = classes(['A', 'B'], (builder, all) => {
      link('calls', 'A', 'B')(builder, all);
      link('instantiates', 'B', 'A')(builder, all);
    });
    const units = couplingUnits(model);
    const sharing = classifyInformationSharing(model, units, []);
    const found = sharing.get(pairKeyString(pairKey(ids.get('A')!.cls, ids.get('B')!.cls)))!;
    assert.deepEqual(found.links, { calls: 1, creates: 1 });
    assert.equal(found.tightest, 'creates');
  });

  it('counts inheritance as the tightest link', () => {
    const { model } = classes(['A', 'B'], (builder, all) => {
      link('extends', 'A', 'B')(builder, all);
      link('calls', 'A', 'B')(builder, all);
    });
    const [found] = classifyInformationSharing(model, couplingUnits(model), []).values();
    assert.equal(found!.tightest, 'inherits');
  });

  it('pairs two classes that write the same table, though neither calls the other', () => {
    const { model, ids } = classes(['A', 'B', 'C'], (builder, all) => {
      builder.addRelationship({ ...relationshipInput(all.get('A')!.method, all.get('B')!.method, 'writes-data'), detail: 'orders' });
      builder.addRelationship({ ...relationshipInput(all.get('C')!.method, all.get('B')!.method, 'reads-data'), detail: 'orders' });
    });
    const sharing = classifyInformationSharing(model, couplingUnits(model), []);
    const found = sharing.get(pairKeyString(pairKey(ids.get('A')!.cls, ids.get('C')!.cls)));
    assert.equal(found?.tightest, 'shares-data');
    assert.deepEqual(found?.sharedTables, ['orders']);
  });

  it('links script code calling a REST route to the class serving it, ranked between calls and creates', () => {
    const { model, ids } = classes(['A'], (builder, all) => {
      const script = fileInput('src/api.ts');
      const caller = symbolInput('src/api.ts', 'load');
      addAll(builder, [script, caller]);
      const endpoint = endpointElementId('GET /shop/v1/orders');
      builder.addElement({ id: endpoint, kind: 'endpoint', name: '/shop/v1/orders', qualifiedName: '/shop/v1/orders', metrics: { lines: 0 } });
      builder.addRelationship(relationshipInput(caller.id, endpoint, 'calls-api'));
      builder.addRelationship(relationshipInput(endpoint, all.get('A')!.method, 'handles'));
    });
    const [found] = classifyInformationSharing(model, couplingUnits(model), []).values();
    assert.deepEqual(found?.pair, pairKey(ids.get('A')!.cls, fileInput('src/api.ts').id));
    assert.deepEqual(found?.links, { 'calls-route': 1 });
    assert.ok(LINK_KINDS.indexOf('calls') < LINK_KINDS.indexOf('calls-route') && LINK_KINDS.indexOf('calls-route') < LINK_KINDS.indexOf('creates'));
  });

  it('ignores calls inside one class', () => {
    const { model } = classes(['A'], (builder, all) => link('calls', 'A', 'A')(builder, all));
    assert.equal(classifyInformationSharing(model, couplingUnits(model), []).size, 0);
  });
});

describe('coupling analysis', () => {
  it('flags two classes that always change together with no link as hidden coupling', () => {
    const { model, ids } = classes(['A', 'B']);
    const { analysis, issues } = analyze(model, history(times(4, ['A', 'B']), ids));
    assert.deepEqual(analysis.counts, { hidden: 1, confirmed: 0, stable: 0 });
    assert.equal(issues.length, 1);
    assert.equal(issues[0]!.together, 4);
    assert.equal(issues[0]!.share, 1);
    assert.match(issues[0]!.message, /^A and B changed together in 4 commits \(100%/);
  });

  it('calls a linked pair that changes together confirmed, with no issue', () => {
    const { model, ids } = classes(['A', 'B'], link('calls', 'A', 'B'));
    const { analysis, issues } = analyze(model, history(times(4, ['A', 'B']), ids));
    assert.deepEqual(analysis.counts, { hidden: 0, confirmed: 1, stable: 0 });
    assert.equal(analysis.pairs[0]!.tightest, 'calls');
    assert.equal(issues.length, 0);
  });

  it('needs the minimum number of changes together', () => {
    const { model, ids } = classes(['A', 'B']);
    assert.equal(analyze(model, history(times(3, ['A', 'B']), ids)).analysis.pairs.length, 0);
  });

  it('measures the share against the less-changed class', () => {
    // B changed 5 times, 4 of them with A (80%); A changed 20 times
    const { model, ids } = classes(['A', 'B']);
    const commits = [...times(4, ['A', 'B']), ['B'], ...times(15, ['A'])];
    const [pair] = analyze(model, history(commits, ids)).analysis.pairs;
    assert.equal(pair?.share, 0.8);
  });

  it('calls a linked pair that changes apart stable', () => {
    const { model, ids } = classes(['A', 'B'], link('calls', 'A', 'B'));
    const commits = [...times(5, ['A']), ...times(5, ['B'])];
    const { analysis } = analyze(model, history(commits, ids));
    assert.deepEqual(analysis.counts, { hidden: 0, confirmed: 0, stable: 1 });
    assert.equal(analysis.pairs[0]!.together, 0);
  });

  it('does not judge a linked pair whose classes rarely changed', () => {
    const { model, ids } = classes(['A', 'B'], link('calls', 'A', 'B'));
    assert.equal(analyze(model, history([['A'], ['B']], ids)).analysis.pairs.length, 0);
  });

  it('measures a file declaring several classes as one unit, since history only knows which files changed', () => {
    const path = 'src/both.php';
    const a = symbolInput(path, 'A', { kind: 'class' });
    const b = symbolInput(path, 'B', { kind: 'class' });
    const model = buildModel((builder) => addAll(builder, [fileInput(path), a, b]));
    const units = couplingUnits(model);
    assert.equal(units.unitOf(a.id), fileInput(path).id);
    assert.deepEqual(units.unitsOfFile(path), [fileInput(path).id]);
    assert.ok(units.declaresSeveral(path));
  });

  it('ranks the class with the most partners first', () => {
    const { model, ids } = classes(['A', 'B', 'C']);
    const commits = [...times(4, ['A', 'B']), ...times(4, ['A', 'C'])];
    const { units } = analyze(model, history(commits, ids)).analysis;
    assert.equal(units[0]!.unitId, ids.get('A')!.cls);
    assert.equal(units[0]!.changePartners, 2);
    assert.deepEqual(units.map((unit) => unit.rank), [1, 2, 3]);
  });
});

describe('coupling units', () => {
  it('counts a file with no class as its own unit, and a one-class file\'s loose code as that class', () => {
    const loose = fileInput('src/helpers.php');
    const fn = symbolInput('src/helpers.php', 'helper');
    const { model, ids } = classes(['A'], (builder) => addAll(builder, [loose, fn]));
    const units = couplingUnits(model);
    assert.deepEqual(units.unitsOfFile('src/helpers.php'), [loose.id]);
    assert.equal(units.unitOf(fn.id), loose.id);
    assert.deepEqual(units.unitsOfFile('src/A.php'), [ids.get('A')!.cls]);
    assert.equal(units.unitOf(ids.get('A')!.method), ids.get('A')!.cls);
  });

  it('gives the loose code of a file with several types the same unit its history goes to', () => {
    const path = 'src/api.ts';
    const load = symbolInput(path, 'load');
    const model = buildModel((builder) => addAll(builder, [fileInput(path), symbolInput(path, 'Row', { kind: 'interface' }),
      symbolInput(path, 'Page', { kind: 'interface' }), load]));
    const units = couplingUnits(model);
    assert.deepEqual(units.unitsOfFile(path), [units.unitOf(load.id)]);
  });
});
