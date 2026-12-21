import { useSyncExternalStore } from "react";

// Media queries as React state. Kept apart from the screens so the shell's first chunk stays small.
export function query(text: string, fallback: boolean) {
  const media = () => window.matchMedia?.(text);
  function subscribe(change: () => void) {
    const list = media();
    list?.addEventListener?.("change", change);
    return () => list?.removeEventListener?.("change", change);
  }
  return () => useSyncExternalStore(subscribe, () => media()?.matches ?? fallback);
}

export const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
/** True when the reader asked for less motion, and when the browser cannot say. */
export const useReduced = query(REDUCED_MOTION, true);
