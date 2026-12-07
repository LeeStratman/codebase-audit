import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { genericPack } from './generic.ts';
import { interpretAll, selectPacks } from './packs.ts';
import { at, concat, expression, fact, plugin, str } from './test-support/facts.ts';
import type { ManifestFact } from './types.ts';
import { REMOTE_REQUESTS } from './wordpress/patterns.ts';

const FETCH = genericPack.callPatterns.find((pattern) => pattern.callee.name === 'fetch')!;
const CURL = genericPack.callPatterns.find((pattern) => pattern.callee.name === 'curl_init')!;

describe('genericPack', () => {
  it('turns calls to absolute URLs into services by host, and ignores relative or unknown URLs', () => {
    const calls = [
      fact(FETCH, { 0: concat(str('https://API.example.com/v1/'), expression('id')) }, 'src/a.ts', 'ts:src/a.ts'),
      fact(CURL, { 0: str('http://legacy.example.org:8080/x') }),
      fact(FETCH, { 0: str('/wp-json/acme/v1/items') }, 'src/a.ts', 'ts:src/a.ts'),
      fact(FETCH, { 0: expression('url') }, 'src/a.ts', 'ts:src/a.ts'),
    ];

    const facts = genericPack.interpret({ manifests: [], calls, files: [] });

    assert.deepEqual(facts.services.map((service) => service.host), ['api.example.com', 'legacy.example.org']);
  });

  it('draws known service SDKs as external systems and other Composer packages as libraries by namespace', () => {
    const manifests: ManifestFact[] = [
      { kind: 'npm-package', path: 'package.json', name: 'x', dependencies: ['@stripe/stripe-js', 'react'], entries: [], workspaces: [], location: at('package.json') },
      {
        kind: 'composer-package', path: 'composer.json', name: 'acme/shop', requires: [], autoload: [], location: at('composer.json'),
        locked: [{ name: 'stripe/stripe-php', namespaces: ['Stripe\\'] }, { name: 'monolog/monolog', namespaces: ['Monolog\\'] }],
      },
    ];

    const facts = genericPack.interpret({ manifests, calls: [], files: [] });

    assert.deepEqual(facts.externalGroups, [
      { language: 'ts', prefix: '@stripe/stripe-js', as: { system: 'Stripe' } },
      { language: 'php', prefix: 'Stripe\\', as: { system: 'Stripe' } },
      { language: 'php', prefix: 'Monolog\\', as: { library: 'monolog/monolog' } },
    ]);
  });
});

describe('selectPacks', () => {
  it('always includes the generic pack, and the WordPress pack only for WordPress code', () => {
    assert.deepEqual(
      [selectPacks([]), selectPacks([plugin('Acme', 'acme.php')])].map((packs) => packs.map((pack) => pack.id)),
      [['generic'], ['wordpress', 'generic']],
    );
  });
});

describe('interpretAll', () => {
  it('gives each pack only its own calls and merges what they find, sorted by location', () => {
    const calls = [
      fact(REMOTE_REQUESTS[0]!, { 0: str('https://b.example.com') }, 'acme.php', 'php:acme.php', 9),
      fact(CURL, { 0: str('https://a.example.com') }, 'acme.php', 'php:acme.php', 2),
    ];
    const manifests = [plugin('Acme', 'acme.php')];

    const facts = interpretAll(selectPacks(manifests), { manifests, calls, files: [] });

    assert.deepEqual(facts.services.map((service) => `${service.location.startLine} ${service.host}`), ['2 a.example.com', '9 b.example.com']);
    assert.equal(facts.systemName, 'Acme');
  });
});
