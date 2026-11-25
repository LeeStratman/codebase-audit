import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cyclicComponents, shortestLoop } from './graph.ts';

const LONG_CHAIN_LENGTH = 50_000;

function graph(edges: Record<string, string[]>): Map<string, string[]> {
  return new Map(Object.entries(edges));
}

describe('cyclicComponents', () => {
  it('finds nothing in an acyclic graph', () => {
    const acyclic = graph({ a: ['b'], b: ['c'] });

    assert.deepEqual(cyclicComponents(acyclic), []);
  });

  it('finds a two-node cycle', () => {
    const twoNodes = graph({ a: ['b'], b: ['a'] });

    assert.deepEqual(cyclicComponents(twoNodes), [['a', 'b']]);
  });

  it('returns each mutually dependent group sorted, ordered by lowest node', () => {
    const twoGroups = graph({ z: ['y'], y: ['z'], c: ['a'], a: ['b'], b: ['c'] });

    assert.deepEqual(cyclicComponents(twoGroups), [['a', 'b', 'c'], ['y', 'z']]);
  });

  it('handles a very long chain without overflowing the call stack', () => {
    const nodes = Array.from({ length: LONG_CHAIN_LENGTH }, (_, i) => `n${String(i).padStart(6, '0')}`);
    const chain = new Map(nodes.map((node, i) => [node, [nodes[(i + 1) % nodes.length]!]]));

    const components = cyclicComponents(chain);

    assert.equal(components[0]?.length, LONG_CHAIN_LENGTH);
  });
});

describe('shortestLoop', () => {
  it('returns the shortest loop back to the start', () => {
    const twoLoops = graph({ a: ['b', 'c'], b: ['c'], c: ['a'] });

    assert.deepEqual(shortestLoop(twoLoops, 'a', new Set(['a', 'b', 'c'])), ['a', 'c']);
  });

  it('ignores nodes outside the allowed set', () => {
    const viaOutsider = graph({ a: ['x', 'b'], x: ['a'], b: ['c'], c: ['a'] });

    assert.deepEqual(shortestLoop(viaOutsider, 'a', new Set(['a', 'b', 'c'])), ['a', 'b', 'c']);
  });
});
