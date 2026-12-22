import { lazy, Suspense } from "react";
import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { featuredNight } from "./featured.js";
import type { PageProps } from "./routes.js";
import s from "./summary.module.css";

// The entry carries only the statement and the two buttons, which paint before the data arrives. The announcement
// needs the data, so it comes with the product window and every section below it, in one chunk loaded after first
// paint. Each keeps its space while it loads, so the hero never moves.
const more = () => import("./LandingMore.js");
const Announcement = lazy(() => more().then(m => ({ default: m.Announcement })));
const Window = lazy(() => more().then(m => ({ default: m.HeroWindow })));
const More = lazy(() => more().then(m => ({ default: m.LandingMore })));

export const LandingPage = ({ data, runs }: PageProps) => <Landing data={data} runs={runs} />;

/** `#/`: the front door. The first screen is the product working: the latest night's matrix in a framed window. */
export function Landing({ data, runs }: { data: ConsoleData | undefined; runs: Run[] }) {
  const run = runs.find(item => item.date === featuredNight(data?.nights ?? [])?.date);
  const frame = <div className={s.window} />;
  const bar = <p className={s.announce} aria-hidden="true" />;
  return <>
    {data ? <Suspense fallback={bar}><Announcement data={data} run={run} runs={runs} /></Suspense> : bar}
    <section className={s.hero} aria-labelledby="hero-title">
      <h1 id="hero-title">Every fix reaches every release line that needs it. By morning, with proof.</h1>
      <p>When a fix lands on main, Sternway runs its own test on every supported release line, backports it where the
        test fails, and opens a draft pull request once SonarQube passes.</p>
      <div className={s.actions}>
        <a className={s.filled} href="#/morning" data-preload>Open the console</a>
        <a className={s.quiet} href="#/how">How it works</a>
      </div>
    </section>
    {data ? <Suspense fallback={frame}><Window data={data} run={run} runs={runs} /></Suspense> : frame}
    {data ? <Suspense fallback={<div className={s.more} />}><More data={data} runs={runs} /></Suspense> : <div className={s.more} />}
  </>;
}
