// A plain read-only table: first column and any listed `text` columns align
// left, the rest (numbers) right; `wrap` columns may wrap. Inside a TableCap
// (a repository card), it shows the first few rows and folds the rest.
import { createContext, useContext } from 'react';

import { ShowMore } from '@/components/show-more';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';

/** Default row cap for the tables inside it; no cap when absent. */
export const TableCap = createContext<number | undefined>(undefined);

type Props = {
  headers: React.ReactNode[];
  rows: React.ReactNode[][];
  text?: number[];
  wrap?: number[];
  empty?: string;
  className?: string;
  /** undefined: use the surrounding TableCap. A number: this cap. null: never cap. */
  limit?: number | null;
};

export function SimpleTable({ headers, rows, text = [], wrap = [], empty = 'None.', className, limit }: Props) {
  const inherited = useContext(TableCap);
  if (!rows.length) return <p className="text-fine text-muted-foreground">{empty}</p>;
  const cap = limit === undefined ? inherited : limit ?? undefined;
  const align = (i: number) => (i === 0 || text.includes(i) ? 'text-left' : 'text-right tabular-nums');
  return (
    <ShowMore items={rows} mode={{ kind: 'all', cap: cap ?? rows.length }}>
      {(shown) => (
        <div className={cn('rounded-lg border', className)}>
          <Table className="text-label">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                {headers.map((h, i) => <TableHead key={i} className={cn('h-8 text-label text-muted-foreground', align(i))}>{h}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r, k) => (
                <TableRow key={k}>
                  {r.map((c, i) => <TableCell key={i} className={cn('py-1.5', align(i), wrap.includes(i) && 'min-w-48 whitespace-normal')}>{c}</TableCell>)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </ShowMore>
  );
}
