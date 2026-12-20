// A finished night for the Purser tests: night.jsonl, cell checkpoints and two Herald advisories. No git, no network.
// It holds a crash and resume during resolve, a Sonar retry, a FEATURE_ABSENT refusal, a not_affected cell, an
// unknown one and one still waiting.
import { join } from "node:path";
import type { RepoRef } from "../../src/adapters/github.js";
import { buildOsvRecord, formatOsvJson } from "../../src/advisory/osv.js";
import { advisoryPaths } from "../../src/advisory/paths.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { writeFileAtomic } from "../../src/durability/fsutil.js";
import { RunLog, type RunLogEvent } from "../../src/durability/runlog.js";
import type { Cell, Fix, Trace } from "../../src/types.js";
import { crewConfig } from "./night-crew.js";

export const NIGHT = "2026-12-21";
export const REPO: RepoRef = { owner: "acme", repo: "patient" };
export const CONFIG = crewConfig();

/** A time of this night in IST (HH:MM); hours before noon belong to the next calendar day. */
export function ist(hhmm: string): Date {
  const day = Number(hhmm.slice(0, 2)) < 12 ? "2026-12-22" : NIGHT;
  return new Date(day + "T" + hhmm + ":00.000+05:30");
}

const FIXES: Record<number, Pick<Fix, "title" | "files">> = {
  7287: { title: "fix: forward response trailers", files: ["lib/response-forwarding.js"] },
  7343: { title: "fix: stream payload after http2 close", files: ["lib/reply.js"] },
  7380: { title: "fix: keep-alive | header case", files: ["lib/headers.js"] },
};

export function nightCell(pr: number, line: string, overrides: Partial<Cell> = {}): Cell {
  const fix = FIXES[pr] ?? { title: "fix: something", files: ["lib/x.js"] };
  const id = `sw-${pr}-${line}` as const;
  return {
    id,
    fix: { pr, mergeSha: "d".repeat(40), title: fix.title, body: "", labels: ["backport"], files: fix.files, testFiles: ["test/x.test.js"], additions: 4, deletions: 1, mergedAt: "2026-12-20T10:00:00Z" },
    line,
    baseSha: "e".repeat(40),
    status: "running",
    evidenceDir: "runs/" + NIGHT + "/evidence/" + id,
    updatedAt: ist("06:00").toISOString(),
    ...overrides,
  };
}

function pr(number: number): NonNullable<Cell["pr"]> {
  return { number, url: "https://github.com/acme/patient/pull/" + String(number), draft: true };
}

export const NIGHT_CELLS: Cell[] = [
  nightCell(7343, "5.x", { status: "backported", exposure: "affected", pr: pr(101), wright: { attempts: 2 } }),
  nightCell(7343, "4.x", { status: "not_affected", exposure: "not_affected", refusal: { code: "NOT_AFFECTED", detail: "test green on the line" } }),
  nightCell(7380, "5.x", { status: "refused", exposure: "unknown", refusal: { code: "EXPOSURE_UNKNOWN", detail: "the test could not run" } }),
  nightCell(7380, "4.x", { status: "backported", exposure: "affected", pr: pr(102), wright: { attempts: 2 } }),
  nightCell(7287, "4.x", {
    status: "refused",
    exposure: "affected",
    refusal: { code: "FEATURE_ABSENT", detail: "the line has no lib/response-forwarding.js, which the fix changes" },
  }),
  nightCell(7287, "5.x", { status: "running", exposure: "affected" }),
];

type Step = [string, Omit<RunLogEvent, "pass"> & { pass?: number }];

const STEPS: Step[] = [
  ["19:30", { event: "night.start", pass: 0, data: { passEveryMin: 20, nightHours: 11 } }],
  ["19:30", { event: "process.started", pass: 0 }],
  ["19:30", { event: "pass.started", pass: 1 }],
  ["19:31", { event: "step.done", cell: "sw-7343-4.x", agent: "Surveyor", step: "expose" }],
  ["19:40", { event: "step.done", cell: "sw-7380-5.x", agent: "Surveyor", step: "expose" }],
  ["20:10", { event: "pilot.refuse", cell: "sw-7287-4.x", agent: "Pilot", step: "pick", data: { code: "FEATURE_ABSENT" } }],
  ["20:15", { event: "step.start", cell: "sw-7287-5.x", agent: "Pilot", step: "pick" }],
  ["02:50", { event: "step.attempt", cell: "sw-7343-5.x", agent: "Wright", step: "resolve", data: { attempt: 1, exit: 75, costUsd: 0.14 } }],
  ["03:13", { event: "process.started", pass: 9 }],
  ["03:13", { event: "process.resumed", pass: 9, cell: "sw-7343-5.x", data: { cell: "sw-7343-5.x", fromStep: "resolve" } }],
  ["03:20", { event: "step.attempt", pass: 9, cell: "sw-7343-5.x", agent: "Wright", step: "resolve", data: { attempt: 2, exit: 0, costUsd: 0.12 } }],
  ["03:30", { event: "step.pr", pass: 9, cell: "sw-7343-5.x", agent: "Registrar", step: "register", data: { number: 101 } }],
  ["04:10", { event: "step.attempt", pass: 12, cell: "sw-7380-4.x", agent: "Wright", step: "resolve", data: { attempt: 1, exit: 0, costUsd: 0.09 } }],
  ["04:40", { event: "step.gate", pass: 12, cell: "sw-7380-4.x", agent: "Assayer", step: "verify", data: { status: "ERROR", failedConditions: 1, issues: 2 } }],
  ["04:40", { event: "step.retry", pass: 12, cell: "sw-7380-4.x", agent: "Assayer", step: "verify", data: { attempts: 1, tests: "red_to_green", gate: "ERROR" } }],
  ["04:55", { event: "step.attempt", pass: 13, cell: "sw-7380-4.x", agent: "Wright", step: "resolve", data: { attempt: 2, exit: 0, costUsd: 0.07 } }],
  ["05:10", { event: "step.pr", pass: 13, cell: "sw-7380-4.x", agent: "Registrar", step: "register", data: { number: 102 } }],
  ["05:20", { event: "pass.late", pass: 15, data: { lateByMs: 360_000 } }],
  ["05:25", { event: "cell.error", pass: 15, cell: "sw-7287-5.x", data: { message: "git fetch failed" } }],
  ["05:40", { event: "pass.started", pass: 16 }],
  ["05:40", { event: "pass.heartbeat", pass: 16 }],
  ["06:30", { event: "night.end", pass: 21, data: { passes: 21 } }],
];

function trace(prNumber: number, origin: Trace["origin"], probes: number): Trace {
  const reason = origin === "unknown" ? { reason: "more than 3 skips in a row" } : {};
  return { pr: prNumber, good: "v5.0.0", bad: "f".repeat(40), probes, skips: 0, origin, ...reason, ranges: [{ line: "5.x", introduced: "v5.1.0", fixed: "unreleased", confirmed: true }] };
}

async function writeAdvisory(runDir: string, prNumber: number, origin: Trace["origin"], probes: number): Promise<void> {
  const cells = NIGHT_CELLS.filter((cell) => cell.fix.pr === prNumber);
  const fix = cells[0]?.fix;
  if (fix === undefined) throw new Error("no cell for " + String(prNumber));
  const record = buildOsvRecord({ fix, trace: trace(prNumber, origin, probes), cells, config: CONFIG, repo: REPO, timestamp: ist("06:00").toISOString(), sternwayVersion: "0.1.0" });
  await writeFileAtomic(advisoryPaths(runDir, prNumber).osv, formatOsvJson(record));
}

/** Writes the night under runsRoot/<NIGHT> and the checkpoints under stateRoot; returns the night's run log. */
export async function writeNightFixture(runsRoot: string, stateRoot: string): Promise<RunLog> {
  let clock = ist("19:30");
  const runLog = new RunLog(runsRoot, { night: NIGHT, now: () => clock });
  for (const [time, step] of STEPS) {
    clock = ist(time);
    await runLog.log({ pass: 1, ...step });
  }
  clock = ist("06:30");
  const store = new CheckpointStore(stateRoot);
  for (const cell of NIGHT_CELLS) await store.save({ cell, lastDoneStep: "prepare", savedAt: cell.updatedAt });
  await writeAdvisory(runLog.dir, 7343, { sha: "c".repeat(40), pr: 6911, introducedIn: "v5.1.0" }, 11);
  await writeAdvisory(runLog.dir, 7380, "unknown", 6);
  return runLog;
}

export function nightPaths(root: string): { runsRoot: string; stateRoot: string; runDir: string } {
  return { runsRoot: join(root, "runs"), stateRoot: join(root, "state"), runDir: join(root, "runs", NIGHT) };
}
