// Calibration's five decisions. Run: node --test dashboard/src/lib/grading/
// (plain .mjs so it needs no test runner or types; Node strips calibrate.ts's types itself).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { calibrate } from './calibrate.ts';

const summary = (design) => ({ results: design === undefined ? {} : { design } });
const raw = (over = {}) => ({
  prio: 2, area: 'Security', weight: 60, title: 't', where: [],
  claims: [{ kind: 'security', state: 'confirmed', text: 'Anyone can run it' }],
  guard: { text: 'Add a guard.', effort: 'S' },
  checks: [],
  ...over,
});

test('every claim weakened: no item', () => {
  assert.equal(calibrate(summary({}), raw({ claims: [{ kind: 'security', state: 'weakened', text: 'x', note: 'read-only' }] })), null);
});

test('a weakened security claim drops out, the rest stays and ranks lower', () => {
  const it = calibrate(summary({ structure_rules: [], rule_docs: [] }), raw({
    claims: [
      { kind: 'structure', state: 'confirmed', text: 'Queries sit beside request handling' },
      { kind: 'security', state: 'weakened', text: 'SQL injection', note: 'every query is prepared' },
    ],
  }));
  assert.match(it.why, /^Queries sit beside request handling\. Not a security risk as far as checked: every query is prepared\.$/);
  assert.equal(it.prio, 3);
  assert.equal(it.weight, 30);
});

test('the project’s own rules are named, lower the weight and lead the fix', () => {
  const it = calibrate(summary({ structure_rules: ['tests/Arch/LayeringTest.php'], rule_docs: ['CONTRIBUTING.md'] }), raw({
    claims: [{ kind: 'structure', state: 'confirmed', text: 'Spread out' }],
  }));
  assert.match(it.why, /`LayeringTest`/);
  assert.match(it.why, /`CONTRIBUTING\.md`/);
  assert.equal(it.weight, 18);
  assert.match(it.fix, /^Add it to the existing rules \(`LayeringTest`\)/);
  assert.match(it.unchecked, /whether `CONTRIBUTING\.md` covers this/);
});

test('security items ignore structure rules', () => {
  const it = calibrate(summary({ structure_rules: ['tests/Arch/LayeringTest.php'] }), raw());
  assert.equal(it.weight, 60);
  assert.equal(it.fix, 'Add a guard.');
});

test('the restructure follows the guard only when warranted, and sets the effort', () => {
  const restructure = { text: 'Move it.', effort: 'L' };
  const yes = calibrate(summary({}), raw({ restructure: { ...restructure, warranted: 'confirmed' } }));
  assert.equal(yes.fix, 'Add a guard. Then: Move it.');
  assert.equal(yes.effort, 'L');
  const no = calibrate(summary({}), raw({ restructure: { ...restructure, warranted: 'unchecked' } }));
  assert.equal(no.fix, 'Add a guard.');
  assert.equal(no.effort, 'S');
});

test('switched-off checks are shown with their reasons, not counted', () => {
  const exceptions = [
    { file: 'a.php', line: 3, tool: 'phpcs', checks: ['WordPress.DB.PreparedSQL.NotPrepared'], reason: 'placeholders only' },
    { file: 'b.php', line: 9, tool: 'phpcs', checks: ['WordPress.Files.FileName'], reason: '' },
  ];
  const it = calibrate(summary({ exceptions }), raw({ checks: ['WordPress.DB.PreparedSQL'] }));
  assert.equal(it.weight, 60);
  assert.equal(it.where.length, 1);
  assert.equal(it.where[0].label, 'PreparedSQL.NotPrepared off: “placeholders only”');
  assert.match(it.why, /1 related check is switched off/);
});

test('an older report says what it could not check', () => {
  const it = calibrate(summary(undefined), raw({
    claims: [{ kind: 'structure', state: 'unchecked', text: 'Spread out', note: 'where the queries sit' }],
    checks: ['WordPress.DB'],
    unchecked: ['data flow'],
  }));
  assert.equal(it.unchecked, 'data flow; where the queries sit; the reasons given for switched-off checks (a report made before they were read); the project’s written guidance (a report made before it was looked for)');
});
