import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { Morning } from "./Morning.js";
import { nightLink, NotFound } from "./NotFound.js";
import { Timeline } from "./Timeline.js";
import type { PageProps } from "./routes.js";
import s from "./frame.module.css";

type Night = ConsoleData["nights"][number];

function NightView({ morning, night, run }: { morning: boolean; night: Night | undefined; run: Run | undefined }) {
  return <>
    <h1>{morning ? "Morning report" : <>Night of <code>{night?.date}</code></>}</h1>
    {night ? <>
      {morning && nightLink(night.date)}
      {run ? <Timeline run={run} /> : <div className={s.row}>Events <code>{night.events}</code> Resumes <code>{night.resumes}</code></div>}
      <h2>Fixes</h2>
      {!night.fixes.length && <p>No fixes recorded this night.</p>}
      {night.fixes.map(pr => <a key={pr} href={`#/fix/${pr}`}><code>#{pr}</code><span>View fix →</span></a>)}
    </> : <>
      <h2>Night log</h2>
      <p>No nights recorded yet. The first published run will appear here.</p>
      <h2>Explore</h2>
      <a href="#/lines">Release lines <span>→</span></a>
      <a href="#/bench">Benchmark results <span>→</span></a>
    </>}
  </>;
}

/** `#/morning`: the latest night's report, or what is known when its log is not published. */
export function MorningPage({ data, runs }: { data: ConsoleData; runs: Run[] }) {
  const night = data.nights[0];
  const run = runs.find(item => item.date === night?.date);
  if (run) return <Morning run={run} />;
  return <NightView morning night={night} run={undefined} />;
}

export const MorningRoute = ({ data, runs }: PageProps) => data && <MorningPage data={data} runs={runs} />;
export const NightRoute = ({ data, runs, path }: PageProps) =>
  data && <NightPage data={data} runs={runs} date={path.slice("#/night/".length)} />;

/** `#/night/<date>`: the timeline replay of one night. */
export function NightPage({ data, runs, date }: { data: ConsoleData; runs: Run[]; date: string }) {
  const night = data.nights.find(item => item.date === date);
  if (!night) return <NotFound />;
  return <NightView morning={false} night={night} run={runs.find(item => item.date === date)} />;
}
