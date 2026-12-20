import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SubagentSupervisor } from "@future-agi/omega-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { TirionCommand } from "../../src/adapters/tirion.js";
import { buildTaskFile, createWrightSupervisor, nextAfterExit, runWright, TASK_FILE, type WrightDeps } from "../../src/crew/wright.js";
import { killHard, makeTempDir, removeTempDir, spawnUntil } from "../helpers/child.js";
import { git } from "../helpers/git-repo.js";
import { createWrightFixture, fakeTirion, TEST_OMEGA_STORE_KEY, writeAdmission, type WrightFixture } from "../fixtures/wright-repo.js";

interface FakeCall {
  mode: string;
  argv: string[];
  resume: string | null;
  env: string[];
}

const TRAILER = "Sternway-Cell: sw-7343-5.x";
const savedStoreKey = process.env.OMEGA_STORE_KEY;

beforeAll(() => {
  process.env.OMEGA_STORE_KEY ??= TEST_OMEGA_STORE_KEY;
});

afterAll(() => {
  if (savedStoreKey === undefined) delete process.env.OMEGA_STORE_KEY;
  else process.env.OMEGA_STORE_KEY = savedStoreKey;
});

async function fakeCalls(f: WrightFixture): Promise<FakeCall[]> {
  try {
    const text = await readFile(join(f.worktreePath, ".sternway", "fake-calls.jsonl"), "utf8");
    return text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as FakeCall);
  } catch {
    return [];
  }
}

const head = (f: WrightFixture) => git(f.worktreePath, "rev-parse", "HEAD");

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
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

describe("runWright", { timeout: 90_000 }, () => {
  let root: string;
  let f: WrightFixture;
  /** One per test: Omega allows a single active supervisor per supervisorId in a process. */
  let supervisor: SubagentSupervisor | undefined;

  beforeEach(async () => {
    root = await makeTempDir("wright");
    f = await createWrightFixture(root);
  }, 60_000);

  afterEach(async () => {
    supervisor?.dispose();
    supervisor = undefined;
    await removeTempDir(root);
  }, 60_000);

  function deps(tirion: TirionCommand, extra: Partial<WrightDeps> = {}): WrightDeps {
    supervisor ??= createWrightSupervisor(f.stateRoot);
    return { supervisor, tirion, checkpoints: f.checkpoints, runLog: f.runLog, ...extra };
  }

  it("resolves the conflict: one supervised Tirion run, a commit with the trailer, session and cost checkpointed", async () => {
    const out = await runWright(f.input, deps(fakeTirion("ok")));

    expect(out).toMatchObject({ result: "resolved", reused: false, exitCode: 0, tirionCostUsd: 0.25 });
    expect(out.tirionSessionId).toMatch(/^sess_fake\d+$/);
    expect(await git(f.worktreePath, "log", "-1", "--format=%B")).toContain(TRAILER);
    expect(out.commitSha).toBe(await head(f));

    const saved = await f.checkpoints.load(f.cell.id);
    expect(saved?.lastDoneStep).toBe("resolve");
    expect(saved?.cell.wright).toEqual({
      sessionId: out.tirionSessionId,
      attempts: 1,
      exitCode: 0,
      costUsd: 0.25,
      commitSha: out.commitSha,
      subagentSessionId: expect.any(String) as unknown,
    });

    const [call, ...more] = await fakeCalls(f);
    expect(more).toEqual([]);
    expect(call?.resume).toBeNull();
    expect(call?.argv).toEqual(expect.arrayContaining(["--prompt-permission-mode", "fail-on-ask", "--format", "result-json", "--cd", f.worktreePath]));

    const task = await readFile(join(f.worktreePath, TASK_FILE), "utf8");
    expect(task).toContain("fix: 5.x");
    expect(task).toContain(`   ${TRAILER}`);
    expect(task).toContain("- `src/sem.js`");
    expect(task).toContain("- `test/fix-5.x.test.js`");
    expect(task).toContain("- `test/**` (glob)");
    expect(task).toContain("at most **9** changed lines");
    expect(task).toContain("export const limit = 20;");
    expect(task).toContain('"conflictedFiles"');
    expect(task).not.toContain('"targetFiles"');
    expect(task).not.toContain("quality gate failed");

    const log = await readFile(f.runLog.jsonlPath, "utf8");
    expect(log).toContain('"event":"step.done"');
    expect(log).toContain('"agent":"Wright"');
  });

  it("skips when a commit with the trailer already exists", async () => {
    const first = await runWright(f.input, deps(fakeTirion("ok")));
    const again = await runWright(f.input, deps(fakeTirion("exit1")));
    expect(again).toMatchObject({ result: "resolved", reused: true, commitSha: first.commitSha });
    expect(await fakeCalls(f)).toHaveLength(1);
  });

  it("passes the provider key but never GITHUB_TOKEN or SONAR_TOKEN into Tirion's environment", async () => {
    const saved = { ...process.env };
    process.env.GITHUB_TOKEN = "gh-secret";
    process.env.SONAR_TOKEN = "sonar-secret";
    process.env.STERNWAY_TEST_PROVIDER_KEY = "provider";
    try {
      await runWright(f.input, deps(fakeTirion("ok")));
    } finally {
      process.env = saved;
    }
    const [call] = await fakeCalls(f);
    expect(call?.env).toContain("STERNWAY_TEST_PROVIDER_KEY");
    expect(call?.env).not.toContain("GITHUB_TOKEN");
    expect(call?.env).not.toContain("SONAR_TOKEN");
  });

  it("retries exit 75 by resuming the same session", async () => {
    const out = await runWright(f.input, deps(fakeTirion("exit75-once")));
    const calls = await fakeCalls(f);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.resume).toMatch(/^sess_fake\d+$/);
    expect(out).toMatchObject({ result: "resolved", tirionSessionId: calls[1]?.resume });
    expect(out.tirionCostUsd).toBeCloseTo(0.3);
    expect(out.cell.wright?.attempts).toBe(2);
  });

  it("retries exit 1 once, then refuses", async () => {
    expect(await runWright(f.input, deps(fakeTirion("exit1-once")))).toMatchObject({ result: "resolved" });

    const g = await createWrightFixture(join(root, "second"));
    const out = await runWright(g.input, { ...deps(fakeTirion("exit1")), checkpoints: g.checkpoints, runLog: g.runLog });
    expect(out).toMatchObject({ result: "refused", refusal: { code: "TIRION_FAILED" }, exitCode: 1 });
    expect(out.cell.status).toBe("refused");
    expect(await fakeCalls(g)).toHaveLength(2);
  });

  it("refuses a usage error at once and says so loudly", async () => {
    const alarms: string[] = [];
    const out = await runWright(f.input, deps(fakeTirion("usage"), { alarm: (text) => void alarms.push(text) }));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "TIRION_FAILED" }, exitCode: 2 });
    expect(alarms.join("")).toContain("USAGE ERROR");
    expect(alarms.join("")).toContain("unexpected argument");
    expect(await fakeCalls(f)).toHaveLength(1);
    expect(await readFile(f.runLog.jsonlPath, "utf8")).toContain('"event":"step.usage_error"');
  });

  it("refuses TIRION_TIMEOUT when Tirion times out (exit 143), keeping its session id", async () => {
    const out = await runWright({ ...f.input, config: { ...f.input.config, wright: { timeoutSec: 1, passEnv: [] } } }, deps(fakeTirion("timeout")));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "TIRION_TIMEOUT" }, exitCode: 143 });
    expect((await f.checkpoints.load(f.cell.id))?.cell.wright?.sessionId).toMatch(/^sess_fake\d+$/);
  });

  it("refuses TIRION_TIMEOUT when the sandbox has to stop a hung Tirion", async () => {
    const out = await runWright({ ...f.input, config: { ...f.input.config, wright: { timeoutSec: 1, passEnv: [] } } }, deps(fakeTirion("hang"), { killGraceMs: 500 }));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "TIRION_TIMEOUT" }, exitCode: 143 });
  });

  it.each([
    ["a forbidden path", ["--fake-edit", "src/ctx.js"], "outside the allowed set: src/ctx.js"],
    ["an oversize diff", ["--fake-lines", "10"], "more than 3x"],
  ])("refuses DIFF_OVER_BUDGET for %s and resets the branch to the pick base", async (_name, extra, reason) => {
    const out = await runWright(f.input, deps(fakeTirion("ok", ...extra)));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "DIFF_OVER_BUDGET" } });
    expect(out.refusal?.detail).toContain(reason);
    expect(await head(f)).toBe(f.baseSha);
    expect(await git(f.worktreePath, "rev-parse", "sternway/sw-7343-5.x")).toBe(f.baseSha);
    expect(await git(f.worktreePath, "status", "--porcelain")).toBe("");
  });

  it("refuses when Tirion exits 0 without the commit", async () => {
    const out = await runWright(f.input, deps(fakeTirion("no-commit")));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "TIRION_FAILED" } });
    expect(await head(f)).toBe(f.baseSha);
  });

  it.each([
    ["no admission at all", undefined],
    ["a failed admission", "failed"],
  ])("refuses WORKER_NOT_ADMITTED with %s, without running Tirion", async (_name, status) => {
    await writeFile(join(f.stateRoot, "admission.json"), "");
    if (status !== undefined) await writeAdmission(f.stateRoot, status);
    const out = await runWright(f.input, deps(fakeTirion("ok")));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "WORKER_NOT_ADMITTED" } });
    expect((await f.checkpoints.load(f.cell.id))?.cell.refusal?.code).toBe("WORKER_NOT_ADMITTED");
    expect(await fakeCalls(f)).toEqual([]);
  });

  it("has nothing to resolve for a clean pick, and never runs on a Pilot refusal", async () => {
    const clean = { ...f.cell, pick: { result: "clean" as const, sha: f.baseSha } };
    expect(await runWright({ ...f.input, cell: clean }, deps(fakeTirion("ok")))).toMatchObject({ result: "clean" });
    const refused = { ...f.cell, pick: { result: "conflict" as const, conflictClass: "refuse" as const } };
    await expect(runWright({ ...f.input, cell: refused }, deps(fakeTirion("ok")))).rejects.toThrow("refused by the Pilot");
    expect(await fakeCalls(f)).toEqual([]);
  });

  it("on the Sonar retry, attaches the failures and adds a new trailer commit on top", async () => {
    const first = await runWright(f.input, deps(fakeTirion("ok")));
    const sonarFailures = {
      conditions: [{ metricKey: "new_coverage", status: "ERROR", actualValue: "50" }],
      issues: [{ key: "AX-1", rule: "javascript:S1481", message: "Remove the unused variable", component: "p:src/sem.js" }],
    };
    const cell = (await f.checkpoints.load(f.cell.id))?.cell ?? f.cell;
    const out = await runWright({ ...f.input, cell, sonarFailures }, deps(fakeTirion("ok")));
    expect(out).toMatchObject({ result: "resolved", reused: false });
    expect(out.commitSha).not.toBe(first.commitSha);
    expect(await git(f.worktreePath, "rev-parse", "HEAD~1")).toBe(first.commitSha);
    const task = await readFile(join(f.worktreePath, TASK_FILE), "utf8");
    expect(task).toContain("quality gate failed");
    expect(task).toContain("`AX-1` javascript:S1481 in `p:src/sem.js`: Remove the unused variable");
    expect(task).toContain("new_coverage");
    expect((await fakeCalls(f))[1]?.resume).toBe(first.tirionSessionId);
  });

  it("resumes the stored session after the process running it is killed", async () => {
    const inputPath = join(root, "wright-input.json");
    await writeFile(inputPath, JSON.stringify(f.input));
    const child = await spawnUntil("wright-crash-child.ts", [inputPath, join(root, "crash-runs")], "STARTED");
    let fakePid: number | undefined;
    try {
      const sessionId = await waitFor(async () => (await f.checkpoints.load(f.cell.id))?.cell.wright?.sessionId, 30_000);
      fakePid = await waitFor(async () => {
        try {
          return Number(await readFile(join(f.worktreePath, ".sternway", "fake.pid"), "utf8"));
        } catch {
          return undefined;
        }
      }, 30_000);
      await killHard(child);
      if (!processGone(fakePid)) process.kill(fakePid); // the sandbox may already have reaped it with its parent
      await waitFor(async () => (processGone(fakePid ?? 0) ? true : undefined), 10_000);

      const out = await runWright(f.input, deps(fakeTirion("ok")));
      const calls = await fakeCalls(f);
      expect(calls.map((call) => call.mode)).toEqual(["hang", "ok"]);
      expect(calls[1]?.resume).toBe(sessionId);
      expect(out).toMatchObject({ result: "resolved", tirionSessionId: sessionId });
    } finally {
      await killHard(child);
      if (fakePid !== undefined && !processGone(fakePid)) process.kill(fakePid);
    }
  });
});

describe("nextAfterExit", () => {
  it.each([
    [{ outcome: "ok", exitCode: 0 }, { retry75: 0, failed: 0 }, "done", undefined],
    [{ outcome: "retry", exitCode: 75 }, { retry75: 1, failed: 0 }, "again", undefined],
    [{ outcome: "retry", exitCode: 75 }, { retry75: 2, failed: 0 }, "refuse", "TIRION_FAILED"],
    [{ outcome: "failed", exitCode: 1 }, { retry75: 0, failed: 0 }, "again", undefined],
    [{ outcome: "failed", exitCode: 1 }, { retry75: 0, failed: 1 }, "refuse", "TIRION_FAILED"],
    [{ outcome: "usage_error", exitCode: 3 }, { retry75: 0, failed: 0 }, "refuse", "TIRION_FAILED"],
    [{ outcome: "timeout", exitCode: 143 }, { retry75: 0, failed: 0 }, "refuse", "TIRION_TIMEOUT"],
    [{ outcome: "interrupted", exitCode: 130 }, { retry75: 0, failed: 0 }, "refuse", "TIRION_TIMEOUT"],
  ] as const)("%o with %o → %s", (result, counts, next, code) => {
    const verdict = nextAfterExit(result, counts);
    expect(verdict.next).toBe(next);
    if (code !== undefined) expect(verdict).toMatchObject({ code });
  });
});

describe("buildTaskFile", () => {
  it("truncates huge sections and marks files absent on the line", async () => {
    const root = await makeTempDir("taskfile");
    try {
      const { makeCell } = await import("../fixtures/cell.js");
      const text = buildTaskFile({
        cell: makeCell({ pick: { result: "conflict", conflictClass: "mechanical" } }),
        diff: "x".repeat(70_000),
        conflict: ["not", "an", "object"],
        targetFiles: { "lib/headers.js": "absent" },
        allowed: { files: ["lib/headers.js"], globs: [] },
        maxDiffRatio: 3,
        sonar: { conditions: [], issues: [] },
      });
      expect(text).toContain("(truncated; read the file itself)");
      expect(text).toContain("(absent on this line)");
      expect(text).toContain("(no description)");
      expect(text).toContain("(none listed)");
      expect(text).toContain("classified it as **mechanical**.");
    } finally {
      await removeTempDir(root);
    }
  });
});
