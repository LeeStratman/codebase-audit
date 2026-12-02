// A file path that opens the file as it was at the commit a run audited. The
// code viewer (public/legacy/codeview.js) opens from any button.file-link.
import { cn } from '@/lib/utils';

type Props = { file: string; line?: number | string | null; target?: string | null; run?: string | null; className?: string };

export function FileLink({ file, line, target, run, className }: Props) {
  const text = `${file}${line != null ? `:${line}` : ''}`;
  const cls = cn('font-mono text-[12.5px] break-all', className);
  if (!target || !run || !file) return <span className={cls} title={file}>{text}</span>;
  return (
    <button
      type="button"
      title={`Show ${file}`}
      className={cn('file-link cursor-pointer text-left text-link underline decoration-link/40 underline-offset-2 hover:decoration-current', cls)}
      data-target={target}
      data-run={run}
      data-file={file}
      data-line={line ?? undefined}
    >
      {text}
    </button>
  );
}
