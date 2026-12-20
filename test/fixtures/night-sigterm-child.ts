// SIGTERM fixture: a night whose first cell step takes a while; the parent signals while it runs.
// Usage: night-sigterm-child <stateRoot> <runsRoot>
import { runNight } from "../../src/workflow/night.js";
import { fakeCrew } from "./night-crew.js";

const [stateRoot, runsRoot] = process.argv.slice(2);
if (stateRoot === undefined || runsRoot === undefined) throw new Error("usage: night-sigterm-child <stateRoot> <runsRoot>");

const { crew } = fakeCrew(stateRoot, {
  cell: () => {
    process.stdout.write("IN_STEP\n");
    return { outcome: "registered", ms: 500 };
  },
});

await runNight(
  { passEveryMin: 20, nightHours: 1, maxCellsPerPass: 6, lines: ["5.x", "4.x"] },
  { stateRoot, runsRoot, crew, admitted: async () => true },
);
process.exitCode = 0;
