import { repository } from "./report.js";
import s from "./summary.module.css";

// The landing page below the fold: its own chunk, so the first chunk carries only the statement and the figures.

const crew = ["Harbormaster", "Tracer", "Surveyor", "Pilot", "Wright (Tirion)", "Assayer", "Registrar", "Herald", "Purser"];
const steps = [
  ["Prove", "Find the commit that brought the bug in, then run the fix's own test on every line. Red means the line still ships it."],
  ["Port", "Tirion ports the fix to each affected line. The test goes red to green and the SonarQube gate must pass."],
  ["Report", "One draft pull request per line, an OSV advisory draft, and the morning report."],
];

export function LandingMore({ night }: { night: string | undefined }) {
  return <>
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
    <a href="#/how">How it works<span>→</span></a>
    {night && <a href={`#/night/${night}`}>Latest night <code>{night}</code><span>Replay →</span></a>}
    <a href="#/bench">Benchmark results<span>→</span></a>
    <a href={repository}>Source on GitHub <code>angelraph/sternway</code><span>→</span></a>
  </>;
}
