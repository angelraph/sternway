import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { animate } from "motion/mini";
import type { Entry, State } from "./report.js";
import s from "./screens.module.css";

const preference = () => window.matchMedia?.("(prefers-reduced-motion: reduce)");
function subscribe(change: () => void) {
  const media = preference();
  media?.addEventListener?.("change", change);
  return () => media?.removeEventListener?.("change", change);
}
export const useReduced = () => useSyncExternalStore(subscribe, () => preference()?.matches ?? true);

const labels = {
  affected: ["■", "Affected"], backported: ["◧", "Backported"], not_affected: ["□", "Unaffected"],
  refused: ["⊘", "Refused"], unknown: ["⬚", "Unknown"],
};
export function Status({ state, label }: { state: State; label?: string }) {
  const [glyph, name] = labels[state];
  return <span className={s.status} data-state={state}><i aria-hidden="true">{glyph}</i>{label ?? name}</span>;
}

export function Gate({ gate }: { gate: Entry["data"] | undefined }) {
  if (!gate || !["OK", "ERROR"].includes(gate.status ?? "")) return <Status state="unknown" />;
  const passed = gate.status === "OK";
  return <span className={s.status} data-state={passed ? "backported" : "affected"}>
    <i aria-hidden="true">●</i>{passed ? "Passed" : "Failed"}</span>;
}

export function Hint({ href, children, detail }: { href: string; children: ReactNode; detail: string }) {
  const [position, show] = useState<{ top: number; left: number }>();
  const ref = useRef<HTMLAnchorElement>(null);
  const card = useRef<HTMLElement>(null);
  const reduced = useReduced();
  function reveal() {
    const rect = ref.current?.getBoundingClientRect();
    if (rect) show({ top: Math.min(rect.bottom, window.innerHeight - 108), left: Math.max(8, Math.min(rect.left, window.innerWidth - 328)) });
  }
  useLayoutEffect(() => {
    if (!position || reduced || !card.current?.animate) return;
    const transition = animate(card.current, { opacity: [0, 1] }, { duration: 0.12, delay: 0.08 });
    return () => transition.cancel();
  }, [position, reduced]);
  return <a ref={ref} href={href} aria-description={detail} onFocus={reveal} onMouseEnter={reveal}
    onBlur={() => show(undefined)} onMouseLeave={() => show(undefined)} onKeyDown={e => { if (e.key === "Escape") show(undefined); }}>
    {children}{position && <code style={position} ref={card} aria-hidden="true" className={s.hint}>{detail}</code>}
  </a>;
}
