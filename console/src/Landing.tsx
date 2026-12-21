import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { cells, repository, type Cell } from "./report.js";
import s from "./screens.module.css";

const crew = ["Harbormaster", "Tracer", "Surveyor", "Pilot", "Wright (Tirion)", "Assayer", "Registrar", "Herald", "Purser"];
const steps = [
  ["Prove", "Harbormaster collects the fixes merged on main. Tracer bisects each one to the commit that introduced the bug, and Surveyor runs the fix’s own tests on every supported line: red means that line still ships it."],
  ["Port", "Pilot picks the change to port, or refuses with a reason. Wright ports it with Tirion, and Assayer proves red → green and waits for the SonarQube gate on the target branch."],
  ["Report", "Registrar opens draft pull requests, Herald drafts the OSV advisory, and Purser writes the morning report. A crashed night resumes from its last checkpoint."],
];

function agreement(bench: ConsoleData["bench"]) {
  for (const { headline } of bench) {
    if (headline && "exposureAgreed" in headline) return `${headline.exposureAgreed} / ${headline.cases}`;
  }
  return undefined;
}

function figures(data: ConsoleData, run: Run | undefined) {
  const night = data.nights[0];
  const list = run ? cells(run) : [];
  const lines = (keep: (item: Cell) => boolean) => run && new Set(list.filter(keep).map(item => item.line)).size;
  return [
    { label: "Latest night", value: night?.date },
    { label: "Fixes checked", value: night?.fixes.length },
    { label: "Lines affected", value: lines(item => item.affected) },
    { label: "Lines backported", value: lines(item => item.state === "backported") },
    { label: "Bench agreement", value: agreement(data.bench) },
  ];
}

export function Landing({ data, runs }: { data: ConsoleData; runs: Run[] }) {
  const night = data.nights[0];
  const run = runs.find(item => item.date === night?.date);
  return <>
    <h1>When a fix lands, Sternway proves which release lines still ship the bug, then backports it overnight, gated by SonarQube.</h1>
    <dl className={s.figures} aria-label="Latest figures">
      {figures(data, run).map(({ label, value }) => <div key={label}>
        <dt>{label}</dt>
        <dd>{value === undefined ? <p>Not recorded yet</p> : <code>{value}</code>}</dd>
      </div>)}
    </dl>
    {!night && <p className={s.quiet}>No nights recorded yet. The first published run will fill these figures.</p>}
    <h2>How a night works</h2>
    <ol className={s.steps}>
      {steps.map(([title, text]) => <li key={title}><b>{title}.</b> {text}</li>)}
    </ol>
    <h2>The crew</h2>
    <ol className={s.crew} aria-label="The crew, in the order a fix passes through it">
      {crew.map((name, index) => <li key={name} data-tirion={name.includes("Tirion") || undefined}>
        <b>{name}</b>{index < crew.length - 1 && <i aria-hidden="true">→</i>}
      </li>)}
    </ol>
    <h2>Go to</h2>
    {night && <a href={`#/night/${night.date}`}>Latest night <code>{night.date}</code><span>Replay →</span></a>}
    <a href="#/bench">Benchmark results<span>→</span></a>
    <a href={repository}>Source on GitHub <code>angelraph/sternway</code><span>→</span></a>
  </>;
}
