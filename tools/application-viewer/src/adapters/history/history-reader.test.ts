import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { couplingUnits } from '../../core/detectors/index.ts';
import { addAll, buildModel, fileInput, symbolInput } from '../../core/test-support/model-fixture.ts';
import { readChangeHistory } from './history-reader.ts';

const a = symbolInput('src/A.php', 'A', { kind: 'class' });
const b = symbolInput('src/B.php', 'B', { kind: 'class' });
const model = buildModel((builder) => addAll(builder, [fileInput('src/A.php'), fileInput('src/B.php'), a, b]));
const units = couplingUnits(model);

const skipped = { sweeps: 2, hubFiles: ['plugin.php'], maxFilesPerCommit: 20, hubShare: 0.25 };

describe('change history reader', () => {
  let root: string;
  before(async () => { root = await mkdtemp(path.join(tmpdir(), 'history-')); });
  after(async () => { await rm(root, { recursive: true, force: true }); });

  const write = (content: unknown) => writeFile(path.join(root, 'history.json'), typeof content === 'string' ? content : JSON.stringify(content));

  it('turns each commit\'s files into the classes they declare, skipping files that were not analyzed', async () => {
    await write({
      schemaVersion: 1, window: { since: '2025-12-08', until: '2026-12-08' }, skipped,
      commits: [{ sha: '1', files: ['src/A.php', 'src/B.php'] }, { sha: '2', files: ['src/A.php'] }, { sha: '3', files: ['README.md'] }],
    });
    const result = await readChangeHistory(root, root, 'history.json', units);
    assert.equal(result.status, 'read');
    if (result.status !== 'read') return;
    assert.deepEqual(result.history.commits, [new Set([a.id, b.id]), new Set([a.id])]);
    assert.deepEqual([...result.history.changeCounts], [[a.id, 2], [b.id, 1]]);
    assert.deepEqual(result.history.skipped, skipped);
  });

  it('reports not measured, without a warning, when no history is configured', async () => {
    const result = await readChangeHistory(root, root, undefined, units);
    assert.equal(result.status, 'not-measured');
    assert.deepEqual(result.diagnostics, []);
  });

  it('warns about a history file in the wrong format', async () => {
    await write({ schemaVersion: 9 });
    const result = await readChangeHistory(root, root, 'history.json', units);
    assert.equal(result.status, 'not-measured');
    assert.equal(result.diagnostics.length, 1);
  });

  it('warns about a history file that is not JSON', async () => {
    await write('not json');
    const result = await readChangeHistory(root, root, 'history.json', units);
    assert.equal(result.status === 'not-measured' && result.reason, 'The change history is not JSON; coupling was not measured');
  });
});
