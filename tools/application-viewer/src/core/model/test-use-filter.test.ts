import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addAll, FOLDER_MODULES, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { createModelBuilder, externalElementId } from './index.ts';
import { createTestUseFilter } from './test-use-filter.ts';

const RESOLVER_FILE = fileInput('includes/Interval_Resolver.php');
const RESOLVER = symbolInput(RESOLVER_FILE.location!.path, 'Interval_Resolver', { kind: 'class', parentId: RESOLVER_FILE.id });
const FOR_POST = symbolInput(RESOLVER_FILE.location!.path, 'Interval_Resolver::for_post', { kind: 'method', parentId: RESOLVER.id });
const FOR_SITE = symbolInput(RESOLVER_FILE.location!.path, 'Interval_Resolver::for_site', { kind: 'method', parentId: RESOLVER.id });
const TEST_FILE = fileInput('tests/ResolverTest.php');
const TEST_CLASS = symbolInput(TEST_FILE.location!.path, 'ResolverTest', { kind: 'class', parentId: TEST_FILE.id });
const TEST_METHOD = symbolInput(TEST_FILE.location!.path, 'ResolverTest::test_for_post', { kind: 'method', parentId: TEST_CLASS.id });

const isTestFile = (path: string) => path.startsWith('tests/');

function analyzeResolverAndTest() {
  const filter = createTestUseFilter(createModelBuilder(), isTestFile);
  const { builder } = filter;
  addAll(builder, [RESOLVER_FILE, RESOLVER, FOR_POST, FOR_SITE, TEST_FILE, TEST_CLASS, TEST_METHOD]);
  builder.addRelationship(relationshipInput(FOR_SITE.id, FOR_POST.id, 'calls'));
  builder.addRelationship(relationshipInput(TEST_CLASS.id, builder.ensureExternal('php', 'PHPUnit\\Framework\\TestCase'), 'extends'));
  builder.addRelationship(relationshipInput(TEST_METHOD.id, FOR_SITE.id, 'calls'));
  builder.addRelationship(relationshipInput(TEST_FILE.id, RESOLVER.id, 'imports'));
  builder.addRelationship(relationshipInput(FOR_SITE.id, builder.ensureExternal('php', 'get_post'), 'calls'));
  return { model: builder.freeze(FOLDER_MODULES), testUses: filter.testUses() };
}

describe('createTestUseFilter', () => {
  it('keeps test files, their declarations and their links out of the model', () => {
    const { model } = analyzeResolverAndTest();

    assert.deepEqual(
      model.elements.filter((element) => element.location?.path.startsWith('tests/')).map((element) => element.id),
      [],
    );
    assert.deepEqual(model.relationships.map((relationship) => [relationship.from, relationship.to]), [
      [FOR_SITE.id, externalElementId('php', 'get_post')], [FOR_SITE.id, FOR_POST.id],
    ]);
  });

  it('records the application code that tests link to, imports aside', () => {
    assert.deepEqual([...analyzeResolverAndTest().testUses], [FOR_SITE.id]);
  });

  it('adds outside code that application code uses, but not outside code only tests use', () => {
    const { model } = analyzeResolverAndTest();

    assert.deepEqual(
      [model.get(externalElementId('php', 'get_post'))?.kind, model.get(externalElementId('php', 'PHPUnit\\Framework\\TestCase'))],
      ['external', undefined],
    );
  });

  it('leaves fan-in to application code from tests uncounted', () => {
    const { model } = analyzeResolverAndTest();

    assert.equal(model.get(FOR_SITE.id)?.metrics.fanIn, 0);
  });

  it('links application calls to a test stand-in for outside code to the outside code itself', () => {
    const stubFile = fileInput('tests/Stubs/wp-cli.php');
    const stub = symbolInput(stubFile.location!.path, 'WP_CLI', { kind: 'class', parentId: stubFile.id });
    const stubError = symbolInput(stubFile.location!.path, 'WP_CLI::error', { kind: 'method', parentId: stub.id });
    const stubFunction = symbolInput(stubFile.location!.path, 'members_register_cap', { parentId: stubFile.id });
    const filter = createTestUseFilter(createModelBuilder(), isTestFile);
    addAll(filter.builder, [RESOLVER_FILE, RESOLVER, FOR_POST, stubFile, stub, stubError, stubFunction]);
    filter.builder.addRelationship(relationshipInput(FOR_POST.id, stubError.id, 'calls', 3));
    filter.builder.addRelationship(relationshipInput(FOR_POST.id, stubFunction.id, 'calls', 4));

    const model = filter.builder.freeze(FOLDER_MODULES);

    assert.deepEqual(model.relationships.map((relationship) => relationship.to), [
      externalElementId('php', 'WP_CLI'), externalElementId('php', 'members_register_cap'),
    ]);
    assert.deepEqual([...filter.testUses()], []);
  });

  it('drops a link from application code to a test file itself', () => {
    const filter = createTestUseFilter(createModelBuilder(), isTestFile);
    addAll(filter.builder, [RESOLVER_FILE, RESOLVER, FOR_POST, TEST_FILE]);
    filter.builder.addRelationship(relationshipInput(RESOLVER_FILE.id, TEST_FILE.id, 'imports'));

    assert.deepEqual(filter.builder.freeze(FOLDER_MODULES).relationships, []);
  });
});
