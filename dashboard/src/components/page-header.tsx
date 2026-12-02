export function PageHeader({ title, children }: { title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="mb-5">
      {/* tabIndex -1: the shell focuses the heading after each navigation. */}
      <h1 tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">{title}</h1>
      {children && <p className="mt-1 max-w-[85ch] text-sm text-muted-foreground">{children}</p>}
    </header>
  );
}
