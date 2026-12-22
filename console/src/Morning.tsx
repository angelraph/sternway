import { lazy, startTransition, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { Run } from "../../scripts/console-data.js";
import { clock, duration, evidence } from "./evidence.js";
import { featuredNight } from "./featured.js";
import { cells, type Cell, type Entry } from "./report.js";
import type { PageProps } from "./routes.js";
import { Hint, Status, useNarrow, useReduced } from "./shared.js";
import { PageSkeleton, Skeleton } from "./Skeleton.js";
import { tween } from "./tween.js";
import s from "./screens.module.css";
import summary from "./summary.module.css";

// `#/morning` loads this chunk only. The night page, with its timeline replay, is needed only when the latest night's
// log is not published, so it stays a chunk of its own.
const Unpublished = lazy(() => import("./Night.js").then(m => ({ default: m.MorningPage })));

export function MorningRoute({ data, runs }: PageProps) {
  if (!data) return <PageSkeleton path="#/morning" />;
  const run = runs.find(item => item.date === featuredNight(data.nights)?.date);
  if (run) return <Morning run={run} />;
  return <Suspense fallback={<Skeleton />}><Unpublished data={data} runs={runs} /></Suspense>;
}

function Figure({ value, label }: { value: number; label: string }) {
  const ref = useRef<HTMLElement>(null);
  const reduced = useReduced();
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || reduced || !value) return;
    node.textContent = "0";
    const count = tween(node, value, { duration: 0.6, ease: "easeOut" });
    return () => count.stop();
  }, [value, reduced]);
  return <div><dt>{label}</dt><dd><code ref={ref}>{value}</code></dd></div>;
}

/** The delay before a cell resolves: cells resolve in event order, 24 ms apart, all within one second. */
export const resolveDelay = (order: number, size: number) => Math.round(order * Math.min(24, 1000 / size));

function MatrixCell({ item, order, size }: { item: Cell; order: number; size: number }) {
  const reduced = useReduced();
  // Rendered once in its final state; CSS fades the placeholder out and the state in. Nothing re-renders.
  const style = reduced ? undefined : { "--delay": `${resolveDelay(order, size)}ms` } as CSSProperties;
  return <Hint href={`#/fix/${item.fix}`} detail={evidence(item)}>
    <div className={s.resolve} data-animate={reduced ? undefined : ""} style={style}>
      <i aria-hidden="true">⬚</i><div><Status state={item.state} /></div>
    </div>
  </Hint>;
}

function Matrix({ run, list }: { run: Run; list: Cell[] }) {
  const byId = new Map(list.map((item, order) => [item.id, { item, order }]));
  const narrow = useNarrow();
  // Below 768px each fix is a card with one chip per line, so nothing scrolls sideways.
  if (narrow) return <ul className={s.cards} aria-label="Exposure matrix">
    {run.fixes.map(fix => <li key={fix}>
      <a href={`#/fix/${fix}`}><code>#{fix}</code> →</a>
      <ul aria-label={`Lines for #${fix}`}>{run.lines.map(line => {
        const found = byId.get(`sw-${fix}-${line}`);
        return <li key={line}><code>{line}</code>{found ? <MatrixCell {...found} size={list.length} /> : "Not scanned"}</li>;
      })}</ul>
    </li>)}
  </ul>;
  return <div className={s.scroll}><table aria-label="Exposure matrix">
    <thead><tr><th scope="col">Fix</th>{run.lines.map(line => <th key={line} scope="col"><code>{line}</code></th>)}</tr></thead>
    <tbody>{run.fixes.map(fix => <tr key={fix}><th scope="row"><a href={`#/fix/${fix}`}><code>#{fix}</code> →</a></th>
      {run.lines.map(line => {
        const found = byId.get(`sw-${fix}-${line}`);
        return <td key={line}>{found ? <MatrixCell {...found} size={list.length} /> : "Not scanned"}</td>;
      })}</tr>)}</tbody>
  </table></div>;
}

function incident(row: Entry) {
  if (row.data.code === "NOT_AFFECTED") return false;
  return row.event.endsWith(".error") || ["process.killed", "process.resumed", "pass.late", "pilot.refuse", "step.refused"].includes(row.event)
    || row.data.exposure === "unknown" || row.data.status === "ERROR" || Boolean(row.data.code);
}
function Headline({ run }: { run: Run }) {
  const start = run.events[0]?.ts;
  const end = run.events.at(-1)?.ts;
  const resumed = run.events.filter(row => row.event === "process.resumed").length;
  const killed = run.events.filter(row => row.event === "process.killed").length;
  const date = new Date(run.date).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return <h1><a className={s.headline} href={`#/night/${run.date}`}><code>Night of {date}
    {start && end && <> · {clock(start).slice(0, 5)} → {clock(end).slice(0, 5)} · {duration(Date.parse(end) - Date.parse(start))} unattended</>}
    {killed > 0 && <> · ● {killed} {killed === 1 ? "crash" : "crashes"}</>}
    {resumed > 0 && <> · ● Resumed {resumed > 1 && resumed}</>}</code><span>Replay →</span></a></h1>;
}

function Decision({ list }: { list: Cell[] }) {
  const target = list.find(item => item.needs) ?? list.find(item => item.draft);
  if (!target) return <p>No decisions pending.</p>;
  const url = target.rows.findLast(row => row.data.url)?.data.url;
  return <div className={s.action}>Review the {target.needs ? "unresolved change" : "draft backport"} for
    <code>#{target.fix}</code> on <code>{target.line}</code>.
    <a className={s.button} href={url ?? `#/fix/${target.fix}`}>{url ? "Open pull request" : "Inspect evidence"} →</a></div>;
}

/**
 * False on the first paint, true once the browser is idle after it. The rest renders in a transition, so React can
 * yield and no single task runs long.
 */
export function useSecondPhase() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const show = () => startTransition(() => setReady(true));
    if (window.requestIdleCallback) {
      const idle = window.requestIdleCallback(show, { timeout: 500 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = setTimeout(show, 0);
    return () => clearTimeout(timer);
  }, []);
  return ready;
}

/** The matrix, the incidents and the decision: the second phase of the morning report. */
function Details({ run, list }: { run: Run; list: Cell[] }) {
  const errors = run.events.filter(incident);
  return <>
    <h2>Exposure matrix</h2>{run.fixes.length ? <Matrix run={run} list={list} /> : <p>No fixes recorded this night.</p>}
    <h2>What went wrong</h2>
    {!errors.length && <p>No incidents recorded.</p>}
    <ul className={s.incidents}>{errors.map(row => <li key={[row.ts, row.event, row.cell, row.data.line].join(":")}>
      <code>{clock(row.ts)}</code> <span>● {row.event.replaceAll(".", " ")}</span>
      <code>{row.cell ?? row.data.line}</code> {row.data.code?.toLowerCase().replaceAll("_", " ") ?? row.data.status}
    </li>)}</ul>
    <h2>One decision for you</h2><Decision list={list} />
  </>;
}

/** First paint: the night and its figures. The rest follows when the browser is idle, holding its space meanwhile. */
export function Morning({ run }: { run: Run }) {
  const list = cells(run);
  const ready = useSecondPhase();
  return <><Headline run={run} />
    <dl className={summary.figures}>
      <Figure label="Fixes checked" value={run.fixes.length} />
      <Figure label="Lines affected" value={new Set(list.filter(item => item.affected).map(item => item.line)).size} />
      <Figure label="Draft PRs" value={list.filter(item => item.draft && item.draft.draft !== false).length} />
      <Figure label="Needs you" value={list.filter(item => item.needs).length} />
    </dl>
    {ready ? <Details run={run} list={list} /> : <Skeleton title={false} label="Loading the exposure matrix…" />}
  </>;
}
