import { lazy, type ComponentType } from "react";
import type { ConsoleData, Run } from "../../scripts/console-data.js";
import * as landing from "./Landing.js";

/** What every page receives. Pages with `data: true` render only once the committed data has loaded. */
export interface PageProps {
  data: ConsoleData | undefined;
  runs: Run[];
  path: string;
  search: URLSearchParams;
}

export interface Route {
  name: string;
  layout: "public" | "console";
  data: boolean;
  load: () => Promise<unknown>;
  Page: ComponentType<PageProps>;
}

type Module = Record<string, unknown>;

// Each page is its own chunk, and each chunk exports a component that takes PageProps, so the entry holds only this
// table. React.lazy loads a page on its first visit, and preload() warms it before the click.
// The first letter of the layout says where the page lives: P for the public pages, C for the console. A lower case
// letter means the page needs the committed data first. The route's name is its path.
const table: [string, string, () => Promise<Module>, string][] = [
  // The landing page is the first screen, so it ships with the entry rather than as a second request.
  // It paints its statement before the data arrives, as the morning report paints its title.
  ["#/", "P", () => Promise.resolve(landing), "LandingPage"],
  ["#/how", "P", () => import("./How.js"), "HowPage"],
  ["#/trust", "P", () => import("./Trust.js"), "Trust"],
  ["#/verify", "P", () => import("./Verify.js"), "Verify"],
  ["#/faq", "P", () => import("./Faq.js"), "FaqPage"],
  ["#/docs", "P", () => import("./Docs.js"), "Docs"],
  ["#/changelog", "P", () => import("./Changelog.js"), "Changelog"],
  ["#/morning", "C", () => import("./Morning.js"), "MorningRoute"],
  ["#/nights", "c", () => import("./Nights.js"), "NightsPage"],
  ["#/lines", "c", () => import("./Lines.js"), "LinesPage"],
  ["#/debt", "c", () => import("./Debt.js"), "DebtPage"],
  ["#/bench", "c", () => import("./Bench.js"), "BenchPage"],
  ["#/advisories", "c", () => import("./Advisories.js"), "AdvisoriesPage"],
  // These two take the rest of the path: a night's date or a fix's number.
  ["#/night/", "c", () => import("./Night.js"), "NightRoute"],
  ["#/fix/", "c", () => import("./Fix.js"), "FixRoute"],
];
const routes = table.map(([name, kind, load, page]): Route => ({
  name, load, layout: kind.toLowerCase() === "p" ? "public" : "console", data: kind === kind.toLowerCase(),
  Page: lazy(() => load().then(module => ({ default: module[page] as ComponentType<PageProps> }))),
}));

/** The route for a hash path such as `#/night/2026-12-21`, or undefined for the not found page. */
export function match(path: string): Route | undefined {
  const key = path || "#/";
  // "#/" is the landing page only; the other names ending in a slash take the rest of the path.
  return routes.find(({ name }) => (name.length > 2 && name.endsWith("/")
    ? key.length > name.length && key.startsWith(name)
    : name === key));
}

/** Route names whose chunk has been requested ahead of a visit. */
export const preloaded = new Set<string>();

export function preload(href: string) {
  const target = match(href.split("?")[0] ?? "");
  if (!target || preloaded.has(target.name)) return;
  preloaded.add(target.name);
  target.load().catch(() => preloaded.delete(target.name));
}
