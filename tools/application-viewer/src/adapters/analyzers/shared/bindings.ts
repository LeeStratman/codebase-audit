import type { CallPattern, CallSiteFact, FoldedValue } from '../../../core/conventions/index.ts';
import { compareStrings } from '../../../core/model/index.ts';
import type { ElementId, ModelBuilder, RelationshipKind, SourceLocation } from '../../../core/model/index.ts';
import { joined } from './folding.ts';

/** A value not known where it is written, filled from exactly one step away when analysis finishes */
export type Hole =
  /** a function's parameter, or a property its constructor promotes (`private string $hook`) */
  | { kind: 'parameter'; owner: ElementId; index: number }
  /** a call to an in-repo helper, whose single `return` stands in for it */
  | { kind: 'return'; owner: ElementId; args: readonly BindableValue[] }
  /** `x.prop(…)` with `x: T`: the `prop` of each object literal a repo function returns as `T[]` */
  | { kind: 'descriptor'; type: ElementId; property: string };

/** A FoldedValue that may still hold holes and class lists. It never leaves the analyzers: see `settled` */
export type BindableValue =
  | Exclude<FoldedValue, { kind: 'concat' | 'call' }>
  | { kind: 'concat'; parts: BindableValue[] }
  | { kind: 'call'; callee: string; args: BindableValue[] }
  /** `self::COMPONENTS`, or array_merge() of known lists; `text` is the value as written */
  | { kind: 'list'; items: BindableValue[]; text: string }
  | { kind: 'hole'; hole: Hole; text: string };

export interface PendingFact { pattern: CallPattern; args: Readonly<Record<string, BindableValue>>; callerId: ElementId; location: SourceLocation; }

export interface PendingLink {
  kind: RelationshipKind;
  from: ElementId;
  location: SourceLocation;
  value: BindableValue;
  /** the in-repo elements a bound value names (each listed class's method, a callback's method); [] draws nothing */
  targets(bound: BindableValue): ElementId[];
}

export interface CallSiteBindings {
  /** an in-repo call (or `new`, with the constructor as target) and its positional arguments */
  record(target: ElementId, args: readonly BindableValue[], location: SourceLocation): void;
  /**
   * a function's single `return`; a second call for the same function means it has several, and none is used. A lone
   * `return` inside an `if` is still taken as the value: the function may also fall through to null, but the value
   * it does return is real
   */
  returns(owner: ElementId, value: BindableValue): void;
  /** `property` of an object literal a repo function returns as a list of `type` */
  describe(type: ElementId, property: string, value: BindableValue): void;
  defer(item: PendingFact | PendingLink): void;
  /**
   * Fills every deferred item's holes: helper returns are inlined, descriptors expanded, and parameters bound once
   * per call site of their function, all from that one site. What a call site passes is used one step only: its own
   * holes stay unknown. A site that passes nothing known, or a function with no call sites, gives the item as written. Links go to the builder; facts come back.
   */
  finish(builder: ModelBuilder): CallSiteFact[];
}

interface CallSite { args: readonly BindableValue[]; location: SourceLocation; }

const SEVERAL_RETURNS = null;

export function createCallSiteBindings(): CallSiteBindings {
  const callSites = new Map<ElementId, CallSite[]>();
  const returnValues = new Map<ElementId, BindableValue | typeof SEVERAL_RETURNS>();
  const descriptors = new Map<string, BindableValue[]>();
  const deferred: (PendingFact | PendingLink)[] = [];

  /** Inlined returns and described values are already one step away, so anything still unknown inside them stays unknown */
  function oneStep(value: BindableValue): BindableValue {
    return mapHoles(value, (hole, text) => {
      if (hole.kind === 'return') {
        const returned = returnValues.get(hole.owner);
        if (!returned) return unknown(text);
        const args = hole.args.map((arg) => (hasHoles(arg) ? settled(arg) : arg));
        return mapHoles(returned, (inner, innerText) => (inner.kind === 'parameter' && inner.owner === hole.owner && args[inner.index] ? args[inner.index]! : unknown(innerText)));
      }
      return undefined;
    });
  }

  function expandDescriptors(values: readonly BindableValue[]): BindableValue[][] {
    const hole = values.flatMap(holesIn).find((found) => found.kind === 'descriptor');
    if (hole?.kind !== 'descriptor') return [[...values]];
    const described = descriptors.get(descriptorKey(hole.type, hole.property)) ?? [];
    const fill = (replacement: (text: string) => BindableValue) => values.map((value) =>
      mapHoles(value, (found, text) => (found.kind === 'descriptor' && found.type === hole.type && found.property === hole.property ? replacement(text) : undefined)));
    if (described.length === 0) return expandDescriptors(fill(unknown));
    return described.flatMap((value) => expandDescriptors(fill(() => settledHoles(value))));
  }

  function bindParameters(values: readonly BindableValue[]): BindableValue[][] {
    const owners = new Set(values.flatMap(holesIn).flatMap((hole) => (hole.kind === 'parameter' ? [hole.owner] : [])));
    const [owner] = owners;
    const sites = owner === undefined || owners.size > 1 ? [] : [...(callSites.get(owner) ?? [])].sort((a, b) => compareLocations(a.location, b.location));
    const bound = sites.map((site) => values.map((value) => mapHoles(value, (hole) => {
      if (hole.kind !== 'parameter') return undefined;
      const arg = site.args[hole.index] && settledHoles(site.args[hole.index]!);
      return arg && arg.kind !== 'expression' ? arg : undefined;
    })));
    const results = bound.map((result) => result.map(settledHoles));
    return results.length > 0 ? results : [values.map(settledHoles)];
  }

  /** Every distinct way the values can be filled; what stays unknown becomes an expression, but class lists stay lists */
  function expand(values: readonly BindableValue[]): BindableValue[][] {
    const results = new Map<string, BindableValue[]>();
    for (const result of expandDescriptors(values.map(oneStep)).flatMap(bindParameters)) results.set(JSON.stringify(result), result);
    return [...results.values()];
  }

  return {
    record(target, args, location) {
      callSites.set(target, [...(callSites.get(target) ?? []), { args, location }]);
    },
    returns(owner, value) {
      returnValues.set(owner, returnValues.has(owner) ? SEVERAL_RETURNS : value);
    },
    describe(type, property, value) {
      const key = descriptorKey(type, property);
      descriptors.set(key, [...(descriptors.get(key) ?? []), value]);
    },
    defer(item) {
      deferred.push(item);
    },
    finish(builder) {
      const facts: CallSiteFact[] = [];
      for (const item of deferred) {
        if ('pattern' in item) {
          const keys = Object.keys(item.args);
          for (const values of expand(keys.map((key) => item.args[key]!))) {
            facts.push({ pattern: item.pattern, args: Object.fromEntries(keys.map((key, i) => [key, settled(values[i]!)])), callerId: item.callerId, location: item.location });
          }
        } else {
          const targets = new Set(expand([item.value]).flatMap(([value]) => item.targets(value!)));
          for (const to of [...targets].sort(compareStrings)) builder.addRelationship({ kind: item.kind, from: item.from, to, location: item.location });
        }
      }
      return facts;
    },
  };
}

export function hasHoles(value: BindableValue): boolean {
  return holesIn(value).length > 0;
}

/** Into the packs' type: a hole or a class list becomes the expression it was written as */
export function settled(value: BindableValue): FoldedValue {
  switch (value.kind) {
    case 'hole':
    case 'list': return { kind: 'expression', text: value.text };
    case 'concat': return { kind: 'concat', parts: value.parts.map(settled) };
    case 'call': return { kind: 'call', callee: value.callee, args: value.args.map(settled) };
    default: return value;
  }
}

/** Holes become unknown text but lists stay, so a described or inlined value can still name classes */
function settledHoles(value: BindableValue): BindableValue {
  return mapHoles(value, (_hole, text) => unknown(text));
}

function holesIn(value: BindableValue): Hole[] {
  switch (value.kind) {
    case 'hole': return [value.hole];
    case 'concat': return value.parts.flatMap(holesIn);
    case 'call': return value.args.flatMap(holesIn);
    case 'list': return value.items.flatMap(holesIn);
    default: return [];
  }
}

/** Replaces each hole the function returns a value for, then merges strings that end up side by side */
function mapHoles(value: BindableValue, replace: (hole: Hole, text: string) => BindableValue | undefined): BindableValue {
  switch (value.kind) {
    case 'hole': return replace(value.hole, value.text) ?? value;
    case 'concat': return joined(value.parts.map((part) => mapHoles(part, replace)));
    case 'call': return { ...value, args: value.args.map((arg) => mapHoles(arg, replace)) };
    case 'list': return { ...value, items: value.items.map((item) => mapHoles(item, replace)) };
    default: return value;
  }
}

function unknown(text: string): BindableValue {
  return { kind: 'expression', text };
}

function descriptorKey(type: ElementId, property: string): string {
  return `${type}\u0000${property}`;
}

function compareLocations(a: SourceLocation, b: SourceLocation): number {
  return compareStrings(a.path, b.path) || a.startLine - b.startLine || a.endLine - b.endLine;
}
