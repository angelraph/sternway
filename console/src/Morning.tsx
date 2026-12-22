import { lazy, startTransition, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { Run } from "../../scripts/console-data.js";
import { clock, duration, evidence } from "./evidence.js";
import { featuredNight } from "./featured.js";
import { Incidents, refusalCode } from "./incidents.js";
import { refusalReason } from "./refusals.js";
import { cells, plural, type Cell } from "./report.js";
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

function Headline({ run }: { run: Run }) {
  const start = run.events[0]?.ts;
  const end = run.events.at(-1)?.ts;
  // The counts `sternway verify` reports: a resume without a cell is a restart, one with a cell is a step resumed in flight.
  const resumes = run.events.filter(row => row.event === "process.resumed");
  const steps = resumes.filter(row => row.cell ?? row.data.cell).length;
  const restarts = resumes.length - steps;
  const resumed = [restarts ? plural(restarts, "restart") : "", steps ? `${plural(steps, "step")} resumed` : ""].filter(Boolean).join(", ");
  const killed = run.events.filter(row => row.event === "process.killed").length;
  const date = new Date(run.date).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return <h1><a className={s.headline} href={`#/night/${run.date}`}><code>Night of {date}
    {start && end && <> · {clock(start).slice(0, 5)} → {clock(end).slice(0, 5)} · {duration(Date.parse(end) - Date.parse(start))} unattended</>}
    {killed > 0 && <> · ● {killed} {killed === 1 ? "crash" : "crashes"}</>}
    {resumed && <> · ● {resumed}</>}</code><span>Replay →</span></a></h1>;
}

/** The oldest draft PR the Registrar registered, still waiting for review. */
function oldestDraft(list: Cell[]) {
  const waiting = list.flatMap(item => {
    const registered = item.rows.find(row => row.event === "step.pr" && row.data.number);
    return registered && item.draft?.draft !== false ? [{ item, ts: registered.ts }] : [];
  });
  return waiting.sort((a, b) => a.ts.localeCompare(b.ts))[0]?.item;
}

/** One decision: review the oldest draft PR. With none, look at the first cell that was refused, and say why. */
function Decision({ list }: { list: Cell[] }) {
  const draft = oldestDraft(list);
  if (draft) {
    const url = draft.rows.findLast(row => row.data.url)?.data.url;
    return <div className={s.action}>Review draft PR{" "}{url ? <a href={url}>#{draft.draft?.number}</a> : `#${draft.draft?.number}`}:{" "}
      <code>#{draft.fix}</code> on <code>{draft.line}</code>.
      <a className={s.button} href={`#/fix/${draft.fix}`}>Inspect evidence →</a></div>;
  }
  const refused = list.find(item => item.state === "refused") ?? list.find(item => item.state === "unknown");
  if (!refused) return <p>No decisions pending.</p>;
  return <div className={s.action}><code>#{refused.fix}</code> on <code>{refused.line}</code>{" "}
    {refused.state === "unknown" ? "has an unknown exposure" : "was refused"}: {refusalReason(refusalCode(refused))}.
    <a className={s.button} href={`#/fix/${refused.fix}`}>Inspect the evidence →</a></div>;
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
  return <>
    <h2>Exposure matrix</h2>{run.fixes.length ? <Matrix run={run} list={list} /> : <p>No fixes recorded this night.</p>}
    <h2>What went wrong</h2>
    <Incidents run={run} list={list} />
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
      <Figure label="Cells affected" value={list.filter(item => item.affected).length} />
      <Figure label="Draft PRs" value={list.filter(item => item.draft && item.draft.draft !== false).length} />
      <Figure label="Needs you" value={list.filter(item => item.needs).length} />
    </dl>
    {ready ? <Details run={run} list={list} /> : <Skeleton title={false} label="Loading the exposure matrix…" />}
  </>;
}
