import { compareStrings } from '../model/index.ts';

/** Adjacency lists; neighbors must be sorted for deterministic results */
export type Graph<T extends string> = ReadonlyMap<T, readonly T[]>;

/**
 * Strongly connected components with more than one node — every group of mutually dependent nodes.
 * Each component is sorted; components are ordered by their lowest node.
 */
export function cyclicComponents<T extends string>(graph: Graph<T>): T[][] {
  return new TarjanSearch(graph).run();
}

/** Breadth-first search for the shortest loop that starts and ends at `start`, staying inside `allowed` */
export function shortestLoop<T extends string>(graph: Graph<T>, start: T, allowed: ReadonlySet<T>): T[] {
  const previous = new Map<T, T>();
  const queue: T[] = [start];

  for (let head = 0; head < queue.length; head++) {
    const node = queue[head]!;
    for (const next of graph.get(node) ?? []) {
      if (!allowed.has(next)) continue;
      if (next === start) return pathBackTo(start, node, previous);
      if (previous.has(next)) continue;
      previous.set(next, node);
      queue.push(next);
    }
  }
  return [];
}

function pathBackTo<T extends string>(start: T, last: T, previous: ReadonlyMap<T, T>): T[] {
  const path: T[] = [last];
  while (path[0] !== start) path.unshift(previous.get(path[0]!)!);
  return path;
}

interface SearchFrame<T> { node: T; neighborCursor: number; }

/** Tarjan's algorithm, iterative so deep dependency chains cannot overflow the call stack */
class TarjanSearch<T extends string> {
  private readonly index = new Map<T, number>();
  private readonly lowLink = new Map<T, number>();
  private readonly stack: T[] = [];
  private readonly onStack = new Set<T>();
  private readonly components: T[][] = [];
  private readonly graph: Graph<T>;

  constructor(graph: Graph<T>) {
    this.graph = graph;
  }

  run(): T[][] {
    for (const node of [...this.graph.keys()].sort(compareStrings)) {
      if (!this.index.has(node)) this.visit(node);
    }
    return this.components.sort((a, b) => compareStrings(a[0]!, b[0]!));
  }

  private visit(root: T): void {
    const frames: SearchFrame<T>[] = [this.open(root)];
    while (frames.length > 0) {
      const frame = frames.at(-1)!;
      const next = this.graph.get(frame.node)?.[frame.neighborCursor++];
      if (next === undefined) {
        frames.pop();
        this.close(frame.node, frames.at(-1)?.node);
      } else if (!this.index.has(next)) {
        frames.push(this.open(next));
      } else if (this.onStack.has(next)) {
        this.lowerLink(frame.node, this.index.get(next)!);
      }
    }
  }

  private open(node: T): SearchFrame<T> {
    this.index.set(node, this.index.size);
    this.lowLink.set(node, this.index.get(node)!);
    this.stack.push(node);
    this.onStack.add(node);
    return { node, neighborCursor: 0 };
  }

  private close(node: T, parent: T | undefined): void {
    if (parent !== undefined) this.lowerLink(parent, this.lowLink.get(node)!);
    if (this.lowLink.get(node) === this.index.get(node)) this.popComponent(node);
  }

  private popComponent(root: T): void {
    const component: T[] = [];
    let member: T;
    do {
      member = this.stack.pop()!;
      this.onStack.delete(member);
      component.push(member);
    } while (member !== root);
    if (component.length > 1) this.components.push(component.sort(compareStrings));
  }

  private lowerLink(node: T, candidate: number): void {
    this.lowLink.set(node, Math.min(this.lowLink.get(node)!, candidate));
  }
}
