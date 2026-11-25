/** Hit count per executable line, for each file path exactly as the coverage report wrote it */
export type RawCoverage = Map<string, Map<number, number>>;

export interface ParsedCoverage {
  files: RawCoverage;
  /** when the tests ran, if the format records it (Clover does; LCOV does not) */
  generatedAt?: Date;
}

/** Clover XML (PHPUnit `--coverage-clover`, Jest/Istanbul `clover`) or LCOV (`lcov.info`), told apart by content */
export function parseCoverage(text: string): ParsedCoverage {
  return text.trimStart().startsWith('<') ? parseClover(text) : parseLcov(text);
}

/**
 * Only `stmt` and `cond` lines are executable code; a `method` line marks a declaration and repeats its call count.
 * Istanbul writes a file's full path in `path` and its bare name in `name`; PHPUnit writes the full path in `name`.
 */
export function parseClover(xml: string): ParsedCoverage {
  const files: RawCoverage = new Map();
  for (const [, attributes, body] of xml.matchAll(/<file\b([^>]*)>([\s\S]*?)<\/file>/g)) {
    const filePath = attributeOf(attributes!, 'path') ?? attributeOf(attributes!, 'name');
    if (!filePath) continue;
    const lines = files.get(filePath) ?? new Map<number, number>();
    for (const [, lineAttributes] of body!.matchAll(/<line\b([^>]*)\/?>/g)) {
      const type = attributeOf(lineAttributes!, 'type');
      if (type !== 'stmt' && type !== 'cond') continue;
      addHits(lines, Number(attributeOf(lineAttributes!, 'num')), Number(attributeOf(lineAttributes!, 'count')));
    }
    files.set(filePath, lines);
  }
  const generated = Number(attributeOf(xml.match(/<coverage\b([^>]*)>/)?.[1] ?? '', 'generated'));
  return Number.isFinite(generated) && generated > 0 ? { files, generatedAt: new Date(toMilliseconds(generated)) } : { files };
}

/** PHPUnit writes Unix seconds, Istanbul writes milliseconds; seconds stay below 10¹¹ until the year 5138 */
function toMilliseconds(timestamp: number): number {
  return timestamp < 1e11 ? timestamp * 1000 : timestamp;
}

/** `SF:` starts a file, `DA:line,hits` records a line, `end_of_record` ends the file */
export function parseLcov(text: string): ParsedCoverage {
  const files: RawCoverage = new Map();
  let current: Map<number, number> | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('SF:')) {
      const filePath = line.slice(3).trim();
      current = files.get(filePath) ?? new Map();
      files.set(filePath, current);
    } else if (line.startsWith('DA:') && current) {
      const [lineNumber, hits] = line.slice(3).split(',');
      addHits(current, Number(lineNumber), Number(hits));
    } else if (line.trim() === 'end_of_record') {
      current = undefined;
    }
  }
  return { files };
}

function addHits(lines: Map<number, number>, lineNumber: number, hits: number): void {
  if (!Number.isInteger(lineNumber) || !Number.isFinite(hits)) return;
  lines.set(lineNumber, Math.max(lines.get(lineNumber) ?? 0, hits));
}

function attributeOf(attributes: string, name: string): string | undefined {
  const value = attributes.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
  return value === undefined ? undefined : decodeXmlEntities(value);
}

function decodeXmlEntities(value: string): string {
  return value.replace(/&(lt|gt|quot|apos|amp);/g, (_, entity: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[entity]!);
}
