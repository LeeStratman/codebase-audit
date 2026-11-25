import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { readTsAliases, withoutJsonComments } from './ts-aliases.ts';

async function rootWith(fileName: string, content: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'app-viewer-aliases-'));
  await writeFile(path.join(root, fileName), content);
  return root;
}

describe('readTsAliases', () => {
  it('reads baseUrl and paths from a tsconfig with comments and trailing commas', async () => {
    const root = await rootWith('tsconfig.json', `{
      // project settings
      "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*",], }, },
    }`);

    assert.deepEqual((await readTsAliases(root)).aliases, { baseUrl: '.', paths: [{ pattern: '@/*', targets: ['src/*'] }] });
  });

  it('falls back to jsconfig.json', async () => {
    const root = await rootWith('jsconfig.json', `{ "compilerOptions": { "paths": { "~/*": ["./*"] } } }`);

    assert.deepEqual((await readTsAliases(root)).aliases, { paths: [{ pattern: '~/*', targets: ['./*'] }] });
  });

  it('reports an unreadable config as a warning and continues without aliases', async () => {
    const root = await rootWith('tsconfig.json', `{ "compilerOptions": `);

    const lookup = await readTsAliases(root);

    assert.deepEqual({ aliases: lookup.aliases, warnings: lookup.diagnostics.map((d) => d.path) }, { aliases: undefined, warnings: ['tsconfig.json'] });
  });
});

describe('withoutJsonComments', () => {
  it('leaves comment-like and comma-like text inside strings alone', () => {
    assert.deepEqual(JSON.parse(withoutJsonComments(`{ "a": "x,}y//z/*w*/" }`)), { a: 'x,}y//z/*w*/' });
  });
});
