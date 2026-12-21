import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ConsoleData } from "../../scripts/console-data.js";
import { publicPages } from "./navigation.js";
import s from "./frame.module.css";

// The command menu and the mobile sheets. Their own chunk: the first screen never needs them, so the shell loads
// them when the browser is idle, or at once when the reader asks for one.

type Link = { href: string; label: string };
const focusable = "a[href], button:not([disabled]), input";

/** The drawer and the menu sheet below 768px: focus stays inside, Escape closes, and so does navigation. */
export function Sheet({ label, side, close, children }: { label: string; side: "left" | "top"; close: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const closer = useRef(close);
  closer.current = close;
  useEffect(() => {
    const node = panel.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    node?.querySelector<HTMLElement>(focusable)?.focus();
    function keydown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        closer.current();
        return;
      }
      if (e.key !== "Tab" || !node) return;
      const items = [...node.querySelectorAll<HTMLElement>(focusable)];
      const edge = e.shiftKey ? items[0] : items.at(-1);
      if (document.activeElement === edge || !node.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? items.at(-1) : items[0])?.focus();
      }
    }
    node?.addEventListener("keydown", keydown);
    return () => {
      node?.removeEventListener("keydown", keydown);
      opener?.focus();
    };
  }, []);
  return <div className={s.sheet} data-side={side}>
    <div ref={panel} role="dialog" aria-modal="true" aria-label={label}>
      <button onClick={close}>Close</button>
      {children}
    </div>
    <button className={s.scrim} aria-label="Close menu" tabIndex={-1} onClick={close} />
  </div>;
}

/** The top navigation below 768px: a sheet from the top with every public page. */
export function SiteSheet({ close, children }: { close: () => void; children: ReactNode }) {
  return <Sheet label="Site menu" side="top" close={close}>
    <nav aria-label="Site menu">{publicPages.map(({ label, href }) => <a key={href} href={href}>{label}</a>)}</nav>
    <a className={s.primary} href="#/morning">Open console</a>
    {children}
  </Sheet>;
}

/** Every page, then every night, fix and line in the data. */
export function destinations(pages: Link[], data: ConsoleData | undefined): Link[] {
  if (!data) return pages;
  return [
    ...pages,
    ...data.nights.map(({ date }) => ({ label: `Night ${date}`, href: `#/night/${date}` })),
    ...data.fixes.map(pr => ({ label: `Fix #${pr}`, href: `#/fix/${pr}` })),
    ...data.lines.map(line => ({ label: `Line ${line}`, href: `#/lines?line=${encodeURIComponent(line)}` })),
  ];
}

export function Commands({ pages, data, close }: { pages: Link[]; data: ConsoleData | undefined; close: () => void }) {
  const links = destinations(pages, data);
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
