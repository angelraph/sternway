import { useLayoutEffect, useRef } from "react";
import { animate } from "motion";
import type { Run } from "../../scripts/console-data.js";
import { clock, duration, evidence } from "./evidence.js";
import { cells, type Cell, type Entry } from "./report.js";
import { Hint, Status, useNarrow, useReduced } from "./shared.js";
import s from "./screens.module.css";
import summary from "./summary.module.css";

function Figure({ value, label }: { value: number; label: string }) {
  const ref = useRef<HTMLElement>(null);
  const reduced = useReduced();
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || reduced || !value) return;
    node.textContent = "0";
    const count = animate(0, value, { duration: 0.6, ease: "easeOut", onUpdate: n => { node.textContent = String(Math.round(n)); } });
    return () => { count.stop(); node.textContent = String(value); };
  }, [value, reduced]);
  return <div><dt>{label}</dt><dd><code ref={ref}>{value}</code></dd></div>;
}

function MatrixCell({ item, order, size }: { item: Cell; order: number; size: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReduced();
  useLayoutEffect(() => {
    const node = ref.current;
    if (reduced || !node?.animate) return;
    const options = { delay: order * Math.min(0.024, 1 / size), duration: 0.18 };
    const enter = animate(node, { opacity: [0, 1] }, options);
    const exit = animate(node.previousElementSibling as HTMLElement, { opacity: [1, 0] }, options);
    return () => { enter.cancel(); exit.cancel(); };
  }, [order, size, reduced]);
  return <Hint href={`#/fix/${item.fix}`} detail={evidence(item)}>
    <div className={s.resolve}><i aria-hidden="true">⬚</i><div ref={ref}><Status state={item.state} /></div></div>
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

export function Morning({ run }: { run: Run }) {
  const list = cells(run);
  const errors = run.events.filter(incident);
  return <><Headline run={run} />
    <dl className={summary.figures}>
      <Figure label="Fixes checked" value={run.fixes.length} />
      <Figure label="Lines affected" value={new Set(list.filter(item => item.affected).map(item => item.line)).size} />
      <Figure label="Draft PRs" value={list.filter(item => item.draft && item.draft.draft !== false).length} />
      <Figure label="Needs you" value={list.filter(item => item.needs).length} />
    </dl>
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
