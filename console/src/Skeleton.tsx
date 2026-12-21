import s from "./frame.module.css";

/** The page's shape while it loads: a title, a figure strip and rows, at their final heights, so nothing shifts. */
export function Skeleton({ label = "Loading console…" }: { label?: string }) {
  return <div className={s.skeleton} role="status" aria-busy="true">
    <span className={s.hidden}>{label}</span>
    <i className={s.title} aria-hidden="true" />
    <i className={s.strip} aria-hidden="true" />
    {[1, 2, 3, 4, 5].map(row => <i key={row} aria-hidden="true" />)}
  </div>;
}
