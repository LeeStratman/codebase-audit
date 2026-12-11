// A file path that opens the file, as it was at the commit a run audited, in
// the code viewer. Without a target and run it's plain text: files that may
// hold a secret are never opened on screen.
import { useOpenFile } from '@/components/code-viewer';
import { cn } from '@/lib/utils';

type Props = { file: string; line?: number | string | null; target?: string | null; run?: string | null; className?: string;
  /** Shown above the code: why this file, and these lines, were opened. */
  note?: string };

export function FileLink({ file, line, target, run, className, note }: Props) {
  const openFile = useOpenFile();
  const text = `${file}${line != null ? `:${line}` : ''}`;
  const cls = cn('font-mono text-[0.92em] break-all', className);
  if (!target || !run || !file) return <span className={cls} title={file}>{text}</span>;
  return (
    <button
      type="button"
      title={`Show ${file}`}
      data-slot="file-link"
      data-file={file}
      className={cn('cursor-pointer text-left text-link underline decoration-link/40 underline-offset-2 hover:decoration-current', cls)}
      onClick={(e) => {
        e.preventDefault(); // inside a fold's trigger, don't also toggle it
        e.stopPropagation();
        openFile({ target, run, file, line, note }, e.currentTarget);
      }}
    >
      {text}
    </button>
  );
}
