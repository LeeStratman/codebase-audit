import { matchesGlob } from 'node:path/posix';

/** Stands for a part of a called path that is only known at run time */
export const UNKNOWN_SEGMENT = '\u0000';

/** 'acme/v1/items/(?P<id>\d+)' — no leading or trailing slash */
export function normalizeRoute(route: string): string {
  return route.replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
}

/** A called path without its query string or fragment, normalized like a route */
export function normalizeCalledPath(path: string): string {
  return normalizeRoute(path.split(/[?#]/)[0]!);
}

/**
 * Whether a called path reaches a registered route. Registered routes are WordPress-style regexes whose named
 * groups (`(?P<id>\d+)`) match one segment by their own pattern; a segment of the call known only at run time
 * matches any one segment. The call may carry a base path before the route (e.g. `wp-json/`), so only the end of the
 * call has to match. A call that starts with a part known only at run time (`${root}/items`, `/${namespace}/items`)
 * may stand for any base and namespace, so only its known tail has to match the end of the route.
 */
export function routeMatches(registered: string, called: string): boolean {
  return matchScore(registered, called) !== undefined;
}

/**
 * The registered route a call reaches. When several do (`/${ns}/notes/overview` could fill a route's two groups),
 * the one whose fixed segments the call names most wins; ties go to the first in the given order.
 */
export function bestRoute(registered: readonly string[], called: string): string | undefined {
  let best: { route: string; score: number } | undefined;
  for (const route of registered) {
    const score = matchScore(route, called);
    if (score !== undefined && (best === undefined || score > best.score)) best = { route, score };
  }
  return best?.route;
}

interface RouteSegment { written: string; fixed: boolean; pattern: RegExp; }

/** How many fixed (non-group) segments of the route the call names exactly; undefined when it does not match */
function matchScore(registered: string, called: string): number | undefined {
  const route = routeSegments(normalizeRoute(registered)).map(routeSegment);
  const call = normalizeCalledPath(called).split('/');
  let aligned: { route: RouteSegment[]; call: string[] };
  if (call[0]!.startsWith(UNKNOWN_SEGMENT)) {
    const tail = [call[0]!.replace(/^\u0000+/, ''), ...call.slice(1)].filter((segment, position) => position > 0 || segment !== '');
    if (tail.length === 0 || tail.length > route.length) return undefined;
    aligned = { route: route.slice(route.length - tail.length), call: tail };
  } else {
    if (call.length < route.length) return undefined;
    aligned = { route, call: call.slice(call.length - route.length) };
  }
  let score = 0;
  for (const [position, segment] of aligned.route.entries()) {
    const written = aligned.call[position]!;
    if (!segmentMatches(segment, written)) return undefined;
    if (segment.fixed && !written.includes(UNKNOWN_SEGMENT)) score++;
  }
  return score;
}

function segmentMatches(segment: RouteSegment, called: string): boolean {
  if (called === UNKNOWN_SEGMENT) return true;
  if (!called.includes(UNKNOWN_SEGMENT)) return segment.pattern.test(called);
  if (!segment.fixed) return true;
  const known = called.split(UNKNOWN_SEGMENT).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${known.join('.*')}$`).test(segment.written);
}

function routeSegment(written: string): RouteSegment {
  const fixed = !/\(\?P?</.test(written);
  return { written, fixed, pattern: new RegExp(`^${routeRegexSource(written)}$`) };
}

/** Split on '/' outside parentheses, so a group like `(?P<path>[a-z/]+)` stays one segment */
function routeSegments(route: string): string[] {
  const segments = [''];
  let depth = 0;
  for (let i = 0; i < route.length; i++) {
    const char = route[i]!;
    if (char === '\\') segments[segments.length - 1] += char + (route[++i] ?? '');
    else if (char === '/' && depth === 0) segments.push('');
    else {
      if (char === '(') depth++;
      else if (char === ')') depth--;
      segments[segments.length - 1] += char;
    }
  }
  return segments;
}

/** Fixed text is escaped; each named group keeps its own pattern, or matches any one segment if JS can't read it */
function routeRegexSource(route: string): string {
  let source = '';
  for (let i = 0; i < route.length; i++) {
    const open = route.startsWith('(?P<', i) ? 4 : route.startsWith('(?<', i) ? 3 : 0;
    if (open > 0) {
      const close = closingParenthesis(route, i);
      const body = route.slice(i + open, close);
      source += `(?:${groupPattern(body.slice(body.indexOf('>') + 1))})`;
      i = close;
    } else {
      source += route[i]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return source;
}

function groupPattern(pattern: string): string {
  try {
    new RegExp(pattern);
    return pattern;
  } catch {
    return '[^/]+';
  }
}

function closingParenthesis(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return text.length;
}

/** A config `calls` glob against a registered route; a leading '/' is allowed, since routes are shown with one */
export function routeGlobMatches(glob: string, route: string): boolean {
  return matchesGlob(route, glob.replace(/^\/+/, ''));
}
