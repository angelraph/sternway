/// <reference types="vite/client" />
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import type { ConsoleData, Run } from "../../scripts/console-data.js";

function load<K extends keyof ConsoleData>(name: K): Promise<ConsoleData[K]>;
function load(name: `night-${string}`): Promise<Run>;
async function load(name: string): Promise<unknown> {
  const response = await fetch(`./data/${name}.json`);
  if (!response.ok) throw new Error(`Could not load ${name}`);
  return response.json();
}

export const root = createRoot(document.getElementById("root") as HTMLElement);
root.render(<App />);
async function start() {
  const [nights, fixes, lines, bench, audit, meta] = await Promise.all([
    load("nights"), load("fixes"), load("lines"), load("bench"), load("audit"), load("meta")]);
  const runs = await Promise.all(nights.map(night => load(`night-${night.date}`)));
  root.render(<App data={{ nights, fixes, lines, bench, audit, meta }} runs={runs} />);
}
void start().catch(() => root.render(<App failed />));
