import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { declaredConstantName, parsableSource } from './parsable-source.ts';

describe('parsableSource', () => {
  it('swaps a constant declared as NAMESPACE for a stand-in that maps back', () => {
    const parsed = parsableSource('class A {\n\tconst NAMESPACE = "a/v1";\n\tconst string NAMESPACE = "b";\n}');
    const names = [...parsed.matchAll(/const (?:string )?(\w+)/g)].map((match) => declaredConstantName(match[1]!));

    assert.deepEqual({ names, unchanged: parsed.includes('const NAMESPACE') }, { names: ['NAMESPACE', 'NAMESPACE'], unchanged: false });
  });

  it('leaves reading Class::NAMESPACE and namespace statements alone', () => {
    const source = 'namespace Acme;\n$x = Routes::NAMESPACE;';

    assert.equal(parsableSource(source), source);
  });

  it('drops a trailing comma in a grouped use without moving any line', () => {
    const parsed = parsableSource('use Acme\\Rest\\{\n\tA,\n\tB,\n};');

    assert.deepEqual({ parsed, lines: parsed.split('\n').length }, { parsed: 'use Acme\\Rest\\{\n\tA,\n\tB \n};', lines: 4 });
  });
});
