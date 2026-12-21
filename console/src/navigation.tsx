import { useEffect, useRef, useState } from "react";
import type { ConsoleData } from "../../scripts/console-data.js";
import s from "./frame.module.css";

export const sections = [
  { label: "Overview", href: "#/", icon: "M2 3h12M2 8h12M2 13h7" },
  { label: "Morning", href: "#/morning", icon: "M14 11A6 6 0 0 1 5 2a6.4 6.4 0 1 0 9 9Z" },
  { label: "Lines", href: "#/lines", icon: "M4 2v9m0-3h4q4 0 4-3M2 13a2 2 0 1 0 4 0 2 2 0 1 0-4 0M10 3a2 2 0 1 0 4 0 2 2 0 1 0-4 0" },
  { label: "Backport debt", href: "#/debt", icon: "M2 2h12v12H2zM2 8h12M8 2v12" },
  { label: "Bench", href: "#/bench", icon: "M2 14h12M4 11V7m4 4V2m4 9V5" },
];

export function destinations(data: ConsoleData) {
  return [
    ...data.nights.map(({ date }) => ({ label: `Night ${date}`, href: `#/night/${date}` })),
    ...data.fixes.map(pr => ({ label: `Fix #${pr}`, href: `#/fix/${pr}` })),
    ...data.lines.map(line => ({ label: `Line ${line}`, href: `#/lines?line=${encodeURIComponent(line)}` })),
  ];
}

type Link = { href: string; label: string };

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

export function useNavigation(nights: ConsoleData["nights"]) {
  const [hash, setHash] = useState(location.hash);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function change() {
      setHash(location.hash);
      setOpen(false);
    }
    function keydown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!open);
      } else if (!open && !e.ctrlKey && !e.metaKey && !e.altKey) {
        navigate(e.key, nights);
      }
    }
    window.addEventListener("hashchange", change);
    window.addEventListener("keydown", keydown);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("keydown", keydown);
    };
  }, [nights, open]);
  return { hash, open, setOpen };
}

export function Commands({ links, close }: { links: Link[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, select] = useState(0);
  const results = links.filter(link => link.label.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    node?.querySelector("input")?.focus();
    return () => node?.close();
  }, []);
  useEffect(() => {
    document.getElementById(`result-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [index, query]);
  return <dialog ref={dialog} aria-label="Jump to" onCancel={close} className={s.menu}>
    <div className={s.bar}>
      <input role="combobox" aria-label="Search console" aria-controls="results" aria-expanded="true"
        aria-activedescendant={results.length ? `result-${index}` : undefined}
        placeholder="Find a fix, line or night…" value={query}
        onChange={e => { setQuery(e.target.value); select(0); }}
        onKeyDown={e => {
          if (e.key === "Escape") close();
          if (!results.length) return;
          if (e.key === "Enter") {
            location.hash = results[index]?.href ?? "#/";
            close();
          }
          if (["ArrowDown", "ArrowUp"].includes(e.key)) {
            e.preventDefault();
            select((index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
          }
        }} />
      <button onClick={close}>Esc</button>
    </div>
    <div role="listbox" id="results" aria-label="Destinations">
      {results.map(({ href, label }, i) => <a role="option" key={href} href={href} id={`result-${i}`}
        tabIndex={-1} aria-selected={i === index} onClick={close}>{label}</a>)}
    </div>
    {!results.length && <p>No matching destinations.</p>}
  </dialog>;
}
