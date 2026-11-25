import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCoverage } from './coverage-formats.ts';

const PHPUNIT_CLOVER = `<?xml version="1.0" encoding="UTF-8"?>
<coverage generated="1793458750">
  <project timestamp="1793458750">
    <file name="/app/includes/class-cart.php">
      <class name="Cart" namespace="global"><metrics complexity="2"/></class>
      <line num="10" type="method" name="add" complexity="2" crap="2" count="5"/>
      <line num="11" type="stmt" count="5"/>
      <line num="12" type="cond" count="0"/>
    </file>
  </project>
</coverage>`;

const ISTANBUL_CLOVER = `<?xml version="1.0"?>
<coverage generated="1793458750000" clover="3.2.0">
  <project><package name="src"><file name="cart.ts" path="/Users/me/repo/src/cart.ts"><line num="3" count="1" type="stmt"/></file></package></project>
</coverage>`;

const LCOV = ['TN:', 'SF:src/cart.ts', 'DA:3,1', 'DA:4,0', 'end_of_record', 'SF:src/price.ts', 'DA:1,2', 'end_of_record', ''].join('\n');

const linesOf = (parsed: ReturnType<typeof parseCoverage>) => Object.fromEntries([...parsed.files].map(([file, lines]) => [file, Object.fromEntries(lines)]));

describe('parseCoverage', () => {
  it('reads PHPUnit Clover statement and condition lines, not method declarations', () => {
    assert.deepEqual(linesOf(parseCoverage(PHPUNIT_CLOVER)), { '/app/includes/class-cart.php': { 11: 5, 12: 0 } });
  });

  it('reads when the report was generated, in PHPUnit seconds or Istanbul milliseconds', () => {
    assert.deepEqual(
      [parseCoverage(PHPUNIT_CLOVER).generatedAt?.toISOString(), parseCoverage(ISTANBUL_CLOVER).generatedAt?.toISOString()],
      ['2026-10-31T14:59:10.000Z', '2026-10-31T14:59:10.000Z'],
    );
  });

  it('uses the full path Istanbul writes in "path"', () => {
    assert.deepEqual(linesOf(parseCoverage(ISTANBUL_CLOVER)), { '/Users/me/repo/src/cart.ts': { 3: 1 } });
  });

  it('reads LCOV files and lines, with no generated date', () => {
    const parsed = parseCoverage(LCOV);

    assert.deepEqual({ lines: linesOf(parsed), generatedAt: parsed.generatedAt }, {
      lines: { 'src/cart.ts': { 3: 1, 4: 0 }, 'src/price.ts': { 1: 2 } },
      generatedAt: undefined,
    });
  });
});
