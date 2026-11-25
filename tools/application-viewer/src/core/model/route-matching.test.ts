import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bestRoute, routeMatches, UNKNOWN_SEGMENT } from './route-matching.ts';

describe('routeMatches', () => {
  it('matches the same route with or without slashes', () => {
    assert.ok(routeMatches('acme/v1/items', '/acme/v1/items/'));
  });

  it('matches a named group against one path segment', () => {
    assert.ok(routeMatches('acme/v1/items/(?P<id>[\\d]+)', '/acme/v1/items/42'));
  });

  it('does not let a named group span several segments', () => {
    assert.ok(!routeMatches('acme/v1/items/(?P<id>\\d+)', '/acme/v1/items/4/2'));
  });

  it('matches an unknown part of the call against a named group', () => {
    assert.ok(routeMatches('acme/v1/items/(?P<id>\\d+)', `/acme/v1/items/${UNKNOWN_SEGMENT}`));
  });

  it('allows a base path before the route and ignores the query', () => {
    assert.ok(routeMatches('acme/v1/items', '/wp-json/acme/v1/items?per_page=5'));
  });

  it('does not match a route that only shares a prefix', () => {
    assert.ok(!routeMatches('acme/v1/items', '/acme/v1/items-archive'));
  });

  it('matches a call whose base and namespace are known only at run time by its known tail', () => {
    assert.ok(routeMatches('acme/v1/internal/overview', `/${UNKNOWN_SEGMENT}/internal/overview`));
    assert.ok(routeMatches('acme/v1/internal/overview', `${UNKNOWN_SEGMENT}internal/overview`));
  });

  it('does not match a run-time base whose known tail is not the end of the route', () => {
    assert.ok(!routeMatches('acme/v1/internal/overview', `/${UNKNOWN_SEGMENT}/internal`));
    assert.ok(!routeMatches('acme/v1/items', `/${UNKNOWN_SEGMENT}/acme/v1/items/extra`));
  });

  it('does not let a known path without the namespace match', () => {
    assert.ok(!routeMatches('acme/v1/internal/overview', '/internal/overview'));
  });

  it('keeps a named group with a slash in its pattern as one segment', () => {
    assert.ok(routeMatches('acme/v1/files/(?P<path>[a-z/]+)/raw', '/acme/v1/files/x/raw'));
  });

  it('holds a named group to its own pattern', () => {
    assert.ok(!routeMatches('acme/v1/items/(?P<id>\\d+)', '/acme/v1/items/announce'));
  });

  it('matches a partly known segment against a fixed one by its known text', () => {
    assert.ok(routeMatches('acme/v1/items-archive', `/acme/v1/items-${UNKNOWN_SEGMENT}`));
  });
});

describe('bestRoute', () => {
  const ROUTES = ['acme/v1/internal/notes/(?P<post>\\d+)/(?P<note>[a-z]+)', 'acme/v1/internal/overview'];

  it('prefers the route whose fixed segments the call names over one whose groups it could fill', () => {
    assert.equal(bestRoute(ROUTES, `/${UNKNOWN_SEGMENT}/internal/overview`), 'acme/v1/internal/overview');
  });

  it('falls back to a route the call reaches only through its groups', () => {
    assert.equal(bestRoute(ROUTES, `/${UNKNOWN_SEGMENT}/internal/notes/4/${UNKNOWN_SEGMENT}`), ROUTES[0]);
  });

  it('finds nothing when no route matches', () => {
    assert.equal(bestRoute(ROUTES, '/acme/v1/missing'), undefined);
  });
});
