import s from "./frame.module.css";

/** The page's shape while it loads: a title, a figure strip and rows, at their final heights, so nothing shifts. */
/**
 * What a page shows while its chunk or its data loads. The morning report keeps its heading, the same text in the same
 * place as the static hero in index.html, so the hero never blinks while React takes over.
 */
export function PageSkeleton({ path }: { path: string }) {
  if (path !== "#/morning") return <Skeleton />;
  return <><h1>Morning report</h1><Skeleton title={false} label="Loading the morning report…" /></>;
}

export function Skeleton({ label = "Loading console…", title = true }: { label?: string; title?: boolean }) {
  return <div className={s.skeleton} role="status" aria-busy="true">
    <span className={s.hidden}>{label}</span>
    {title && <i className={s.title} aria-hidden="true" />}
    <i className={s.strip} aria-hidden="true" />
    {[1, 2, 3, 4, 5].map(row => <i key={row} aria-hidden="true" />)}
  </div>;
}
