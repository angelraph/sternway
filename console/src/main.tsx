/// <reference types="vite/client" />
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import type { ConsoleData } from "../../scripts/console-data.js";

async function load<K extends keyof ConsoleData>(name: K): Promise<ConsoleData[K]> {
  const response = await fetch(`./data/${name}.json`);
  if (!response.ok) throw new Error(`Could not load ${name}`);
  return response.json();
}

export const root = createRoot(document.getElementById("root") as HTMLElement);
root.render(<App />);
Promise.all([load("nights"), load("fixes"), load("lines"), load("bench")]).then(
  ([nights, fixes, lines, bench]) => root.render(<App data={{ nights, fixes, lines, bench }} />),
  () => root.render(<App failed />),
);
