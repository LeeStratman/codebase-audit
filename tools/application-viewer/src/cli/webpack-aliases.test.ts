import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from './config.ts';
import type { ViewerConfig } from './config.ts';
import { readWebpackAliases, webpackAliases } from './webpack-aliases.ts';

const CONFIG = `const path = require('path')
module.exports = {
  resolve: {
    extensions: ['.js'],
    alias: {
      '@shared': path.resolve(__dirname, 'shared'),
      "@apps": path.join(__dirname, 'apps', "main"),
      utils$: path.resolve( __dirname , 'shared/utils/index.js' , ),
      '@copy': './copy',
      '@up': path.resolve(__dirname, '../outside'),
      '@abs': path.resolve('/etc'),
      react: path.resolve(__dirname, 'node_modules/react'),
    },
  },
}`;

describe('webpackAliases', () => {
  it('reads path.resolve, path.join and relative-string aliases, relative to the config folder', () => {
    assert.deepEqual(webpackAliases(CONFIG, 'client'), [
      ['@shared', 'client/shared'],
      ['@apps', 'client/apps/main'],
      ['utils$', 'client/shared/utils/index.js'],
      ['@copy', 'client/copy'],
      ['@up', 'outside'],
      ['react', 'client/node_modules/react'],
    ]);
  });

  it('drops aliases that point outside the analysis root', () => {
    assert.deepEqual(webpackAliases(`module.exports = { resolve: { alias: { '@x': path.resolve(__dirname, '../../x') } } }`, 'client'), []);
  });

  it('ignores a file with no alias object', () => {
    assert.deepEqual(webpackAliases(`module.exports = { entry: './index.js' }`, ''), []);
  });
});

describe('readWebpackAliases', () => {
  it('scopes each config\'s aliases to its own folder, outside excluded folders', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'app-viewer-webpack-'));
    await mkdir(path.join(root, 'client'), { recursive: true });
    await mkdir(path.join(root, 'node_modules', 'lib'), { recursive: true });
    await writeFile(path.join(root, 'client', 'webpack.config.js'), `module.exports = { resolve: { alias: { '@shared': path.resolve(__dirname, 'shared'), 'one$': './one.js' } } }`);
    await writeFile(path.join(root, 'webpack.prod.config.js'), `module.exports = { resolve: { alias: { '@views': path.resolve(__dirname, 'views') } } }`);
    await writeFile(path.join(root, 'node_modules', 'lib', 'webpack.config.js'), `module.exports = { resolve: { alias: { '@lib': './lib' } } }`);

    const { scoped } = await readWebpackAliases(root, structuredClone(DEFAULT_CONFIG) as ViewerConfig);

    assert.deepEqual(scoped, [
      { root: 'client', paths: [
        { pattern: '@shared', targets: ['client/shared'] },
        { pattern: '@shared/*', targets: ['client/shared/*'] },
        { pattern: 'one', targets: ['client/one.js'] },
      ] },
      { root: '', paths: [{ pattern: '@views', targets: ['views'] }, { pattern: '@views/*', targets: ['views/*'] }] },
    ]);
  });
});
