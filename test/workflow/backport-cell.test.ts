import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SubagentSupervisor } from "@future-agi/omega-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runShellCommand, type CommandRunner } from "../../src/crew/surveyor.js";
import { createWrightSupervisor } from "../../src/crew/wright.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { parseJsonLines } from "../../src/durability/fsutil.js";
import { Journal } from "../../src/durability/journal.js";
import { RunLog } from "../../src/durability/runlog.js";
import { cherryPickInProgress } from "../../src/adapters/git.js";
import type { Cell, NightLogLine } from "../../src/types.js";
import {
  BACKPORT_CELL_STEPS,
  defineBackportCellWorkflow,
  isTerminal,
  resumeStep,
  runBackportCell,
  type BackportCellDeps,
} from "../../src/workflow/backport-cell.js";
import { NIGHT, cellInput, createCellRepo, queuedCell, resolvingTirion, runsRoot, scriptedSonar, semanticClassifier, type CellRepo } from "../fixtures/cell-repo.js";
import { FileGitHub, fakeOmega, omegaCalls } from "../fixtures/fake-github.js";
import { TEST_OMEGA_STORE_KEY, writeAdmission } from "../fixtures/wright-repo.js";
import { killHard, makeTempDir, removeTempDir, spawnUntil } from "../helpers/child.js";
import { git } from "../helpers/git-repo.js";

let root: string;
let fx: CellRepo;
const savedStoreKey = process.env.OMEGA_STORE_KEY;

beforeAll(async () => {
  process.env.OMEGA_STORE_KEY ??= TEST_OMEGA_STORE_KEY;
  root = await makeTempDir("backport-cell");
  fx = await createCellRepo(root);
  await mkdir(fx.stateRoot, { recursive: true });
  await writeAdmission(fx.stateRoot);
}, 60_000);

afterAll(async () => {
  if (savedStoreKey === undefined) delete process.env.OMEGA_STORE_KEY;
  else process.env.OMEGA_STORE_KEY = savedStoreKey;
  await removeTempDir(root);
}, 60_000);

/** One per test: Omega allows a single active supervisor per supervisorId in a process. */
let supervisor: SubagentSupervisor | undefined;

afterEach(() => {
  supervisor?.dispose();
  supervisor = undefined;
});

const github = () => new FileGitHub(fx.root);
const omegaLog = (cell: Cell) => join(fx.root, `omega-${cell.id}.jsonl`);
const checkpoints = () => new CheckpointStore(fx.stateRoot);
const runLog = () => new RunLog(runsRoot(fx), { night: NIGHT });

function counting(): { runner: CommandRunner; commands: string[] } {
  const commands: string[] = [];
  return {
    commands,
    runner: (command, options) => {
      commands.push(command);
      return runShellCommand(command, options);
    },
  };
}

function deps(cell: Cell, extra: Partial<BackportCellDeps> = {}): BackportCellDeps {
  supervisor ??= createWrightSupervisor(fx.stateRoot);
  return {
    checkpoints: checkpoints(),
    journal: new Journal(fx.stateRoot),
    runLog: runLog(),
    github: github().adapter(fx.stateRoot),
    sonar: scriptedSonar(["OK"]),
    supervisor,
    tirion: resolvingTirion(fx),
    omega: fakeOmega(omegaLog(cell)),
    classifier: semanticClassifier,
    ...extra,
  };
}

async function events(cell: Cell): Promise<NightLogLine[]> {
  const all = parseJsonLines(await readFile(runLog().jsonlPath, "utf8")) as NightLogLine[];
  return all.filter((line) => line.cell === cell.id);
}

async function workflowEvents(cell: Cell, event: string): Promise<string[]> {
  return (await events(cell)).filter((line) => line.event === event && line.data?.workflow === "backport-cell").map((line) => line.step ?? "");
}

function createsFor(cell: Cell): Record<string, unknown>[] {
  return github()
    .createCalls()
    .filter((call) => call.head === `sternway/${cell.id}`);
}

async function fakeTirionCalls(cell: Cell): Promise<{ mode: string; resume: string | null }[]> {
  try {
    const text = await readFile(join(fx.stateRoot, "worktrees", cell.id, ".sternway", "fake-calls.jsonl"), "utf8");
    return parseJsonLines(text) as { mode: string; resume: string | null }[];
  } catch {
    return [];
  }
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

// The plug test's deadlines. Under heavy load the crash child needs a long time to reach resolve (a git worktree,
// the expose run and the pick come first), so its wait is generous; the test's own timeout stays above the sum of
// all three waits plus the resumed run, so a real hang still fails with "timed out waiting", not a vitest timeout.
const PLUG_REACH_RESOLVE_MS = 180_000;
const PLUG_PID_FILE_MS = 60_000;
const PLUG_PROCESS_GONE_MS = 30_000;
const PLUG_TEST_TIMEOUT_MS = PLUG_REACH_RESOLVE_MS + PLUG_PID_FILE_MS + PLUG_PROCESS_GONE_MS + 180_000;

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

describe("runBackportCell", { timeout: 120_000 }, () => {
  it("runs a clean pick through every step to one draft PR, without Tirion", async () => {
    const cell = queuedCell(fx, 31, "2.x");
    const out = await runBackportCell(cellInput(fx, cell), deps(cell));

    expect(out).toMatchObject({ outcome: "registered", step: "register", cell: { status: "backported", pr: { draft: true } } });
    expect(out.resumedFrom).toBeUndefined();
    expect(await workflowEvents(cell, "step.start")).toEqual([...BACKPORT_CELL_STEPS]);
    expect(await workflowEvents(cell, "step.done")).toEqual([...BACKPORT_CELL_STEPS]);
    const resolve = (await events(cell)).find((line) => line.event === "step.done" && line.step === "resolve");
    expect(resolve?.data).toMatchObject({ resolve: "skipped", reason: "clean pick" });
    expect(await fakeTirionCalls(cell)).toEqual([]);
    expect(createsFor(cell)).toEqual([expect.objectContaining({ draft: true, base: "2.x" })]);
    expect(omegaCalls(omegaLog(cell)).map((call) => call.subcommand)).toEqual(["patch-capture", "run", "review", "merge", "rest", "patch-release-gate"]);

    const saved = await checkpoints().load(cell.id);
    expect(saved?.lastDoneStep).toBe("register");
    expect(saved?.workflow?.omega?.phase).toBe("finished");
    expect(saved?.cell.omega?.gate?.status).toBe("passed");
    expect(await git(fx.dir, "--git-dir", fx.origin, "rev-parse", `sternway/${cell.id}`)).toBe(saved?.cell.verify?.headSha);

    // A finished cell is not run again.
    expect(await runBackportCell(cellInput(fx, cell), deps(cell))).toMatchObject({ outcome: "terminal" });
    expect(createsFor(cell)).toHaveLength(1);
  });

  it("sends a conflict through the Wright before verify and register", async () => {
    const cell = queuedCell(fx, 32, "3.x");
    const out = await runBackportCell(cellInput(fx, cell), deps(cell));

    expect(out).toMatchObject({ outcome: "registered", cell: { status: "backported", pick: { result: "conflict", conflictClass: "semantic" } } });
    expect((await fakeTirionCalls(cell)).map((call) => call.mode)).toEqual(["ok"]);
    expect(out.cell.wright).toMatchObject({ attempts: 1, commitSha: out.cell.verify?.headSha });
    expect(out.cell.verify).toMatchObject({ redBefore: true, greenAfter: true, suitePassed: true, tests: "red_to_green" });
    expect(omegaCalls(omegaLog(cell)).map((call) => call.subcommand)).toContain("from-subagent");
    expect(createsFor(cell)).toHaveLength(1);
  });

  it("ends a not_affected cell after expose", async () => {
    const cell = queuedCell(fx, 33, "1.x");
    const out = await runBackportCell(cellInput(fx, cell), deps(cell));
    expect(out).toMatchObject({ outcome: "ended", step: "expose", cell: { status: "not_affected", exposure: "not_affected", refusal: { code: "NOT_AFFECTED" } } });
    expect(out.reason).toContain("exit_zero");
    expect(await workflowEvents(cell, "step.start")).toEqual(["prepare", "expose"]);
    expect(createsFor(cell)).toEqual([]);
    expect((await checkpoints().load(cell.id))?.cell.status).toBe("not_affected");
  });

  it("ends refused cells early: unknown exposure, a Pilot refusal, a fix without a test", async () => {
    const unknown = queuedCell(fx, 34, "0.x");
    expect(await runBackportCell(cellInput(fx, unknown), deps(unknown))).toMatchObject({ outcome: "ended", step: "expose", cell: { status: "refused", refusal: { code: "EXPOSURE_UNKNOWN" } } });

    const sensitive = queuedCell(fx, 35, "3.x", ["security"]);
    const refused = await runBackportCell(cellInput(fx, sensitive), deps(sensitive));
    expect(refused).toMatchObject({ outcome: "ended", step: "pick", cell: { status: "refused", refusal: { code: "SECURITY_SENSITIVE" } } });
    expect(await fakeTirionCalls(sensitive)).toEqual([]);
    expect(await workflowEvents(sensitive, "step.start")).toEqual(["prepare", "expose", "pick"]);

    const untested = { ...queuedCell(fx, 36, "2.x"), fix: { ...queuedCell(fx, 36, "2.x").fix, testFiles: [] } };
    expect(await runBackportCell(cellInput(fx, untested), deps(untested))).toMatchObject({ outcome: "ended", step: "prepare", cell: { status: "needs_human", refusal: { code: "NO_TEST_IN_FIX" } } });
    expect([unknown, sensitive, untested].flatMap(createsFor)).toEqual([]);
  });

  it("ends a cell whose pick is empty as needs_human, and does not try it again on the next pass", async () => {
    // The line already has the fix's change: its base is the fix itself. Expose was done, as on the real night.
    const cell: Cell = { ...queuedCell(fx, 41, "2.x"), baseSha: fx.fixSha, status: "running", exposure: "affected" };
    await checkpoints().save({ cell, lastDoneStep: "expose", savedAt: "2026-12-22T00:00:00.000Z" });

    const first = await runBackportCell(cellInput(fx, cell), deps(cell));
    expect(first).toMatchObject({ outcome: "ended", step: "pick", cell: { status: "needs_human", refusal: { code: "PICK_EMPTY" } } });
    expect(first.reason).toContain("the fix's change is already on 2.x, but its test fails there; needs a person");
    expect(await cherryPickInProgress(join(fx.stateRoot, "worktrees", cell.id))).toBe(false);
    expect((await checkpoints().load(cell.id))?.cell.status).toBe("needs_human");

    expect(await runBackportCell(cellInput(fx, cell), deps(cell))).toMatchObject({ outcome: "terminal", cell: { status: "needs_human" } });
    expect(await workflowEvents(cell, "step.start")).toEqual(["pick"]);
    expect((await events(cell)).filter((line) => line.event === "cell.error")).toEqual([]);
    expect(createsFor(cell)).toEqual([]);
  });

  it("starts no step once the process is stopping, and ends the run as waiting", async () => {
    const cell = queuedCell(fx, 36, "1.x");
    const out = await runBackportCell(cellInput(fx, cell), deps(cell, { shouldStop: () => true }));
    expect(out).toMatchObject({ outcome: "waiting", step: "prepare", reason: "stopping before this step" });
    expect(await workflowEvents(cell, "step.start")).toEqual([]);
    expect((await checkpoints().load(cell.id))?.lastDoneStep).toBeUndefined();
  });

  it("loops a gate ERROR back to resolve once, with the Sonar failures, then registers the OK head", async () => {
    const cell = queuedCell(fx, 37, "3.x");
    const sonar = scriptedSonar(["ERROR", "OK"]);
    const out = await runBackportCell(cellInput(fx, cell), deps(cell, { sonar }));

    expect(out).toMatchObject({ outcome: "registered", cell: { status: "backported", wright: { attempts: 2 } } });
    const calls = await fakeTirionCalls(cell);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.resume).toBe(out.cell.wright?.sessionId);
    expect(sonar.reads).toHaveLength(2);
    expect(sonar.reads[1]).toBe(out.cell.verify?.headSha);
    expect(sonar.reads[0]).not.toBe(sonar.reads[1]);
    expect(await workflowEvents(cell, "step.start")).toEqual(["prepare", "expose", "pick", "resolve", "verify", "resolve", "verify", "register"]);
    const task = await readFile(join(fx.stateRoot, "worktrees", cell.id, ".sternway", "task.md"), "utf8");
    expect(task).toContain("quality gate failed");
    expect((await checkpoints().load(cell.id))?.workflow?.retry).toBeUndefined();
    expect(createsFor(cell)).toHaveLength(1);
  });

  it("leaves a cell queued while SonarQube has no result, and finishes it on a later pass", async () => {
    const cell = queuedCell(fx, 38, "2.x");
    const { runner, commands } = counting();
    const waiting = await runBackportCell(cellInput(fx, cell), deps(cell, { sonar: scriptedSonar(["WAIT"]), runner }));
    expect(waiting).toMatchObject({ outcome: "waiting", step: "verify", cell: { status: "queued" } });
    expect(waiting.reason).toContain("no analysis");
    expect((await checkpoints().load(cell.id))?.cell.status).toBe("queued");
    // gateOn pull_request: the draft PR is open before the gate is read, and the wait leaves it in place.
    expect(createsFor(cell)).toHaveLength(1);
    expect((await checkpoints().load(cell.id))?.cell.pr).toMatchObject({ draft: true, early: true });

    const done = await runBackportCell(cellInput(fx, cell), deps(cell, { runner }));
    expect(done).toMatchObject({ outcome: "registered", cell: { status: "backported" } });
    expect(done.resumedFrom).toBeUndefined();
    expect(await workflowEvents(cell, "step.skip")).toEqual(["prepare", "expose", "pick", "resolve"]);
    expect(commands).toHaveLength(3); // expose, green and suite once each; the second pass only read the gate
    expect(createsFor(cell)).toHaveLength(1); // the Registrar updated the early PR instead of opening another
    expect(done.cell.pr).toMatchObject({ draft: true });
    expect(done.cell.pr?.early).toBeUndefined();
  });

  it("opens no PR in a dry run", async () => {
    const cell = queuedCell(fx, 39, "2.x");
    const out = await runBackportCell({ ...cellInput(fx, cell), dryRun: true }, deps(cell));
    expect(out).toMatchObject({ outcome: "dry_run", step: "verify" });
    expect(createsFor(cell)).toEqual([]);
  });

  it("THE PLUG TEST: a SIGKILL during resolve resumes there, with Tirion's session, and opens one PR", { timeout: PLUG_TEST_TIMEOUT_MS }, async () => {
    const cell = queuedCell(fx, 39, "3.x");
    const argsPath = join(fx.root, "plug-args.json");
    await writeFile(argsPath, JSON.stringify({ input: cellInput(fx, cell), runsRoot: runsRoot(fx), night: NIGHT, tirion: resolvingTirion(fx, "hang"), omegaLog: omegaLog(cell) }));
    const child = await spawnUntil("backport-cell-crash-child.ts", [argsPath], "STARTED");
    const pidFile = join(fx.stateRoot, "worktrees", cell.id, ".sternway", "fake.pid");
    let fakePid: number | undefined;
    try {
      const sessionId = await waitFor(async () => (await checkpoints().load(cell.id))?.cell.wright?.sessionId, PLUG_REACH_RESOLVE_MS);
      fakePid = await waitFor(async () => {
        try {
          return Number(await readFile(pidFile, "utf8"));
        } catch {
          return undefined;
        }
      }, PLUG_PID_FILE_MS);
      expect((await checkpoints().load(cell.id))?.workflow?.omega?.nextNodeIds).toEqual(["resolve"]);
      await killHard(child);
      if (!processGone(fakePid)) process.kill(fakePid);
      await waitFor(async () => (processGone(fakePid ?? 0) ? true : undefined), PLUG_PROCESS_GONE_MS);

      const { runner, commands } = counting();
      const out = await runBackportCell(cellInput(fx, cell), deps(cell, { runner }));

      expect(out).toMatchObject({ outcome: "registered", resumedFrom: "resolve", cell: { status: "backported" } });
      const calls = await fakeTirionCalls(cell);
      expect(calls.map((call) => call.mode)).toEqual(["hang", "ok"]);
      expect(calls[1]?.resume).toBe(sessionId);
      expect(out.cell.wright?.sessionId).toBe(sessionId);

      const log = await events(cell);
      const resumed = log.filter((line) => line.event === "process.resumed");
      expect(resumed).toHaveLength(1);
      expect(resumed[0]?.data).toEqual({ cell: cell.id, fromStep: "resolve" });
      expect(await workflowEvents(cell, "step.start")).toEqual(["prepare", "expose", "pick", "resolve", "resolve", "verify", "register"]);
      expect(log.filter((line) => line.event === "pilot.pick")).toHaveLength(1);
      expect(commands).toHaveLength(2); // green and suite: expose was not run again
      expect(createsFor(cell)).toHaveLength(1);
    } finally {
      await killHard(child);
      if (fakePid !== undefined && !processGone(fakePid)) process.kill(fakePid);
    }
  });
});

describe("backport-cell helpers", () => {
  it("declares the six steps with the verify -> resolve loop", () => {
    const { workflow } = defineBackportCellWorkflow(async () => ({ next: "continue" }));
    expect(workflow.nodes.map((node) => node.id)).toEqual([...BACKPORT_CELL_STEPS]);
    expect(workflow.edges.find((edge) => edge.id === "verify-resolve")?.loop).toMatchObject({ maxPasses: 2 });
  });

  it("knows terminal statuses and where a stored checkpoint resumes", () => {
    expect(isTerminal({ status: "queued" })).toBe(false);
    expect(isTerminal({ status: "backported" })).toBe(true);
    const base = { id: "c", superstep: 2, createdAt: "", completedNodeIds: [], scheduledNodeIds: [], matchedEdgeIds: [], state: {} };
    expect(resumeStep({ ...base, phase: "after_superstep", nextNodeIds: ["resolve"] })).toBe("resolve");
    expect(resumeStep({ ...base, phase: "finished", nextNodeIds: [] })).toBeUndefined();
    expect(resumeStep(undefined)).toBeUndefined();
  });
});
