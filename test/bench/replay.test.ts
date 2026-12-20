import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SubagentSupervisor } from "@future-agi/omega-core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureWorktree, push, pushForBenchSonar } from "../../src/adapters/git.js";
import { createBenchHandler } from "../../src/bench/command.js";
import { writeCases } from "../../src/bench/cases.js";
import { caseResultPath, runBench, selectCases, type BenchRunDeps } from "../../src/bench/replay.js";
import type { CaseResult } from "../../src/bench/score.js";
import type { SternwayConfig } from "../../src/config.js";
import type { SonarReader } from "../../src/crew/assayer.js";
import { createWrightSupervisor } from "../../src/crew/wright.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { parseJsonLines } from "../../src/durability/fsutil.js";
import { Journal } from "../../src/durability/journal.js";
import { RunLog } from "../../src/durability/runlog.js";
import { BranchGuardError } from "../../src/policy/branch-guard.js";
import type { NightLogLine } from "../../src/types.js";
import { runBackportCell } from "../../src/workflow/backport-cell.js";
import type { CrewSetup } from "../../src/workflow/night-crew.js";
import { benchConfig, benchInput, benchTirion, createBenchRepo, gitAt, type BenchRepo } from "../fixtures/bench-repo.js";
import { scriptedSonar, semanticClassifier } from "../fixtures/cell-repo.js";
import { fakeOmega } from "../fixtures/fake-github.js";
import { TEST_OMEGA_STORE_KEY, writeAdmission } from "../fixtures/wright-repo.js";
import { killHard, makeTempDir, removeTempDir, spawnUntil } from "../helpers/child.js";

const NIGHT = "bench-2026-12-20";
const savedStoreKey = process.env.OMEGA_STORE_KEY;
let supervisor: SubagentSupervisor | undefined;

afterEach(() => {
  supervisor?.dispose();
  supervisor = undefined;
});

afterAll(() => {
  if (savedStoreKey === undefined) delete process.env.OMEGA_STORE_KEY;
  else process.env.OMEGA_STORE_KEY = savedStoreKey;
});

async function setUp(prefix: string): Promise<BenchRepo> {
  process.env.OMEGA_STORE_KEY ??= TEST_OMEGA_STORE_KEY;
  const fx = await createBenchRepo(await makeTempDir(prefix));
  await mkdir(fx.stateRoot, { recursive: true });
  await writeAdmission(fx.stateRoot);
  return fx;
}

function deps(fx: BenchRepo, extra: { sonar?: SonarReader; tirion?: string; backportCell?: BenchRunDeps["backportCell"] } = {}): BenchRunDeps {
  supervisor ??= createWrightSupervisor(fx.stateRoot);
  return {
    cellDeps: {
      checkpoints: new CheckpointStore(fx.stateRoot),
      journal: new Journal(fx.stateRoot),
      sonar: extra.sonar ?? scriptedSonar(["OK"]),
      supervisor,
      tirion: benchTirion(fx, extra.tirion ?? "ok"),
      omega: fakeOmega(join(fx.root, "omega.jsonl")),
      classifier: semanticClassifier,
    },
    runLog: new RunLog(fx.runsRoot, { night: NIGHT }),
    now: () => new Date("2026-12-20T12:00:00Z"),
    ...(extra.backportCell === undefined ? {} : { backportCell: extra.backportCell }),
  };
}

function byId(results: readonly CaseResult[]): Record<string, CaseResult> {
  return Object.fromEntries(results.map((result) => [result.id, result]));
}

async function branches(dir: string, pattern: string): Promise<string[]> {
  const out = await gitAt(dir, ["branch", "--list", "--format=%(refname:short)", pattern]);
  return out.split("\n").filter((line) => line !== "");
}

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe("BackportBench replay", { timeout: 300_000 }, () => {
  let fx: BenchRepo;

  beforeAll(async () => {
    fx = await setUp("bench");
  }, 120_000);

  afterAll(async () => {
    if (fx !== undefined) await removeTempDir(fx.root);
  }, 60_000);

  it("replays every case end to end and scores it against the human backport", async () => {
    const out = await runBench(benchInput(fx), deps(fx));
    expect(out.ran).toEqual(["b-11", "b-12", "n-13", "b-14"]);
    const results = byId(out.summary.cases);

    expect(results["b-11"]).toMatchObject({ status: "ran", sternway: { result: "backported", exposure: "affected", testsGreen: true } });
    expect(results["b-11"]?.score).toEqual({ exposure_agrees: true, tests_green: true, behaviour_match: true, gate_ok: "not_checked", size_ratio: 1, files_jaccard: 1, cost_usd: 0, minutes: 0 });

    expect(results["b-12"]).toMatchObject({ status: "ran", sternway: { result: "backported", exposure: "affected" }, behaviour: { files: ["test/b-extra.test.mjs", "test/b.test.mjs"], passed: true } });
    expect(results["b-12"]?.score).toMatchObject({ exposure_agrees: true, tests_green: true, behaviour_match: true, gate_ok: "not_checked", cost_usd: 0.25 });
    expect(results["b-12"]?.score.files_jaccard).toBeCloseTo(2 / 3);
    expect(results["b-12"]?.score.size_ratio).toBeGreaterThan(0);

    expect(results["n-13"]).toMatchObject({ status: "ran", sternway: { result: "not_affected", exposure: "not_affected" } });
    expect(results["n-13"]?.score).toMatchObject({ exposure_agrees: true, tests_green: null, behaviour_match: null, size_ratio: null });

    expect(results["b-14"]).toMatchObject({ status: "not_run", score: { exposure_agrees: false } });
    expect(results["b-14"]?.reason).toContain("missing SHA");

    expect(out.summary.headline).toMatchObject({ cases: 3, exposureAgreed: 2, handMade: 2, behaviourMatched: 1 });
    for (const id of ["b-11", "b-12", "n-13", "b-14"]) expect(existsSync(caseResultPath(fx.benchDir, "2026-12-20", id))).toBe(true);
    const md = await readFile(out.resultsMdPath, "utf8");
    expect(md).toContain("exposure agreement **2/3**");
    expect(md).toContain("_dev set, used for tuning, not in the headline_");
    expect(JSON.parse(await readFile(out.summaryPath, "utf8"))).toMatchObject({ date: "2026-12-20", headline: { cases: 3 } });
    expect(out.purserPath).toBeUndefined();

    // replay/* and sternway/bench-* stay local; the Registrar never ran (no Omega receipts, no PR).
    expect(await branches(fx.clone, "replay/*")).toEqual(["replay/1.x-b-11", "replay/1.x-b-12", "replay/1.x-n-13"]);
    expect(await gitAt(fx.clone, ["rev-parse", "replay/1.x-b-11"])).toBe(fx.sha.line1);
    expect(await branches(fx.clone, "sternway/*")).toEqual(["sternway/bench-b-11", "sternway/bench-b-12", "sternway/bench-n-13"]);
    expect(await branches(fx.source, "replay/*")).toEqual([]);
    expect(await branches(fx.source, "sternway/*")).toEqual([]);
    expect(existsSync(join(fx.root, "omega.jsonl"))).toBe(false);
    const events = parseJsonLines(await readFile(new RunLog(fx.runsRoot, { night: NIGHT }).jsonlPath, "utf8")) as NightLogLine[];
    expect(events.filter((line) => line.event === "bench.case" && line.data?.phase === "done")).toHaveLength(4);
  });

  it("skips every case that already has a result on a second run", async () => {
    const backportCell = vi.fn(runBackportCell);
    const out = await runBench(benchInput(fx), deps(fx, { backportCell }));
    expect(out.ran).toEqual([]);
    expect(out.skipped).toEqual(["b-11", "b-12", "n-13", "b-14"]);
    expect(backportCell).not.toHaveBeenCalled();
    expect(out.summary.headline).toMatchObject({ cases: 3, exposureAgreed: 2 });
  });

  it("pushes for the Sonar check and reads the branch gate only when bench.sonar is on", async () => {
    const sonar = scriptedSonar(["OK"]);
    const runsRoot = fx.runsRoot;
    const out = await runBench(
      benchInput(fx, { benchDir: join(fx.root, "bench-sonar"), only: "b-11", config: benchConfig(true), night: { runsRoot, night: "2026-12-20" } }),
      deps(fx, { sonar }),
    );
    expect(byId(out.summary.cases)["b-11"]?.score.gate_ok).toBe(true);
    expect(sonar.reads).toHaveLength(1);
    expect(await branches(fx.source, "*")).toEqual(expect.arrayContaining(["replay/1.x-b-11", "sternway/bench-b-11"]));
    expect(await branches(fx.source, "sternway/sw-*")).toEqual([]);
    expect(out.purserPath).toBe(join(runsRoot, "2026-12-20", "bench.json"));
    expect(JSON.parse(await readFile(out.purserPath ?? "", "utf8"))).toMatchObject({ cases: 3, exposureCorrect: 0, backportsAccepted: 0, handMade: 2 });

    const waiting = await runBench(benchInput(fx, { benchDir: join(fx.root, "bench-wait"), only: "b-11", config: benchConfig(true) }), deps(fx, { sonar: scriptedSonar(["WAIT"]) }));
    const result = byId(waiting.summary.cases)["b-11"];
    expect(result?.score.gate_ok).toBe("not_checked");
    expect(result?.gate).toMatchObject({ status: "not_checked", reason: expect.stringContaining("no result") });
  });

  it("never pushes replay/* or sternway/bench-* outside the Sonar step, nor cell branches through it", async () => {
    const wt = (await ensureWorktree(fx.clone, "sw-11-bench_b_11", "1.x", fx.sha.line1, fx.stateRoot, "sternway/bench-b-11")).path;
    await expect(push(wt, "replay/1.x-b-11")).rejects.toThrow(BranchGuardError);
    await expect(push(wt, "sternway/bench-b-11")).rejects.toThrow(BranchGuardError);
    await expect(pushForBenchSonar(fx.clone, "HEAD", "sternway/sw-11-1.x")).rejects.toThrow(BranchGuardError);
    await expect(pushForBenchSonar(fx.clone, "HEAD", "main")).rejects.toThrow(BranchGuardError);
    await expect(ensureWorktree(fx.clone, "sw-11-x", "1.x", fx.sha.line1, fx.stateRoot, "feature/evil")).rejects.toThrow(BranchGuardError);
  });

  it("records a case whose run throws as an error, counted in N", async () => {
    const backportCell = vi.fn(async () => Promise.reject(new Error("tirion exploded")));
    const out = await runBench(benchInput(fx, { benchDir: join(fx.root, "bench-error"), only: "n-13" }), deps(fx, { backportCell }));
    const result = byId(out.summary.cases)["n-13"];
    expect(result).toMatchObject({ status: "error", reason: "tirion exploded", score: { exposure_agrees: false } });
    expect(out.summary.headline.cases).toBe(3);
  });

  it("runs through the CLI handler, which skips finished cases", async () => {
    await writeCases(join(fx.benchDir, "cases.json"), fx.cases, true);
    const crew = deps(fx);
    const setup = async (): Promise<CrewSetup> =>
      ({ config: benchConfig() as unknown as SternwayConfig, cellRepo: fx.clone, sourceRepo: fx.source, repoRef: { owner: "acme", repo: "patient" }, cellDeps: crew.cellDeps }) as unknown as CrewSetup;
    const io = { out: vi.fn<(text: string) => void>(), err: vi.fn<(text: string) => void>() };
    const handler = createBenchHandler({ stateRoot: fx.stateRoot, runsRoot: fx.runsRoot, benchDir: fx.benchDir, traceDir: fx.traceDir, setup, now: () => new Date("2026-12-20T12:00:00Z"), io });
    await expect(handler({ kind: "bench", action: "run", split: "all" })).resolves.toBe(0);
    expect(io.out).toHaveBeenCalledWith(expect.stringContaining("exposure agreement 2/3, behavioural match on hand-made 1/2"));
    expect(io.err).not.toHaveBeenCalled();
  });

  it("selects cases by split or id", () => {
    expect(selectCases(fx.cases, "dev").map((item) => item.id)).toEqual(["b-11"]);
    expect(selectCases(fx.cases, "report").map((item) => item.id)).toEqual(["b-12", "n-13", "b-14"]);
    expect(selectCases(fx.cases, "report", "b-11").map((item) => item.id)).toEqual(["b-11"]);
  });
});

describe("BackportBench resume after SIGKILL", { timeout: 420_000 }, () => {
  let fx: BenchRepo;

  beforeAll(async () => {
    fx = await setUp("bench-crash");
  }, 120_000);

  afterAll(async () => {
    if (fx !== undefined) await removeTempDir(fx.root);
  }, 60_000);

  it("resumes a case cut off mid-run through the workflow's own checkpoint", async () => {
    const input = benchInput(fx, { only: "b-12" });
    const argsPath = join(fx.root, "crash-args.json");
    await writeFile(argsPath, JSON.stringify({ input, runsRoot: fx.runsRoot, night: NIGHT, tirion: benchTirion(fx, "hang"), omegaLog: join(fx.root, "omega.jsonl") }));
    const pidFile = join(fx.stateRoot, "worktrees", "sw-12-bench_b_12", ".sternway", "fake.pid");
    const child = await spawnUntil("bench-crash-child.ts", [argsPath], "STARTED");
    let fakePid: number | undefined;
    try {
      fakePid = await waitFor(async () => (existsSync(pidFile) ? Number(await readFile(pidFile, "utf8")) : undefined), 240_000);
    } finally {
      await killHard(child);
      if (fakePid !== undefined) {
        try {
          process.kill(fakePid);
        } catch {
          // already gone
        }
      }
    }
    expect(existsSync(caseResultPath(fx.benchDir, "2026-12-20", "b-12"))).toBe(false);

    const out = await runBench(input, deps(fx));
    expect(out.ran).toEqual(["b-12"]);
    expect(byId(out.summary.cases)["b-12"]).toMatchObject({ status: "ran", sternway: { result: "backported" }, score: { tests_green: true, behaviour_match: true } });
    const events = parseJsonLines(await readFile(new RunLog(fx.runsRoot, { night: NIGHT }).jsonlPath, "utf8")) as NightLogLine[];
    expect(events.some((line) => line.event === "process.resumed" && line.cell === "sw-12-bench_b_12")).toBe(true);
  });
});
