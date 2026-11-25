import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readManifests } from './manifest-reader.ts';

const php = (path: string, content: string) => ({ path, language: 'php' as const, content });

describe('readManifests', () => {
  it('reads a plugin name from a PHP header comment', () => {
    const { facts } = readManifests([], [php('acme.php', '<?php\n/**\n * Plugin Name: Acme Donations\n * Version: 1.0\n */')]);

    assert.deepEqual(facts, [{ kind: 'wp-plugin', path: 'acme.php', name: 'Acme Donations', location: { path: 'acme.php', startLine: 3, endLine: 3 } }]);
  });

  it('ignores PHP files without a plugin header', () => {
    assert.deepEqual(readManifests([], [php('inc/a.php', '<?php // Plugin helpers')]).facts, []);
  });

  it('reads a theme name from style.css', () => {
    const { facts } = readManifests([{ path: 'theme/style.css', content: '/*\nTheme Name: Acme Theme\n*/' }], []);

    assert.equal(facts[0]?.kind === 'wp-theme' && facts[0].name, 'Acme Theme');
  });

  it('reads every script a block declares, string or list', () => {
    const content = JSON.stringify({ name: 'acme/cart', editorScript: 'file:./index.js', viewScript: ['file:./view.js', 'acme-shared'], render: 'file:./render.php' });

    const [fact] = readManifests([{ path: 'src/cart/block.json', content }], []).facts;

    assert.deepEqual(fact?.kind === 'block' && { scripts: fact.scripts, render: fact.render }, {
      scripts: [{ field: 'editorScript', ref: 'file:./index.js' }, { field: 'viewScript', ref: 'file:./view.js' }, { field: 'viewScript', ref: 'acme-shared' }],
      render: 'file:./render.php',
    });
  });

  it('lists npm dependencies and entry points', () => {
    const content = JSON.stringify({ name: 'acme', main: 'src/index.js', dependencies: { react: '1' }, devDependencies: { '@wordpress/scripts': '1' } });

    const [fact] = readManifests([{ path: 'package.json', content }], []).facts;

    assert.deepEqual(fact?.kind === 'npm-package' && [fact.dependencies, fact.entries], [['@wordpress/scripts', 'react'], ['src/index.js']]);
  });

  it('maps each locked Composer package to the namespaces it autoloads', () => {
    const lock = JSON.stringify({ packages: [{ name: 'stripe/stripe-php', autoload: { 'psr-4': { 'Stripe\\': 'lib/' } } }] });

    const [fact] = readManifests([{ path: 'composer.json', content: JSON.stringify({ require: { 'stripe/stripe-php': '^10' } }) }, { path: 'composer.lock', content: lock }], []).facts;

    assert.deepEqual(fact?.kind === 'composer-package' && fact.locked, [{ name: 'stripe/stripe-php', namespaces: ['Stripe\\'] }]);
  });

  it('turns malformed JSON into a warning instead of failing', () => {
    const result = readManifests([{ path: 'block.json', content: '{ nope' }], []);

    assert.deepEqual([result.facts.length, result.diagnostics.length], [0, 1]);
  });
});
