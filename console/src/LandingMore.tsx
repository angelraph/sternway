import { useState, type CSSProperties } from "react";
import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { clock, evidence } from "./evidence.js";
import { featuredNight } from "./featured.js";
import { cells, plural, proven, repository, type Cell, type Entry } from "./report.js";
import { Hint, Status, useReduced } from "./shared.js";
import { checks, command } from "./Verify.js";
import l from "./landing.module.css";
import s from "./screens.module.css";
import summary from "./summary.module.css";

// The landing page's announcement, and everything from the product window down: its own chunk, loaded after the
// first paint.

/** The one-line bar linking to the latest night's morning report. */
export function Announcement({ data, run }: { data: ConsoleData; run: Run | undefined }) {
  const night = featuredNight(data.nights);
  if (!night) return <p className={summary.announce}>No nights recorded yet. The first published run will fill this page.</p>;
  const lines = run && `, ${plural(cells(run).filter(proven).length, "line")} proven`;
  return <a className={summary.announce} href="#/morning">
    <span>Night of <code>{night.date}</code>: {plural(night.fixes.length, "fix", "fixes")} traced{lines}.</span>
    <b>Read the morning report →</b>
  </a>;
}

/**
 * The CSS delay that reveals item `index`, one every `step` ms. Every item is rendered once in its final state, and
 * CSS alone reveals it, so nothing re-renders on a timer. Under reduced motion there is no delay and no animation.
 */
export function reveal(reduced: boolean, index: number, step: number) {
  return reduced ? undefined : { "--delay": `${Math.round(index * step)}ms` } as CSSProperties;
}

/** Each cell settles over 240 ms, and the last one settles before 2.5 s, however many cells the night has. */
export const cellStep = (cells: number) => Math.min(240, 2200 / Math.max(cells, 1));

function HeroCell({ item, index, step }: { item: Cell; index: number; step: number }) {
  const reduced = useReduced();
  return <Hint href={`#/fix/${item.fix}`} detail={evidence(item)}>
    <span className={reduced ? l.final : l.settle} style={reveal(reduced, index, step)}><Status state={item.state} /></span>
  </Hint>;
}

function HeroMatrix({ run }: { run: Run }) {
  // cells() is in the order the night resolved them, so the window replays the night.
  const list = cells(run);
  const order = new Map(list.map((item, index) => [item.id, { item, index }]));
  const step = cellStep(list.length);
  if (!run.fixes.length) return <p className={l.empty}>No fixes recorded this night.</p>;
  return <div className={s.scroll}><table aria-label="Exposure matrix of the latest night">
    <thead><tr><th scope="col">Fix</th>{run.lines.map(line => <th key={line} scope="col"><code>{line}</code></th>)}</tr></thead>
    <tbody>{run.fixes.map(fix => <tr key={fix}>
      <th scope="row"><a href={`#/fix/${fix}`}><code>#{fix}</code></a></th>
      {run.lines.map(line => {
        const found = order.get(`sw-${fix}-${line}`);
        return <td key={line}>{found ? <HeroCell item={found.item} index={found.index} step={step} /> : "Not scanned"}</td>;
      })}
    </tr>)}</tbody>
  </table></div>;
}

/** The hero picture: the real exposure matrix of the latest night, in a framed window. */
export function HeroWindow({ data, run }: { data: ConsoleData; run: Run | undefined }) {
  const night = featuredNight(data.nights);
  let body = <p className={l.empty}>The first committed night will appear here.</p>;
  if (run) body = <HeroMatrix run={run} />;
  else if (night) body = <p className={l.empty}>This night's log is not published.</p>;
  return <figure className={summary.window} aria-label="The latest night">
    <figcaption className={l.bar}>
      {night && <i className={l.live} aria-hidden="true" />}
      {night ? <span>Night of <code>{night.date}</code></span> : <span>No night yet</span>}
      <small>Exposure matrix</small>
    </figcaption>
    {body}
  </figure>;
}

const hour = 3_600_000;

/** Totals across every committed night, for the proof line. */
export function totals(data: ConsoleData, runs: Run[]) {
  let lines = 0;
  let drafts = 0;
  let gates = 0;
  let unattended = 0;
  for (const run of runs) {
    const list = cells(run);
    lines += list.filter(proven).length;
    drafts += list.filter(item => item.draft && item.draft.draft !== false).length;
    gates += list.filter(item => item.gate?.status === "OK").length;
    const times = run.events.map(row => Date.parse(row.ts));
    if (times.length) unattended += Math.max(...times) - Math.min(...times);
  }
  return [
    plural(data.fixes.length, "fix", "fixes") + " traced",
    plural(lines, "line") + " proven",
    plural(drafts, "backport") + " drafted",
    plural(Number((unattended / hour).toFixed(1)), "hour") + " unattended",
    plural(gates, "SonarQube gate") + " passed",
  ];
}

function on(row: Entry) {
  const id = row.cell ?? row.data.cell;
  if (!id) return row.data.line ? ` on ${row.data.line}` : "";
  const [, fix, ...line] = id.split("-");
  return ` for #${fix} on ${line.join("-")}`;
}

const exposures = { affected: "affected", not_affected: "not affected", unknown: "unknown" };
const sentences: Record<string, (row: Entry, where: string) => string> = {
  "night.start": () => "The night started.",
  "night.end": () => "The night ended.",
  "pass.started": () => "A new pass started.",
  "pass.finished": () => "The pass finished.",
  "pass.heartbeat": () => "Still running. A heartbeat was recorded.",
  "pass.late": () => "A pass started late.",
  "process.started": () => "The process started.",
  "process.killed": () => "The process was killed.",
  "process.resumed": (_, where) => `It resumed from its checkpoint${where}.`,
  "harbormaster.scan": () => "Scanned the merged pull requests for fixes.",
  "tracer.probe": (_, where) => `Ran the fix's test on a commit while bisecting${where}.`,
  "pilot.pick": (_, where) => `Cherry-picked the fix${where}.`,
  "pilot.refuse": (row, where) => `Refused the backport${where}: ${(row.data.code ?? "no reason").toLowerCase().replaceAll("_", " ")}.`,
  "step.pushed": (_, where) => `Pushed the branch${where}.`,
  "step.gate": (row, where) => `The SonarQube gate ${row.data.status === "OK" ? "passed" : "failed"}${where}.`,
  "step.pr": (row, where) => `Opened a draft pull request${row.data.number ? " #" + row.data.number : ""}${where}.`,
  "pr.opened": (row, where) => `Opened a draft pull request${row.data.number ? " #" + row.data.number : ""}${where}.`,
  "herald.written": row => `Drafted an OSV advisory${row.data.pr ? " for #" + row.data.pr : ""}.`,
  "line.health": (row, where) => `Checked the SonarQube gate${where}: ${row.data.status === "OK" ? "passed" : "failed"}.`,
  "step.start": (row, where) => `Started ${row.step ?? "a step"}${where}.`,
  "step.done": (row, where) => (row.data.exposure
    ? `Proved the line ${exposures[row.data.exposure]}${where}.`
    : `Finished ${row.step ?? "a step"}${where}.`),
};

/** One plain sentence for a run log event. */
export function say(row: Entry) {
  const where = on(row);
  const known = sentences[row.event];
  if (known) return known(row, where);
  const words = row.event.replaceAll(".", " ");
  return words.charAt(0).toUpperCase() + words.slice(1) + where + ".";
}

function Happened({ run }: { run: Run }) {
  const rows = run.events.slice(-8);
  const reduced = useReduced();
  return <section aria-labelledby="happened-title">
    <h2 id="happened-title">Last night, as it happened</h2>
    <ol className={l.events} aria-label="The final events of the latest night">
      {rows.map((row, index) => <li key={[row.ts, row.event, index].join(":")} style={reveal(reduced, index, 180)}>
        <a href={`#/night/${run.date}`}>
          <time dateTime={row.ts}>{clock(row.ts)}</time><b>{row.agent ?? "Sternway"}</b><span>{say(row)}</span>
        </a>
      </li>)}
    </ol>
  </section>;
}

const flow = [
  ["Trace", "Find the commit that introduced the bug.", "trace"],
  ["Prove", "Run the fix's test on every line.", "prove"],
  ["Backport", "Tirion writes the change.", "backport"],
  ["Gate", "SonarQube checks it on the target line.", "gate"],
];

function Check() {
  const [copied, setCopied] = useState(false);
  function copy() {
    navigator.clipboard?.writeText(command).then(() => setCopied(true), () => setCopied(false));
  }
  return <section aria-labelledby="check-title">
    <h2 id="check-title">Check it yourself</h2>
    <p>One command reads a committed night, offline, and checks that it happened as claimed.</p>
    <div className={l.terminal}>
      <pre role="region" aria-label="Command"><code>{command}</code></pre>
      <button onClick={copy}>{copied ? "Copied" : "Copy"}</button>
    </div>
    <ol className={l.checks} aria-label="The six checks">
      {checks().map(check => <li key={check.id}><a href="#/verify">{check.title}</a></li>)}
    </ol>
  </section>;
}

function Debt({ audit }: { audit: NonNullable<ConsoleData["audit"]> }) {
  const fixes = new Set(audit.fixes.filter(pair => pair.status === "affected-not-backported").map(pair => pair.pr)).size;
  return <section aria-labelledby="debt-title">
    <h2 id="debt-title">Backport debt</h2>
    <a className={l.debt} href="#/debt">
      <span><code>{fixes}</code> {fixes === 1 ? "fix" : "fixes"} reached main but never reached an older line that still
        ships the bug.</span>
      <b>See the backport debt →</b>
    </a>
  </section>;
}

/** Everything below the product window. */
export function LandingMore({ data, runs }: { data: ConsoleData; runs: Run[] }) {
  const run = runs.find(item => item.date === featuredNight(data.nights)?.date);
  return <>
    {data.nights.length > 0 && <ul className={l.proof} aria-label="Totals across committed nights">
      {totals(data, runs).map(text => <li key={text}>{text}</li>)}
    </ul>}
    {run && <Happened run={run} />}
    <section aria-labelledby="flow-title">
      <h2 id="flow-title">How a night works</h2>
      <ol className={l.flow}>
        {flow.map(([title, text, part], index) => <li key={title}>
          <a href={`#/how?s=${part}`}><code>{String(index + 1).padStart(2, "0")}</code><b>{title}</b><span>{text}</span></a>
        </li>)}
      </ol>
    </section>
    <Check />
    {data.audit && <Debt audit={data.audit} />}
    <div className={l.closing}>
      <p>Built with Tirion, runs on Omega, gated by SonarQube.</p>
      <a href={repository}>Source on GitHub <code>angelraph/sternway</code></a>
      <a href="#/faq">FAQ</a>
    </div>
  </>;
}
