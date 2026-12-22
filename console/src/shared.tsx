import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { animate } from "motion/mini";
import { query, useReduced } from "./media.js";
import { gateResult, health, type Entry, type State } from "./report.js";
import s from "./screens.module.css";

export { useReduced } from "./media.js";
/** True below 768px: the exposure matrix becomes one card per fix. The layouts switch in CSS. */
export const useNarrow = query("(max-width: 767px)", false);

const labels = {
  affected: ["■", "Affected"], backported: ["◧", "Draft PR"], not_affected: ["□", "Unaffected"],
  refused: ["⊘", "Refused"], unknown: ["⬚", "Unknown"],
};
export function Status({ state, label }: { state: State; label?: string | undefined }) {
  const [glyph, name] = labels[state];
  return <span className={s.status} data-state={state}><i aria-hidden="true">{glyph}</i>{label ?? name}</span>;
}

/** Passed for OK and Failed for ERROR. Anything else is no result, and with a `line` it says so in words. */
export function Gate({ gate, line }: { gate: Entry["data"] | undefined; line?: string | undefined }) {
  const result = gateResult(gate?.status);
  if (!result) return <Status state="unknown" label={line && health(gate?.status, line)} />;
  const passed = result === "passed";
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
