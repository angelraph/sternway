import { useLayoutEffect, useRef, useState } from "react";
import { animate } from "motion/mini";
import type { ConsoleData } from "../../scripts/console-data.js";
import { Commands, destinations, sections, useNavigation } from "./navigation.js";
import s from "./frame.module.css";

function nightLink(date: string) {
  return <a key={date} href={`#/night/${date}`}><code>{date}</code><span>View night →</span></a>;
}

function Screen({ data, hash }: { data: ConsoleData; hash: string }) {
  const [path, search] = hash.split("?");
  const line = new URLSearchParams(search).get("line");
  if (path === "#/lines") {
    return <>
      <h1>Release lines</h1>
      {!data.lines.length && <p>No release lines recorded.</p>}
      {data.lines.map(name => <div key={name}>
        <a href={`#/lines?line=${encodeURIComponent(name)}`} aria-current={line === name ? "location" : undefined}>
          <code>{name}</code><span>{line === name ? "Selected" : "View nights →"}</span>
        </a>
        {line === name && data.nights.filter(night => night.lines.includes(name)).map(night => nightLink(night.date))}
      </div>)}
    </>;
  }
  if (path === "#/bench") {
    return <>
      <h1>Bench</h1>
      {!data.bench.length && <p>No benchmark results published.</p>}
      {data.bench.map(run => <div className={s.row} key={run.track + run.date}>
        <code>{run.date}</code>{run.track === "bench" ? "BackportBench" : "TraceBench"}
        <span>Cases: <code>{run.cases.length}</code></span>
      </div>)}
    </>;
  }
  const fix = data.fixes.find(pr => path === `#/fix/${pr}`);
  if (fix) {
    return <>
      <h1>Fix <code>#{fix}</code></h1>
      <h2>Recorded on</h2>
      {data.nights.filter(night => night.fixes.includes(fix)).map(night => nightLink(night.date))}
    </>;
  }
  const morning = !path || path === "#/";
  const night = morning ? data.nights[0] : data.nights.find(item => path === `#/night/${item.date}`);
  return <Night morning={morning} night={night} />;
}

function Night({ morning, night }: { morning: boolean; night: ConsoleData["nights"][number] | undefined }) {
  if (!morning && !night) return <><h1>Not found</h1><a href="#/">Return to morning →</a></>;
  return <>
    <h1>{morning ? "Morning report" : <>Night of <code>{night?.date}</code></>}</h1>
    {night ? <>
      {morning && nightLink(night.date)}
      <div className={s.row}>Events <code>{night.events}</code> Resumes <code>{night.resumes}</code></div>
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

export function App({ data, failed }: { data?: ConsoleData; failed?: boolean }) {
  const [light, setLight] = useState(false);
  const nights = data?.nights ?? [];
  const { hash, open, setOpen } = useNavigation(nights);
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!main.current?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const transition = animate(main.current, { opacity: [0, 1], transform: ["translateY(4px)", "translateY(0)"] },
      { duration: 0.16, ease: [0.2, 0, 0, 1] });
    return () => transition.cancel();
  }, [hash]);
  const active = sections.slice(1).find(section => hash.split("?")[0] === section.href)?.label ?? "Nights";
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
      <header className={s.bar}>Night console <span>/</span> {active}</header>
      <main ref={main} key={hash}>
        {data ? <Screen data={data} hash={hash} /> : <p role="status">{failed ? "Console data unavailable. Reload to retry." : "Loading console…"}</p>}
      </main>
      <footer><kbd>j</kbd><kbd>k</kbd> Move <kbd>Enter</kbd> Open <kbd>[</kbd><kbd>]</kbd> Switch nights</footer>
    </div>
    {open && <Commands links={[...sections, ...(data ? destinations(data) : [])]} close={() => setOpen(false)} />}
  </div>;
}
