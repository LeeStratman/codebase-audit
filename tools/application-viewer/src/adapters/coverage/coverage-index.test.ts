import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { indexCoverage } from './coverage-index.ts';

const ANALYZED = new Set(['includes/class-cart.php', 'src/cart.ts']);
const at = (path: string, startLine: number, endLine: number) => ({ path, startLine, endLine });

describe('indexCoverage', () => {
  it('matches a report path to the analyzed path it ends with, wherever the tests ran', () => {
    const index = indexCoverage([new Map([['/app/includes/class-cart.php', new Map([[11, 5], [12, 0]])]])], ANALYZED);

    assert.deepEqual(index.lookup(at('includes/class-cart.php', 10, 20)), { coverable: 2, covered: 1 });
  });

  it('counts only the lines inside the requested span', () => {
    const index = indexCoverage([new Map([['src/cart.ts', new Map([[3, 1], [9, 0]])]])], ANALYZED);

    assert.deepEqual(index.lookup(at('src/cart.ts', 1, 5)), { coverable: 1, covered: 1 });
  });

  it('knows nothing about a file the report does not mention', () => {
    const index = indexCoverage([new Map([['src/cart.ts', new Map([[3, 1]])]])], ANALYZED);

    assert.equal(index.lookup(at('includes/class-cart.php', 1, 50)), undefined);
  });

  it('ignores report files outside the analysis', () => {
    const index = indexCoverage([new Map([['/app/vendor/lib.php', new Map([[1, 1]])]])], ANALYZED);

    assert.deepEqual([...index.coveredPaths], []);
  });

  it('merges reports that cover the same file, keeping a line covered if any report ran it', () => {
    const index = indexCoverage([
      new Map([['/ci/src/cart.ts', new Map([[3, 0], [4, 0]])]]),
      new Map([['/Users/me/repo/src/cart.ts', new Map([[3, 2]])]]),
    ], ANALYZED);

    assert.deepEqual(index.lookup(at('src/cart.ts', 1, 10)), { coverable: 2, covered: 1 });
  });
});
