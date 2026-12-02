// Number formats shared by the grading model and the views: a dash for no value.
export const num = (v: number | null | undefined, digits?: number) =>
  (v == null ? '—' : v.toLocaleString(undefined, digits != null ? { maximumFractionDigits: digits } : {}));
export const pct = (v: number | null | undefined) => (v == null ? '—' : `${num(v, 1)}%`);
