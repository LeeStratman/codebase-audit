import type { Node, Tree } from 'web-tree-sitter';
import type { ParseDiagnostic, SourceLocation } from '../../../core/model/index.ts';

/** Identifies a node across parses of the same text (`node.id` is a memory address and changes on every parse) */
export type SyntaxKey = string;

export function syntaxKey(node: Node): SyntaxKey {
  return `${node.startIndex}:${node.endIndex}:${node.type}`;
}

export function locationOf(node: Node, path: string): SourceLocation {
  return { path, startLine: node.startPosition.row + 1, endLine: node.endPosition.row + 1 };
}

export function lineCount(content: string): number {
  if (content.length === 0) return 0;
  const newlines = content.match(/\n/g)?.length ?? 0;
  return content.endsWith('\n') ? newlines : newlines + 1;
}

/** How one language marks what a line count should skip or condense */
export interface CodeLineRules {
  isComment(node: Node): boolean;
  /** array and object literals, which may be condensed when they only declare data */
  isCollection(node: Node): boolean;
  /** closures, arrow functions, methods: a collection holding one is code, not data */
  isFunctionBody(node: Node): boolean;
}

/**
 * Lines a reader counts as code: rows that hold a token other than a comment, so comments and blank lines are left
 * out. With `condenseData`, an outermost collection with no function inside (a route table, a settings schema)
 * counts its opening row and the row where each of its entries starts, however many rows the entries span.
 */
export function codeLines(node: Node, rules: CodeLineRules, condenseData: boolean): number {
  const rows = new Set<number>();
  const pending: Node[] = [node];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (rules.isComment(current)) continue;
    if (condenseData && rules.isCollection(current) && !containsFunction(current, rules)) {
      rows.add(current.startPosition.row);
      for (const entry of current.namedChildren) if (!rules.isComment(entry)) rows.add(entry.startPosition.row);
    } else if (current.childCount === 0) {
      addTokenRows(rows, current);
    } else {
      pending.push(...current.children);
    }
  }
  return rows.size;
}

function containsFunction(collection: Node, rules: CodeLineRules): boolean {
  for (const node of descendants(collection)) if (rules.isFunctionBody(node)) return true;
  return false;
}

/** A token spanning rows (a multi-line string, JSX text) counts each row it has text on */
function addTokenRows(rows: Set<number>, token: Node): void {
  token.text.split('\n').forEach((line, offset) => {
    if (line.trim() !== '') rows.add(token.startPosition.row + offset);
  });
}

/** Every descendant (including the node itself) in source order, without recursion */
export function* descendants(node: Node): Generator<Node> {
  const pending: Node[] = [node];
  while (pending.length > 0) {
    const current = pending.pop()!;
    yield current;
    const children = current.children;
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
  }
}

/** 1 + number of decision points anywhere inside the node */
export function cyclomaticComplexity(node: Node, isDecisionPoint: (candidate: Node) => boolean): number {
  let decisions = 0;
  for (const candidate of descendants(node)) if (isDecisionPoint(candidate)) decisions++;
  return 1 + decisions;
}

/** One diagnostic per file, pointing at the first syntax error, so a broken file is visible but not noisy */
export function syntaxDiagnostic(tree: Tree, path: string): ParseDiagnostic | undefined {
  if (!tree.rootNode.hasError) return undefined;
  for (const node of descendants(tree.rootNode)) {
    if (node.type === 'ERROR' || node.isMissing) {
      return { path, line: node.startPosition.row + 1, message: 'Syntax error; analysis of this file may be incomplete' };
    }
  }
  return { path, message: 'Syntax error; analysis of this file may be incomplete' };
}
