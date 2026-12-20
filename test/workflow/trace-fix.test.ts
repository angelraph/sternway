import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CommitPull } from "../../src/adapters/github.js";
import type { CommandRunner } from "../../src/crew/surveyor.js";
import { originLine } from "../../src/crew/tracer.js";
import { parseJsonLines } from "../../src/durability/fsutil.js";
import { RunLog } from "../../src/durability/runlog.js";
import type { NightLogLine } from "../../src/types.js";
import {
  TraceCheckpointError,
  bisectLogPath,
  loadTraceCheckpoint,
  runTraceFix,
  sourceClonePath,
  traceCheckpointPath,
  type TraceFixInput,
} from "../../src/workflow/trace-fix.js";
import { BUG_COMMIT, PROBE_LOG_ENV, createTraceRepo, traceConfig, traceFix, type TraceRepo } from "../fixtures/trace-repo.js";
import { killHard, makeTempDir, removeTempDir, spawnUntil } from "../helpers/child.js";

let root: string;
let repo: TraceRepo;
let skipRepo: TraceRepo;

beforeAll(async () => {
  root = await makeTempDir("trace-fix");
  [repo, skipRepo] = await Promise.all([createTraceRepo(root), createTraceRepo(root, { skipStretch: true })]);
}, 120_000);

afterAll(async () => {
  await removeTempDir(root);
});

const NIGHT = "2026-12-19";

function fakeGitHub(fixture: TraceRepo) {
  return {
    listPullsForCommit: async (_repo: unknown, sha: string): Promise<CommitPull[]> =>
      sha === fixture.commits[BUG_COMMIT] ? [{ number: 17, title: "perf: faster parse", mergedAt: "2026-06-01T00:00:00Z", mergeSha: sha }] : [],
  };
}

function scenario(name: string, overrides: Partial<TraceFixInput> = {}, fixture: TraceRepo = repo): TraceFixInput {
  return {
    fix: traceFix(fixture),
    sourceRepo: fixture.dir,
    stateRoot: join(root, name, "state"),
    config: traceConfig(),
    github: fakeGitHub(fixture),
    repo: { owner: "acme", repo: "patient" },
    runLog: new RunLog(join(root, name, "runs"), { night: NIGHT }),
    now: () => new Date("2026-12-19T15:00:00.000Z"),
    ...overrides,
  };
}

async function events(name: string): Promise<NightLogLine[]> {
  return parseJsonLines(await readFile(join(root, name, "runs", NIGHT, "night.jsonl"), "utf8")) as NightLogLine[];
}

async function probeNumbers(name: string): Promise<number[]> {
  return (await events(name)).filter((line) => line.event === "tracer.probe").map((line) => Number(line.data?.n));
}

async function lines(path: string): Promise<string[]> {
  return (await readFile(path, "utf8")).split("\n").filter((line) => line !== "");
}

const forbidden: CommandRunner = () => Promise.reject(new Error("no probe may run"));

describe("runTraceFix", { timeout: 180_000 }, () => {
  it("bisects to the commit that introduced the bug and derives the per-line ranges", async () => {
    const input = scenario("main");
    const trace = await runTraceFix(input);

    expect(trace).toMatchObject({
      pr: 35,
      good: "v1.0.0",
      bad: repo.commits[34],
      skips: 0,
      origin: { sha: repo.commits[BUG_COMMIT], pr: 17, title: "perf: faster parse", introducedIn: "v1.1.0" },
      ranges: [{ line: "1.x", introduced: "v1.1.0", fixed: "unreleased", confirmed: true }],
      bisectLogPath: bisectLogPath(input.stateRoot, 35),
    });
    expect(trace.reason).toBeUndefined();
    expect(trace.probes).toBeGreaterThan(0);
    expect(trace.probes).toBeLessThanOrEqual(6);

    // The saved log names the origin itself, whatever git version wrote the rest of it.
    const savedLog = await readFile(trace.bisectLogPath, "utf8");
    expect(savedLog.trimEnd().split("\n").at(-1)).toBe(originLine(repo.commits[BUG_COMMIT] ?? ""));
    expect(savedLog.split("\n").filter((line) => line.startsWith("git bisect ")).length).toBeGreaterThan(trace.probes);
    expect(await probeNumbers("main")).toEqual(Array.from({ length: trace.probes }, (_, i) => i + 1));
    expect((await events("main")).filter((line) => line.event === "step.done").map((line) => line.step)).toEqual(["bounds", "bisect", "attribute", "ranges"]);
    await expect(stat(join(sourceClonePath(input.stateRoot), ".git", "BISECT_LOG"))).rejects.toThrow();

    const checkpoint = await loadTraceCheckpoint(input.stateRoot, 35);
    expect(checkpoint).toMatchObject({ done: true, lastDoneStep: "ranges", originSha: repo.commits[BUG_COMMIT] });

    // A finished trace is answered from its checkpoint: nothing runs again.
    expect(await runTraceFix({ ...input, runner: forbidden })).toEqual(trace);
  });

  it("resumes a killed bisect from its log and never repeats a probe", async () => {
    const name = "crash";
    const input = scenario(name);
    const probeLog = join(root, name, "probes.log");
    const child = await spawnUntil(
      "trace-crash-child.ts",
      [repo.dir, input.stateRoot, join(root, name, "runs"), probeLog, input.fix.mergeSha],
      "PROBE3",
    );
    await killHard(child);
    // Bounds: the parent of the fix and five tags; then three bisect probes.
    expect(await lines(probeLog)).toHaveLength(6 + 3);
    expect((await loadTraceCheckpoint(input.stateRoot, 35))?.lastDoneStep).toBe("bounds");

    process.env[PROBE_LOG_ENV] = probeLog;
    let trace;
    try {
      trace = await runTraceFix(input);
    } finally {
      Reflect.deleteProperty(process.env, PROBE_LOG_ENV);
    }

    expect(trace.origin).toMatchObject({ sha: repo.commits[BUG_COMMIT], introducedIn: "v1.1.0" });
    const probed = await lines(probeLog);
    expect(new Set(probed).size).toBe(probed.length);
    expect(probed).toHaveLength(6 + trace.probes + 1); // + the 1.x confirmation probe
    expect(await probeNumbers(name)).toEqual(Array.from({ length: trace.probes }, (_, i) => i + 1));
  });

  it("pauses after a probe batch or a stop request and goes on from the bisect log on the next call", async () => {
    const name = "batch";
    const input = scenario(name);
    expect(await runTraceFix({ ...input, probeBatch: 1 })).toMatchObject({ paused: true, probes: 1 });
    expect(await loadTraceCheckpoint(input.stateRoot, 35)).toMatchObject({ done: false, lastDoneStep: "bounds" });
    expect(await runTraceFix({ ...input, shouldStop: () => true })).toMatchObject({ paused: true, probes: 1 });

    const trace = await runTraceFix(input);
    expect(trace.paused).toBeUndefined();
    expect(trace.origin).toMatchObject({ sha: repo.commits[BUG_COMMIT], introducedIn: "v1.1.0" });
    expect(await probeNumbers(name)).toEqual(Array.from({ length: trace.probes }, (_, i) => i + 1));
  });

  it("gives up with TEST_NOT_RED_AT_PARENT when the test already passes before the merge", async () => {
    const trace = await runTraceFix(scenario("not-red", { fix: traceFix(repo, 36) }));
    expect(trace).toMatchObject({ origin: "unknown", reason: "TEST_NOT_RED_AT_PARENT", probes: 0, ranges: [] });
    const checkpoint = await loadTraceCheckpoint(join(root, "not-red", "state"), 35);
    expect(checkpoint).toMatchObject({ done: true, lastDoneStep: "bounds" });
  });

  it("gives up with NO_GOOD_TAG when every tag tried is red", async () => {
    const trace = await runTraceFix(scenario("no-good", { config: traceConfig({ maxTags: 2 }) }));
    expect(trace).toMatchObject({ origin: "unknown", reason: "NO_GOOD_TAG" });
    expect(trace.good).toBeUndefined();
  });

  it("gives up with MAX_PROBES when the probe budget runs out", async () => {
    const trace = await runTraceFix(scenario("max-probes", { config: traceConfig({ maxProbes: 2 }) }));
    expect(trace).toMatchObject({ origin: "unknown", reason: "MAX_PROBES", probes: 2, good: "v1.0.0" });
    expect(await probeNumbers("max-probes")).toEqual([1, 2]);
  });

  it("gives up with TOO_MANY_SKIPS across commits where the test cannot import", async () => {
    const trace = await runTraceFix(scenario("skips", {}, skipRepo));
    expect(trace).toMatchObject({ origin: "unknown", reason: "TOO_MANY_SKIPS", good: "v1.0.0", bad: skipRepo.commits[34] });
    expect(trace.skips).toBeGreaterThanOrEqual(4);
    expect(trace.probes).toBeLessThan(14);
  });
});

describe("loadTraceCheckpoint", () => {
  it("returns undefined without a checkpoint and rejects a corrupt one", async () => {
    const stateRoot = join(root, "corrupt", "state");
    expect(await loadTraceCheckpoint(stateRoot, 9)).toBeUndefined();

    const path = traceCheckpointPath(stateRoot, 9);
    await runTraceFix(scenario("corrupt", { fix: { ...traceFix(repo, 36), pr: 9 } }));
    await writeFile(path, "{ torn");
    await expect(loadTraceCheckpoint(stateRoot, 9)).rejects.toThrow(TraceCheckpointError);
    await writeFile(path, JSON.stringify({ pr: 8, trace: {} }));
    await expect(loadTraceCheckpoint(stateRoot, 9)).rejects.toThrow(/not the trace of PR #9/);
  }, 60_000);
});
