import { useEffect } from "react";
import type { PageProps } from "./routes.js";
import p from "./pages.module.css";

// The crew in hand-off order, and what each one proves before the next may start (docs/SPEC.md sections 3 and 4).
export const crew = [
  { name: "Harbormaster", part: "trace", does: "Collects the fixes merged on the source branch that match the selection rules.",
    proves: "The fix carries its own test. A fix without one is NO_TEST_IN_FIX and goes to a person." },
  { name: "Tracer", part: "trace", does: "Bisects the fix's test back through history to the commit that introduced the bug.",
    proves: "Where the bug starts, as released version ranges. Too many skips make the origin unknown, never a guess." },
  { name: "Surveyor", part: "prove", does: "Runs the fix's own test on the head of every supported line.",
    proves: "Red means that line still ships the bug. A setup or load failure is unknown, not red." },
  { name: "Pilot", part: "backport", does: "Cherry-picks the fix onto each affected line and classifies any conflict, rules first.",
    proves: "A clean pick, or a conflict class. Only rules may refuse, for example a missing feature." },
  { name: "Wright", part: "backport", tirion: true, does: "Calls Tirion to resolve the conflict, inside the diff budget.",
    proves: "The change stays within the fix's files and three times its size, written by an admitted code worker." },
  { name: "Assayer", part: "gate", sonar: true, does: "Runs the test red then green, runs the suite, pushes the branch and waits for SonarQube.",
    proves: "Red to green on the target line, the suite still passes, and the quality gate is OK." },
  { name: "Registrar", part: "gate", does: "Opens exactly one draft pull request per fix and line, with the evidence in its body.",
    proves: "One draft per cell, on a sternway/ branch. It never merges and never marks a PR ready." },
  { name: "Herald", part: "report", does: "Drafts an OSV advisory from the proven ranges.",
    proves: "Every range in the draft has test evidence. A person decides whether to publish it." },
  { name: "Purser", part: "report", does: "Writes the morning report from the night's log, with no tools.",
    proves: "Every sentence in the report comes from a recorded fact." },
];

const traceFix = [
  ["bounds", "Finds a good release and a bad commit for the fix's test."],
  ["bisect", "Runs git bisect with a probe that checks out only the test files. Every probe is logged, so a resume replays it."],
  ["attribute", "Turns the origin commit into its pull request and the first release that contains it."],
  ["ranges", "Writes one affected range per line, and marks a range unconfirmed when the line's newest tag is not red."],
];
const backportCell = [
  ["prepare", "A worktree of the line at its base commit."],
  ["expose", "The fix's test on that worktree: affected, not affected or unknown."],
  ["pick", "The cherry-pick onto sternway/sw-<pr>-<line>, clean or with its conflict saved."],
  ["resolve", "Tirion resolves the conflict, or the step is skipped for a clean pick."],
  ["verify", "Red to green, the suite, the push and the SonarQube gate. One retry goes back to resolve with the gate's failures."],
  ["register", "The draft pull request, found by its head branch first, so a rerun updates instead of opening a second."],
];

function Steps({ id, title, rows, children }: { id: string; title: string; rows: string[][]; children: string }) {
  return <section id={`how-${id}`} aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`}>{title}</h2>
    <p>{children}</p>
    <ol className={p.flowList}>{rows.map(([step, text]) => <li key={step}><code>{step}</code> {text}</li>)}</ol>
  </section>;
}

export const HowPage = ({ search }: PageProps) => <How section={search.get("s")} />;

/** `#/how`: the nine crew members as a numbered hand-off, the two Omega workflows, and where Tirion and SonarQube act. */
export function How({ section }: { section: string | null }) {
  useEffect(() => {
    if (section) document.getElementById(`how-${section}`)?.scrollIntoView({ block: "start" });
  }, [section]);
  return <>
    <h1>How it works</h1>
    <p className={p.intro}>When a fix lands on main, Sternway proves which supported release lines still ship the bug.
      Overnight it backports the fix to each of those lines and opens a draft pull request with the proof. A person reviews
      it in the morning.</p>

    <h2>The hand-off</h2>
    <div className={p.diagram} role="img" aria-label="The crew in order. Harbormaster, Tracer and Surveyor prove; Pilot
      picks; a conflict goes to the Wright, which calls Tirion; Assayer waits for the SonarQube gate; Registrar, Herald and
      Purser report.">
      <div className={p.lane} data-part="trace"><b>trace-fix</b><span>Harbormaster</span><i /><span>Tracer</span></div>
      <div className={p.lane} data-part="cell"><b>backport-cell</b><span>Surveyor</span><i /><span>Pilot</span><i />
        <span className={p.branch}><span>clean pick</span><span data-tirion>conflict: Wright, Tirion</span></span><i />
        <span data-sonar>Assayer, SonarQube gate</span><i /><span>Registrar</span></div>
      <div className={p.lane} data-part="report"><b>report</b><span>Herald</span><i /><span>Purser</span></div>
    </div>

    <ol className={p.crew} aria-label="The crew, in hand-off order">
      {crew.map((member, index) => <li key={member.name} id={`crew-${member.name.toLowerCase()}`}>
        <code>{String(index + 1).padStart(2, "0")}</code>
        <div>
          <h3>{member.name}{member.tirion && <small className={p.tag}>Tirion</small>}{member.sonar && <small className={p.tag}>SonarQube</small>}</h3>
          <p>{member.does}</p>
          <p><b>Proves:</b> {member.proves}</p>
        </div>
      </li>)}
    </ol>

    <Steps id="trace" title="Workflow one: trace-fix" rows={traceFix}>
      Runs once per fix, before any line is touched. Its job is to find the commit that introduced the bug.
    </Steps>
    <Steps id="backport" title="Workflow two: backport-cell" rows={backportCell}>
      Runs once per fix and line, called a cell. Each step is checkpointed before the next one starts, so a killed night
      resumes at the same step.
    </Steps>

    <section id="how-prove" aria-labelledby="prove-title">
      <h2 id="prove-title">Where the proof comes from</h2>
      <p>The fix's own test decides. Surveyor runs it on every line: red means affected, green means not affected, and
        anything else is unknown. Sternway never acts on unknown and never writes a test of its own.</p>
    </section>
    <section id="how-tirion" aria-labelledby="tirion-title">
      <h2 id="tirion-title">Where Tirion is called</h2>
      <p>Only in the Wright, and only when the cherry-pick conflicts. Tirion runs in a sandbox that receives the provider key
        and nothing else, never the GitHub or SonarQube token. It must be admitted as an Omega code worker first, and its
        diff must stay inside the budget or the branch is reset.</p>
    </section>
    <section id="how-gate" aria-labelledby="gate-title">
      <h2 id="gate-title">Where SonarQube decides</h2>
      <p>In the Assayer, on the target line. The branch is pushed, SonarQube Cloud analyses it, and the gate must be OK before
        the Registrar opens a draft. A failed gate sends one retry back to Tirion with the failing conditions; a second
        failure refuses the cell as GATE_FAILED_TWICE. Sternway only reads from SonarQube.</p>
    </section>
    <a href="#/trust">The trust rules and their tests <span>→</span></a>
    <a href="#/verify">Check a night yourself <span>→</span></a>
  </>;
}
