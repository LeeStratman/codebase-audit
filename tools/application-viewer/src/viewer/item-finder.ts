import { compareStrings } from '../core/model/ids.ts';
import type { ElementId, ElementKind } from '../core/model/index.ts';
import { focusTarget } from './exploration.ts';
import type { ReportIndex } from './report-index.ts';

export interface FindMatch {
  /** the element whose name matched */
  id: ElementId;
  /** the box to go to: the element, or the class a method or property is listed in */
  target: ElementId;
  name: string;
  kind: ElementKind;
  /** names from the root down to the parent, e.g. "Example Plugin › Admin › class-cart.php"; empty for a root */
  path: string;
}

export interface ItemFinder {
  /**
   * Case-insensitive matches on name, then qualified name: exact, then prefix, then substring; ties by path, then
   * name. Empty for a blank query; at most `limit` results.
   */
  find(query: string, limit: number): FindMatch[];
}

/** Exact name, name prefix, name substring, qualified-name substring */
type Rank = 0 | 1 | 2 | 3;

/** Lower-cases every name once, up front */
export function createItemFinder(index: ReportIndex): ItemFinder {
  const searchable = index.data.elements.map((element) => ({ element, name: element.name.toLowerCase(), qualified: element.qualifiedName.toLowerCase() }));
  const pathOf = (id: ElementId) => index.ancestorsOrSelf(id).slice(1).reverse().map((ancestor) => index.element(ancestor)!.name).join(' › ');
  return {
    find(query, limit) {
      const needle = query.trim().toLowerCase();
      if (needle === '') return [];
      const ranked = searchable.flatMap(({ element, name, qualified }) => {
        const rank = rankOf(needle, name, qualified);
        return rank === undefined ? [] : [{ element, rank, path: pathOf(element.id) }];
      });
      ranked.sort((a, b) => a.rank - b.rank || compareStrings(a.path, b.path) || compareStrings(a.element.name, b.element.name));
      return ranked.slice(0, limit).map(({ element, path }) => ({
        id: element.id, target: focusTarget(index, element.id), name: element.name, kind: element.kind, path,
      }));
    },
  };
}

function rankOf(needle: string, name: string, qualified: string): Rank | undefined {
  if (name === needle) return 0;
  if (name.startsWith(needle)) return 1;
  if (name.includes(needle)) return 2;
  if (qualified.includes(needle)) return 3;
  return undefined;
}
