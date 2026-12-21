import { useEffect, useState } from "react";
import type * as MenusModule from "./menus.js";

// Only what every first screen needs. The sidebar icons and the j/k keys live in ConsoleFrame.tsx; the command menu
// and the sheets in menus.tsx.

/** The console pages in the sidebar. */
export const sections = [
  { label: "Morning", href: "#/morning" },
  { label: "Nights", href: "#/nights" },
  { label: "Lines", href: "#/lines" },
  { label: "Backport debt", href: "#/debt" },
  { label: "Bench", href: "#/bench" },
  { label: "Advisories", href: "#/advisories" },
];

/** The public pages in the top navigation. */
export const publicPages = [
  { label: "How it works", href: "#/how" },
  { label: "Trust", href: "#/trust" },
  { label: "Verify", href: "#/verify" },
  { label: "Docs", href: "#/docs" },
  { label: "FAQ", href: "#/faq" },
  { label: "Changelog", href: "#/changelog" },
];

/** Every page, for the command menu. */
export const pages = [{ label: "Overview", href: "#/" }, ...publicPages, ...sections];

export const shortcut = typeof navigator !== "undefined" && navigator.userAgent.includes("Mac") ? "⌘ K" : "Ctrl K";

/** The address, and whether the command menu or a sheet is open. Ctrl+K works in both layouts. */
export function useNavigation() {
  const [hash, setHash] = useState(location.hash);
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    function change() {
      setHash(location.hash);
      setOpen(false);
      setSheet(false);
    }
    function keydown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSheet(false);
        setOpen(!open);
      }
    }
    window.addEventListener("hashchange", change);
    window.addEventListener("keydown", keydown);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("keydown", keydown);
    };
  }, [open]);
  return { hash, open, setOpen, sheet, setSheet };
}

type Menus = typeof MenusModule;
let menus: Menus | undefined;
/**
 * Loads the command menu and the sheets once: at once when one is wanted, otherwise when the browser is idle after the
 * first five seconds, so loading them never re-renders the page while it is still settling.
 */
export function useMenus(wanted: boolean) {
  const [loaded, setLoaded] = useState(menus);
  useEffect(() => {
    if (loaded) return;
    let live = true;
    const load = () => import("./menus.js").then(module => {
      menus = module;
      if (live) setLoaded(module);
    });
    if (wanted) void load();
    let idle: number | undefined;
    const timer = setTimeout(() => {
      if (window.requestIdleCallback) idle = window.requestIdleCallback(() => void load());
      else void load();
    }, 5000);
    return () => {
      live = false;
      clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
    };
  }, [loaded, wanted]);
  return loaded;
}
