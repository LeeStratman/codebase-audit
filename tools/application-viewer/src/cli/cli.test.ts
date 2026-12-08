import assert from 'node:assert/strict';
import { access, cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { EXIT_FAILURE, EXIT_SUCCESS, main, USAGE } from './cli.ts';
import { CONFIG_FILE_NAME } from './config.ts';
import { DEFAULT_DEPENDENCIES } from './run.ts';
import type { RunDependencies } from './run.ts';

const FIXTURE = new URL('./test-fixtures/wp-plugin/', import.meta.url);
const TEST_DEPENDENCIES: RunDependencies = {
  ...DEFAULT_DEPENDENCIES,
  loadViewerAssets: async () => ({ script: '', styles: '' }),
  toolVersion: async () => '9.9.9-test',
};

async function runCli(args: string[]) {
  const output = { stdout: '', stderr: '' };
  const code = await main(args, { stdout: (text) => { output.stdout += text; }, stderr: (text) => { output.stderr += text; } }, TEST_DEPENDENCIES);
  return { code, ...output };
}

async function copyOfFixture(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'app-viewer-cli-'));
  await cp(FIXTURE, root, { recursive: true });
  return root;
}

describe('command line', () => {
  it('prints usage for --help', async () => {
    assert.deepEqual(await runCli(['--help']), { code: EXIT_SUCCESS, stdout: `${USAGE}\n`, stderr: '' });
  });

  it('prints the tool version for --version', async () => {
    assert.equal((await runCli(['-v'])).stdout, '9.9.9-test\n');
  });

  it('fails on unknown options', async () => {
    const result = await runCli(['--bogus']);

    assert.deepEqual({ code: result.code, firstLine: result.stderr.split('\n')[0] }, { code: EXIT_FAILURE, firstLine: 'Unexpected arguments: --bogus' });
  });

  it('fails on a repo path that does not exist, without creating it', async () => {
    const missing = path.join(tmpdir(), 'app-viewer-does-not-exist', 'repo');

    const result = await runCli([missing]);

    await assert.rejects(access(missing));
    assert.deepEqual({ code: result.code, stderr: result.stderr }, { code: EXIT_FAILURE, stderr: `Repository folder not found: ${missing}\n` });
  });

  it('reports an invalid config without a stack trace', async () => {
    const root = await copyOfFixture();
    await writeFile(path.join(root, CONFIG_FILE_NAME), JSON.stringify({ output: '../x.html' }));

    const result = await runCli([root]);

    assert.deepEqual({ code: result.code, stderr: result.stderr }, { code: EXIT_FAILURE, stderr: `${CONFIG_FILE_NAME} is invalid:\n  - "output" must be a relative path inside the repo\n` });
  });

  it('refuses to overwrite an existing file that is not a report', async () => {
    const root = await copyOfFixture();
    await writeFile(path.join(root, CONFIG_FILE_NAME), JSON.stringify({ output: 'docs/index.html' }));
    await cp(path.join(root, 'my-plugin.php'), path.join(root, 'docs', 'index.html'));

    const result = await runCli([root]);

    assert.equal(result.code, EXIT_FAILURE);
    assert.match(await readFile(path.join(root, 'docs', 'index.html'), 'utf8'), /Plugin Name: Fixture Shop/);
  });

  it('prints the summary as JSON for --json, with the same counts as the text summary', async () => {
    const root = await copyOfFixture();
    const text = await runCli([root]);

    const result = await runCli(['--json', root]);
    const summary = JSON.parse(result.stdout) as Record<string, unknown> & { issueCounts: Record<string, number>; issues: { kind: string }[] };

    assert.equal(result.code, EXIT_SUCCESS);
    assert.deepEqual(
      { schemaVersion: summary.schemaVersion, toolVersion: summary.toolVersion, reportPath: summary.reportPath, issues: summary.issues.length },
      { schemaVersion: 3, toolVersion: '9.9.9-test', reportPath: path.join(root, 'reports', 'map.html'), issues: Object.values(summary.issueCounts).reduce((a, b) => a + b, 0) },
    );
    assert.match(text.stdout, new RegExp(`${summary.issueCounts.cycle} circular dependencies, ${summary.issueCounts['boundary-violation']} boundary violations`));
    assert.match(String(summary.configFingerprint), /^[0-9a-f]{64}$/);
  });

  it('accepts --json after the repo path, but not a second path', async () => {
    const root = await copyOfFixture();

    assert.equal((await runCli([root, '--json'])).code, EXIT_SUCCESS);
    assert.equal((await runCli(['--json', root, root])).code, EXIT_FAILURE);
  });

  it('overwrites its own previous report and exits successfully', async () => {
    const root = await copyOfFixture();

    await runCli([root]);
    const second = await runCli([root]);

    assert.deepEqual({ code: second.code, firstLine: second.stdout.split('\n')[0] }, { code: EXIT_SUCCESS, firstLine: `Report written to ${path.join(root, 'reports', 'map.html')}` });
  });
});
