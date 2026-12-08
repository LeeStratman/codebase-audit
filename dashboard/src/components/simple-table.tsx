// A plain read-only table: first column and any listed `text` columns align
// left, the rest (numbers) right; `wrap` columns may wrap.
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';

type Props = {
  headers: React.ReactNode[];
  rows: React.ReactNode[][];
  text?: number[];
  wrap?: number[];
  empty?: string;
  className?: string;
};

export function SimpleTable({ headers, rows, text = [], wrap = [], empty = 'None.', className }: Props) {
  if (!rows.length) return <p className="text-fine text-muted-foreground">{empty}</p>;
  const align = (i: number) => (i === 0 || text.includes(i) ? 'text-left' : 'text-right tabular-nums');
  return (
    <div className={cn('rounded-lg border', className)}>
      <Table className="text-label">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {headers.map((h, i) => <TableHead key={i} className={cn('h-8 text-label text-muted-foreground', align(i))}>{h}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, k) => (
            <TableRow key={k}>
              {r.map((c, i) => <TableCell key={i} className={cn('py-1.5', align(i), wrap.includes(i) && 'min-w-48 whitespace-normal')}>{c}</TableCell>)}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
