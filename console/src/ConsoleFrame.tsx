import { useEffect, type ReactNode } from "react";
import type { ConsoleData } from "../../scripts/console-data.js";
import { Sheet } from "./menus.js";
import { sections } from "./navigation.js";
import s from "./frame.module.css";

export interface FrameProps {
  data: ConsoleData | undefined;
  hash: string;
  path: string;
  brand: ReactNode;
  jump: ReactNode;
  menu: ReactNode;
  theme: ReactNode;
  banner: ReactNode;
  sheet: boolean;
  /** The command menu or a sheet is open, so j, k and the brackets belong to it. */
  busy: boolean;
  close: () => void;
  children: ReactNode;
}

const icons: Record<string, string> = {
  "#/morning": "M14 11A6 6 0 0 1 5 2a6.4 6.4 0 1 0 9 9Z",
  "#/nights": "M2 3h12M2 8h12M2 13h12",
  "#/lines": "M4 2v9m0-3h4q4 0 4-3M2 13a2 2 0 1 0 4 0 2 2 0 1 0-4 0M10 3a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  "#/debt": "M2 2h12v12H2zM2 8h12M8 2v12",
  "#/bench": "M2 14h12M4 11V7m4 4V2m4 9V5",
  "#/advisories": "M8 2l5 2v4c0 3-2 5-5 6-3-1-5-3-5-6V4Z",
};

/** j and k move between links, Enter follows one, and [ and ] switch nights. */
function navigate(key: string, nights: ConsoleData["nights"]) {
  if (key === "[" || key === "]") {
    const index = nights.findIndex(night => location.hash === `#/night/${night.date}`);
    const next = nights[Math.max(index, 0) + (key === "[" ? 1 : -1)];
    if (next) location.hash = `#/night/${next.date}`;
  }
  if (key !== "j" && key !== "k") return;
  const links = [...document.querySelectorAll<HTMLAnchorElement>("main a, nav a")];
  const current = links.findIndex(link => link === document.activeElement);
  const start = links.findIndex(link => link.closest("main"));
  const index = current < 0 ? Math.max(start, 0) : current + (key === "j" ? 1 : -1);
  links.at(index % links.length)?.focus(); // Native Enter follows the focused link.
}

function useKeys(nights: ConsoleData["nights"], busy: boolean) {
  useEffect(() => {
    if (busy) return;
    function keydown(e: KeyboardEvent) {
      if (!e.ctrlKey && !e.metaKey && !e.altKey) navigate(e.key, nights);
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [nights, busy]);
}

function Sidebar({ label, active, hash, data, theme }: { label: string; active: string; hash: string; data: ConsoleData | undefined; theme: ReactNode }) {
  const nights = data?.nights ?? [];
  return <>
    <nav aria-label={label}>
      {sections.map(({ label: name, href }) => <a key={href} href={href} aria-current={active === name ? "page" : undefined}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d={icons[href]} /></svg>
        {name}
      </a>)}
    </nav>
    <section>
      <h2>Recent nights</h2>
      {!nights.length && data && <p>No runs yet</p>}
      {nights.slice(0, 8).map(({ date }) => <a key={date} href={`#/night/${date}`} aria-current={hash === `#/night/${date}` ? "page" : undefined}><code>{date}</code></a>)}
    </section>
    {theme}
  </>;
}

/** The console layout: a calm sidebar on wide screens, a drawer opened from the header below 768px. */
export function ConsoleFrame({ data, hash, path, brand, jump, menu, theme, banner, sheet, busy, close, children }: FrameProps) {
  useKeys(data?.nights ?? [], busy);
  const active = sections.find(section => path === section.href)?.label ?? (path.startsWith("#/fix/") ? "Fix" : "Nights");
  return <>
    <aside className={s.sidebar}>{brand}{jump}<Sidebar label="Console" {...{ active, hash, data, theme }} /></aside>
    <div className={s.content}>
      {banner}
      <header className={s.bar}>{menu}Night console <span>/</span> {active}</header>
      {children}
      <footer className={s.keys}><kbd>j</kbd><kbd>k</kbd> Move <kbd>Enter</kbd> Open <kbd>[</kbd><kbd>]</kbd> Switch nights</footer>
    </div>
    {sheet && <Sheet label="Console menu" side="left" close={close}>{brand}<Sidebar label="Console menu" {...{ active, hash, data, theme }} /></Sheet>}
  </>;
}
