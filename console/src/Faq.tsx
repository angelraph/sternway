import { useEffect, useState } from "react";
import type { PageProps } from "./routes.js";
import p from "./pages.module.css";

export const topics = [
  { topic: "Getting started", questions: [
    { id: "needs", q: "What does Sternway need to run?",
      a: "Node 22.18 or newer, git, a GitHub token for the repository, a SonarQube Cloud token, Tirion and Omega, and one model provider key. The repository needs a .sternway.yml that names its release lines and how to run its tests." },
    { id: "suits", q: "Which projects does it suit?",
      a: "Projects that support more than one release line, merge fixes with a test on their main branch, and run their tests from the command line. Its first patient is a fork of fastify with the 5.x and 4.x lines." },
    { id: "try", q: "How do I try it on my own repository?",
      a: "Copy .sternway.example.yml into your repository as .sternway.yml and set your lines. Then run sternway once --pr <number> --dry-run. It traces one fix and tries the backport in a scratch clone, and publishes nothing. GitHub reads work without a token." },
  ] },
  { topic: "Safety", questions: [
    { id: "merge", q: "Does it ever merge a pull request?",
      a: "No. It opens draft pull requests from sternway/sw-<pr>-<line> branches only, and never marks one ready for review. There is no merge call in the code, and a test fails the build if one appears." },
    { id: "conflict", q: "What happens on a conflict?",
      a: "The Pilot classifies it by rules first. A mechanical or semantic conflict goes to Tirion, which must stay inside the diff budget. A missing feature or a security-sensitive path is refused with its reason, for a person to handle." },
    { id: "crash", q: "What happens if it crashes in the night?",
      a: "Every step is checkpointed, and every side effect is written to a journal before and after it runs. A killed night resumes at the same step, cell and Tirion session, and never repeats a push or opens a second pull request. sternway verify checks this." },
  ] },
  { topic: "Results", questions: [
    { id: "unknown", q: "What does unknown mean?",
      a: "The fix's own test could not give a clean answer on that line: the fix has no test, setup failed, or the test could not load there. Sternway never guesses. An unknown line is reported for a person and never backported." },
    { id: "check", q: "How can I check a night myself?",
      a: "Run npx github:angelraph/sternway verify in a clone. It reads the committed run log offline and runs six checks: duration, unattended, resume, idempotence, gates and integrity." },
  ] },
  { topic: "Cost", questions: [
    { id: "cost", q: "What does it cost to run?",
      a: "Most of the night uses no model. The Pilot asks a small model only when its rules cannot classify a conflict, Tirion runs only on a conflict, and the Purser writes one report. The cost of each Tirion run is recorded and shown on the fix page." },
  ] },
];

function Question({ id, q, a, open, toggle }: { id: string; q: string; a: string; open: boolean; toggle: () => void }) {
  return <div className={p.question} id={`faq-${id}`}>
    <h3>
      <button aria-expanded={open} aria-controls={`answer-${id}`} onClick={toggle}>
        <i aria-hidden="true">{open ? "−" : "+"}</i>{q}
      </button>
    </h3>
    <a className={p.inline} href={`#/faq?q=${id}`} aria-label={`Link to: ${q}`}>#</a>
    <div id={`answer-${id}`} hidden={!open}><p>{a}</p></div>
  </div>;
}

export const FaqPage = ({ search }: PageProps) => <Faq open={search.get("q")} />;

/** `#/faq`: questions grouped by topic. `#/faq?q=<id>` opens one and scrolls to it. */
export function Faq({ open }: { open: string | null }) {
  const [expanded, setExpanded] = useState(() => new Set(open ? [open] : []));
  useEffect(() => {
    if (!open) return;
    setExpanded(current => new Set([...current, open]));
    document.getElementById(`faq-${open}`)?.scrollIntoView({ block: "start" });
  }, [open]);
  function toggle(id: string) {
    setExpanded(current => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  return <>
    <h1>Questions</h1>
    <p className={p.intro}>Short answers to what people ask first. Every question has its own link.</p>
    {topics.map(({ topic, questions }) => <section key={topic} aria-label={topic}>
      <h2>{topic}</h2>
      {questions.map(item => <Question key={item.id} {...item} open={expanded.has(item.id)} toggle={() => toggle(item.id)} />)}
    </section>)}
    <a href="#/docs">Read the docs <span>→</span></a>
  </>;
}
