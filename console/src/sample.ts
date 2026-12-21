// Test helper: the console data exactly as `npm run console:build -- --fixtures` publishes it.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildData, type Run } from "../../scripts/console-data.js";

export function sample() {
  const root = mkdtempSync(join(tmpdir(), "console-sample-"));
  try {
    const data = buildData(root, true);
    const runs = data.nights.map(({ date }) =>
      JSON.parse(readFileSync(join(root, "console/public/data", `night-${date}.json`), "utf8")) as Run);
    return { data, runs, run: runs[0] as Run };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function reducedMotion(matches: boolean) {
  return Object.assign(new EventTarget(), { matches });
}

/** A matchMedia stub that answers the motion query with `motion` and the width query with `narrow`. */
export function screenMedia(motion: ReturnType<typeof reducedMotion>, narrow = reducedMotion(false)) {
  return (query: string) => (query.includes("max-width") ? narrow : motion);
}
