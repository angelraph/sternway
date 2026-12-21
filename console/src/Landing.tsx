import { lazy, Suspense } from "react";
import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { cells, type Cell } from "./report.js";
import type { PageProps } from "./routes.js";
import s from "./summary.module.css";

const More = lazy(() => import("./LandingMore.js").then(m => ({ default: m.LandingMore })));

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

export const LandingPage = ({ data, runs }: PageProps) => data && <Landing data={data} runs={runs} />;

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
    {!night && <p className={s.note}>No nights recorded yet. The first published run will fill these figures.</p>}
    <Suspense fallback={<div className={s.more} />}><More night={night?.date} /></Suspense>
  </>;
}
