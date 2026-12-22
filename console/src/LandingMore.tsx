import { useState, type CSSProperties } from "react";
import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { clock, evidence } from "./evidence.js";
import { featuredNight } from "./featured.js";
import { currentCells, gateResult, health, newestFirst, plural, proven, repository, type Cell, type Entry } from "./report.js";
import { Hint, Status, useReduced } from "./shared.js";
import { checks, command } from "./Verify.js";
import l from "./landing.module.css";
import s from "./screens.module.css";
import summary from "./summary.module.css";

// The landing page's announcement, and everything from the product window down: its own chunk, loaded after the
// first paint.

/** The one-line bar linking to the latest night's morning report. */
export function Announcement({ data, run, runs = run ? [run] : [] }: { data: ConsoleData; run: Run | undefined; runs?: Run[] }) {
  const night = featuredNight(data.nights);
  if (!night) return <p className={summary.announce}>No nights recorded yet. The first published run will fill this page.</p>;
  const lines = run && `, ${plural(tally(data, runs).lines, "line")} proven`;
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

/** The featured run's own fixes and lines first, then any another run added. */
const union = <T,>(first: T[], others: T[][]) => [...new Set([...first, ...others.flat()])];

function HeroMatrix({ run, runs }: { run: Run; runs: Run[] }) {
  // currentCells() is in the order the cells were resolved, so the window replays it. Each cell shows its current state.
  const list = currentCells(runs);
  const order = new Map(list.map((item, index) => [item.id, { item, index }]));
  const step = cellStep(list.length);
  const others = runs.filter(item => item !== run);
  const fixes = union(run.fixes, others.map(item => item.fixes));
  const lines = union(run.lines, others.map(item => item.lines));
  if (!fixes.length) return <p className={l.empty}>No fixes recorded this night.</p>;
  return <div className={s.scroll}><table aria-label="Exposure matrix of the latest night">
    <thead><tr><th scope="col">Fix</th>{lines.map(line => <th key={line} scope="col"><code>{line}</code></th>)}</tr></thead>
    <tbody>{fixes.map(fix => <tr key={fix}>
      <th scope="row"><a href={`#/fix/${fix}`}><code>#{fix}</code></a></th>
      {lines.map(line => {
        const found = order.get(`sw-${fix}-${line}`);
        return <td key={line}>{found ? <HeroCell item={found.item} index={found.index} step={step} /> : "Not scanned"}</td>;
      })}
    </tr>)}</tbody>
  </table></div>;
}

/** One quiet line naming the runs the matrix comes from, each linked to its night page. */
function Sources({ data, runs }: { data: ConsoleData; runs: Run[] }) {
  const oldestFirst = newestFirst(runs).reverse();
  const last = runs.flatMap(run => run.events.map(row => row.ts)).sort((a, b) => b.localeCompare(a))[0];
  const parts = oldestFirst.map(({ date }) => {
    const found = data.nights.find(night => night.date === date);
    const link = <a href={`#/night/${date}`}>{date}</a>;
    return found?.short ? <>a {found.hours} h run on {link}</> : <>the night of {link}</>;
  });
  return <p className={l.sources}>As of {last?.slice(0, 16).replace("T", " ")} UTC: {parts.map((part, index) => <span key={oldestFirst[index]?.date}>
    {index > 0 && (index === parts.length - 1 ? " and " : ", ")}{part}</span>)}.</p>;
}

/** The hero picture: the real exposure matrix of the latest night, in a framed window. */
export function HeroWindow({ data, run, runs = run ? [run] : [] }: { data: ConsoleData; run: Run | undefined; runs?: Run[] }) {
  const night = featuredNight(data.nights);
  let body = <p className={l.empty}>The first committed night will appear here.</p>;
  if (run) body = <HeroMatrix run={run} runs={runs} />;
  else if (night) body = <p className={l.empty}>This night's log is not published.</p>;
  return <figure className={summary.window} aria-label="The latest night">
    <figcaption className={l.bar}>
      {night && <i className={l.live} aria-hidden="true" />}
      {night ? <span>Night of <code>{night.date}</code></span> : <span>No night yet</span>}
      <small>Exposure matrix</small>
    </figcaption>
    {body}
    {run && <Sources data={data} runs={runs} />}
  </figure>;
}

const hour = 3_600_000;

/**
 * The figures the banner and the proof line share. Each cell is counted once, in its current state. The hours are the
 * featured night's own length, first event to last, as `sternway verify` measures it. They are never a sum.
 */
export function tally(data: ConsoleData, runs: Run[]) {
  const list = currentCells(runs);
  const featured = runs.find(item => item.date === featuredNight(data.nights)?.date);
  const times = (featured?.events ?? []).map(row => Date.parse(row.ts));
  return {
    lines: list.filter(proven).length,
    drafts: list.filter(item => item.draft && item.draft.draft !== false).length,
    gates: list.filter(item => item.gate?.status === "OK").length,
    hours: times.length ? Math.max(...times) - Math.min(...times) : 0,
  };
}

/** The proof line: totals across every committed run, each cell counted once. */
export function totals(data: ConsoleData, runs: Run[]) {
  const { lines, drafts, gates, hours } = tally(data, runs);
  return [
    plural(data.fixes.length, "fix", "fixes") + " traced",
    plural(lines, "line") + " proven",
    plural(drafts, "draft PR") + " opened",
    plural(Number((hours / hour).toFixed(1)), "hour") + " unattended",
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
const things = new Map([
  ["bounds", "tracing the fix"], ["pick", "the cherry-pick"], ["prepare", "the preparation"], ["resolve", "the conflict resolution"],
  ["verify", "the verification"], ["register", "the registration"], ["expose", "the exposure test"], ["scan", "the scan"],
  ["probe", "the probe"], ["attribute", "the attribution"],
]);
const thing = (row: Entry) => things.get(row.step ?? "") ?? "a step";
const pull = (row: Entry) => (row.data.number ? " #" + row.data.number : "");
const advisory = (row: Entry) => (row.data.pr ? " for #" + row.data.pr : "");
const refusal = (row: Entry, where: string) =>
  `Refused the backport${where}: ${(row.data.code ?? "no reason").toLowerCase().replaceAll("_", " ")}.`;
/** A gate verdict: OK and ERROR from SonarQube, and the Registrar's own passed and failed. Anything else is no result. */
const verdict = (status: string | undefined) => gateResult(status) ?? (status === "passed" || status === "failed" ? status : undefined);

const sentences: Record<string, (row: Entry, where: string) => string> = {
  "night.start": () => "The night started.",
  "night.end": () => "The night ended.",
  "pass.started": () => "A new pass started.",
  "pass.finished": () => "The pass finished.",
  "pass.heartbeat": () => "Still running. A heartbeat was recorded.",
  "pass.late": () => "A pass started late.",
  "pass.error": () => "A pass hit an error.",
  "process.started": () => "The process started.",
  "process.killed": () => "The process was killed.",
  "process.stopping": () => "The process began to stop.",
  "process.resumed": (_, where) => `It resumed from its checkpoint${where}.`,
  "lock.takeover": () => "Took over the night lock from a stopped process.",
  "admission.missing": (_, where) => `Held a cell back: no admission record was found${where}.`,
  "assayer.wait": (_, where) => `Waited for SonarQube to analyse the branch${where}.`,
  "cell.error": (_, where) => `A cell hit an error${where}.`,
  "harbormaster.scan": () => "Scanned the merged pull requests for fixes.",
  "tracer.probe": (_, where) => `Ran the fix's test on a commit while bisecting${where}.`,
  "pilot.pick": (_, where) => `Cherry-picked the fix${where}.`,
  "pilot.refuse": refusal,
  "step.refused": refusal,
  "step.pushed": (_, where) => `Pushed the branch${where}.`,
  "step.gate": (row, where) => {
    const result = verdict(row.data.status);
    return result ? `The SonarQube gate ${result}${where}.` : `SonarQube gave no gate result${where}.`;
  },
  "step.pr": (row, where) => `Opened a draft pull request${pull(row)}${where}.`,
  "pr.opened": (row, where) => `Opened a draft pull request${pull(row)}${where}.`,
  "step.receipt": (_, where) => `Recorded the draft pull request in the registry${where}.`,
  "step.attempt": (row, where) => `Tirion tried the change${row.data.attempt ? ", attempt " + row.data.attempt : ""}${where}.`,
  "step.retry": (_, where) => `Sent the change back for another try${where}.`,
  "step.skip": (row, where) => `Skipped ${thing(row)}${where}: it was already done.`,
  "step.suite": (row, where) => `The full test suite ${row.data.passed ? "passed" : "did not pass"}${where}.`,
  "step.tests": (row, where) => (row.data.tests === "red_to_green"
    ? `Showed that the fix's test fails before the change and passes after it${where}.`
    : `Ran the fix's test on the backport${where}.`),
  "test.setup": () => "Installed the test dependencies.",
  "herald.written": row => `Drafted an OSV advisory${advisory(row)}.`,
  "herald.skipped": row => `Kept the OSV advisory${advisory(row)} as it was: nothing changed.`,
  "line.health": (row, where) => {
    const result = gateResult(row.data.status);
    return result ? `Checked the SonarQube gate${where}: ${result}.` : `${health(row.data.status, row.data.line ?? "this line")}.`;
  },
  "purser.written": () => "Wrote the morning report.",
  "purser.model": row => (row.data.result === "ok"
    ? "Summarized the night with the model."
    : "Used the plain summary: the model did not answer in time."),
  "purser.comment": row => {
    if (row.data.result === "posted") return "Posted the morning report on the issue.";
    return row.data.result === "skipped" ? "Did not post the report: no issue is set." : "Could not post the morning report on the issue.";
  },
  "purser.error": () => "Could not write the morning report.",
  "bench.case": () => "Scored a benchmark case.",
  "bench.finished": () => "Finished a benchmark run.",
  "step.start": (row, where) => `Started ${thing(row)}${where}.`,
  "step.done": (row, where) => (row.data.exposure
    ? `Proved the line ${exposures[row.data.exposure]}${where}.`
    : `Finished ${thing(row)}${where}.`),
};

/** One plain sentence for a run log event. An event nobody wrote a sentence for is still a sentence, never its name. */
export function say(row: Entry) {
  const where = on(row);
  const known = sentences[row.event];
  if (known) return known(row, where);
  return `${row.agent ?? "Sternway"} logged an event${where}.`;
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
