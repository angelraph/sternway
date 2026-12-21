import { useLayoutEffect, useRef, useState } from "react";
import { animate } from "motion/mini";
import { Bench } from "./Bench.js";
import { Debt } from "./Debt.js";
import { Landing } from "./Landing.js";
import { Lines } from "./Lines.js";
import { Morning } from "./Morning.js";
import { Timeline } from "./Timeline.js";
import { Fix } from "./Fix.js";
import { useReduced } from "./shared.js";
import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { Commands, destinations, sections, useNavigation } from "./navigation.js";
import s from "./frame.module.css";

function nightLink(date: string) {
  return <a key={date} href={`#/night/${date}`}><code>{date}</code><span>View night →</span></a>;
}

function Screen({ data, hash, runs }: { data: ConsoleData; hash: string; runs: Run[] }) {
  const [path, search] = hash.split("?");
  const line = new URLSearchParams(search).get("line");
  if (path === "#/lines") return <Lines selected={line} data={data} runs={runs} />;
  if (path === "#/bench") return <Bench bench={data.bench} />;
  if (path === "#/debt") return <Debt audit={data.audit} />;
  if (!path || path === "#/") return <Landing data={data} runs={runs} />;
  const fix = data.fixes.find(pr => path === `#/fix/${pr}`);
  if (fix) {
    const run = runs.find(item => item.fixes.includes(fix));
    return <>
      <h1>Fix <code>#{fix}</code></h1>
      {run && <Fix run={run} fix={fix} />}
      <h2>Recorded on</h2>
      {data.nights.filter(night => night.fixes.includes(fix)).map(night => nightLink(night.date))}
    </>;
  }
  const morning = path === "#/morning";
  const night = morning ? data.nights[0] : data.nights.find(item => path === `#/night/${item.date}`);
  const run = runs.find(item => item.date === night?.date);
  if (run && morning) return <Morning run={run} />;
  return <Night morning={morning} night={night} run={run} />;
}

function Night({ morning, night, run }: { run: Run | undefined; morning: boolean; night: ConsoleData["nights"][number] | undefined }) {
  if (!morning && !night) return <><h1>Not found</h1><a href="#/morning">Return to morning →</a></>;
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

export function App({ data, failed, runs = [] }: { data?: ConsoleData; failed?: boolean; runs?: Run[] }) {
  const reduced = useReduced();
  const [light, setLight] = useState(false);
  const nights = data?.nights ?? [];
  const { hash, open, setOpen } = useNavigation(nights);
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!main.current?.animate || reduced) return;
    const transition = animate(main.current, { opacity: [0, 1], transform: ["translateY(4px)", "translateY(0)"] },
      { duration: 0.16, ease: [0.2, 0, 0, 1] });
    return () => transition.cancel();
  }, [hash, reduced, data]);
  const route = hash.split("?")[0] || "#/";
  const active = sections.find(section => route === section.href)?.label ?? (route.startsWith("#/fix/") ? "Fixes" : "Nights");
  return <div className={s.frame} data-theme={light ? "light" : "dark"}>
    <aside>
      <div className={s.brand}>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
          <path d="M1 2h18v3H1zm0 6h13v3H1zm0 6h8v3H1z" />
        </svg>Sternway
      </div>
      <button className={s.search} onClick={() => setOpen(true)}>Jump to… <kbd>⌘ K</kbd></button>
      <nav aria-label="Console">
        {sections.map(({ label, href, icon }) => <a key={href} href={href} aria-current={active === label ? "page" : undefined}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d={icon} /></svg>
          {label}
        </a>)}
      </nav>
      <section>
        <h2>Recent nights</h2>
        {!nights.length && data && <p>No runs yet</p>}
        {nights.slice(0, 8).map(({ date }) => <a key={date} href={`#/night/${date}`} aria-current={hash === `#/night/${date}` ? "page" : undefined}><code>{date}</code></a>)}
      </section>
      <button className={s.theme} onClick={() => setLight(!light)}>{light ? "Dark" : "Light"} theme</button>
    </aside>
    <div className={s.content}>
      {data?.meta.sample && <p className={s.banner} role="note">
        <b aria-hidden="true">⬚</b> Sample data, not a real night. Built from console/fixtures with --fixtures.
      </p>}
      <header className={s.bar}>Night console <span>/</span> {active}</header>
      <main ref={main} key={hash}>
        {data ? <Screen data={data} hash={hash} runs={runs} /> : <p role="status">{failed ? "Console data unavailable. Reload to retry." : "Loading console…"}</p>}
      </main>
      <footer><kbd>j</kbd><kbd>k</kbd> Move <kbd>Enter</kbd> Open <kbd>[</kbd><kbd>]</kbd> Switch nights</footer>
    </div>
    {open && <Commands links={[...sections, ...(data ? destinations(data) : [])]} close={() => setOpen(false)} />}
  </div>;
}
