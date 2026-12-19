// Crash fixture: traces the fix and stops dead after bisect probe 3 until it is killed.
// Usage: trace-crash-child <patientDir> <stateRoot> <runsRoot> <probeLog> <mergeSha>
import { RunLog } from "../../src/durability/runlog.js";
import { runTraceFix } from "../../src/workflow/trace-fix.js";
import { PROBE_LOG_ENV, traceConfig } from "./trace-repo.js";
import type { Fix } from "../../src/types.js";

const [sourceRepo, stateRoot, runsRoot, probeLog, mergeSha] = process.argv.slice(2);
if (sourceRepo === undefined || stateRoot === undefined || runsRoot === undefined || probeLog === undefined || mergeSha === undefined) {
  throw new Error("usage: trace-crash-child <patientDir> <stateRoot> <runsRoot> <probeLog> <mergeSha>");
}
process.env[PROBE_LOG_ENV] = probeLog;

const fix: Fix = {
  pr: 35,
  mergeSha,
  title: "fix: trim both ends",
  body: "",
  labels: [],
  files: [],
  testFiles: ["test/parse.test.mjs"],
  additions: 0,
  deletions: 0,
  mergedAt: "2026-12-18T10:00:00Z",
};

await runTraceFix({
  fix,
  sourceRepo,
  stateRoot,
  config: traceConfig(),
  github: { listPullsForCommit: async () => [] },
  repo: { owner: "acme", repo: "patient" },
  runLog: new RunLog(runsRoot, { night: "2026-12-19" }),
  onProbe: async (event) => {
    if (event.n < 3) return;
    process.stdout.write("PROBE3\n");
    // Park here (the timer keeps the event loop alive) until the parent kills the process.
    await new Promise(() => setInterval(() => undefined, 60_000));
  },
});
process.stdout.write("FINISHED\n");
