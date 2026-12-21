import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SETUP_STAMP_FILE, SETUP_TAIL_LINES, dependencyHash, ensureDependencies, runLogSetupLogger, stampPath, type SetupResult } from "../../src/crew/setup.js";
import { runShellCommand, shellQuote, type CommandRunner } from "../../src/crew/surveyor.js";
import { RunLog } from "../../src/durability/runlog.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";
import { commitFiles, git, initRepo } from "../helpers/git-repo.js";

let root: string;

beforeAll(async () => {
  root = await makeTempDir("setup");
}, 30_000);

afterAll(async () => {
  await removeTempDir(root);
});

const SETUP = "fake-install --offline";

/** A checkout with a package.json, committed so `git status` starts clean. */
async function checkout(name: string): Promise<string> {
  const dir = join(root, name);
  await initRepo(dir);
  await commitFiles(dir, { "package.json": '{ "name": "patient", "devDependencies": { "tap": "^16" } }\n' }, "initial");
  return dir;
}

/** Records each command; an install "succeeds" by creating node_modules, like npm would. */
function fakeInstaller(outcome: "ok" | "fail" | "timeout" = "ok"): { runner: CommandRunner; commands: string[] } {
  const commands: string[] = [];
  const runner: CommandRunner = async (command, { cwd }) => {
    commands.push(command);
    if (outcome === "timeout") return { exitCode: null, timedOut: true, output: "fetching...\n", durationMs: 600_000 };
    if (outcome === "fail") {
      const output = Array.from({ length: 100 }, (_, i) => `npm error line ${i}`).join("\n") + "\n";
      return { exitCode: 1, timedOut: false, output, durationMs: 12 };
    }
    await mkdir(join(cwd, "node_modules", "tap"), { recursive: true });
    return { exitCode: 0, timedOut: false, output: "added 300 packages\n", durationMs: 34 };
  };
  return { runner, commands };
}

describe("ensureDependencies", { timeout: 30_000 }, () => {
  it("installs once, then skips while package.json is unchanged, and installs again after it changes", async () => {
    const dir = await checkout("cache");
    const { runner, commands } = fakeInstaller();
    const logged: SetupResult[] = [];
    const log = async (_cwd: string, result: SetupResult) => logged.push(result);

    const first = await ensureDependencies(dir, { setup: SETUP, setupTimeoutSec: 5 }, { runner, log, now: () => new Date("2026-12-21T00:00:00Z") });
    expect(first).toMatchObject({ ok: true, cached: false, command: SETUP, exitCode: 0, durationMs: 34 });
    const stamp = JSON.parse(await readFile(stampPath(dir), "utf8")) as { hash: string; command: string; at: string };
    expect(stamp).toEqual({ hash: await dependencyHash(dir, SETUP), command: SETUP, at: "2026-12-21T00:00:00.000Z" });

    const second = await ensureDependencies(dir, { setup: SETUP }, { runner, log });
    expect(second).toMatchObject({ ok: true, cached: true, durationMs: 0, outputTail: [] });
    expect(commands).toEqual([SETUP]);

    await writeFile(join(dir, "package.json"), '{ "name": "patient", "devDependencies": { "tap": "^18" } }\n');
    expect((await ensureDependencies(dir, { setup: SETUP }, { runner, log }))?.cached).toBe(false);
    await writeFile(join(dir, "package-lock.json"), "{}\n");
    expect((await ensureDependencies(dir, { setup: SETUP }, { runner, log }))?.cached).toBe(false);
    expect(commands).toHaveLength(3);
    expect(logged.map((result) => result.cached)).toEqual([false, true, false, false]);
  });

  it("keeps node_modules and the stamp out of git: status stays clean and git clean leaves them", async () => {
    const dir = await checkout("exclude");
    await ensureDependencies(dir, { setup: SETUP }, fakeInstaller());
    expect(await git(dir, "status", "--porcelain")).toBe("");
    await git(dir, "clean", "-q", "-f", "-d");
    expect(await readFile(join(dir, "node_modules", SETUP_STAMP_FILE), "utf8")).toContain(SETUP);
  });

  it("removes node_modules left by another checkout before installing, so npm never resolves against it", async () => {
    const dir = await checkout("stale");
    await mkdir(join(dir, "node_modules", "eslint-plugin-8"), { recursive: true });
    const seen: boolean[] = [];
    const { runner } = fakeInstaller();
    const checking: CommandRunner = async (command, options) => {
      seen.push(await stat(join(options.cwd, "node_modules", "eslint-plugin-8")).then(() => true, () => false));
      return runner(command, options);
    };
    expect((await ensureDependencies(dir, { setup: SETUP }, { runner: checking }))?.ok).toBe(true);
    expect(seen).toEqual([false]);
  });

  it("installs again when the setup command changed", async () => {
    const dir = await checkout("rerun");
    const { runner, commands } = fakeInstaller();
    await ensureDependencies(dir, { setup: SETUP }, { runner });
    await ensureDependencies(dir, { setup: `${SETUP} --force` }, { runner });
    expect(commands).toEqual([SETUP, `${SETUP} --force`]);
  });

  it("reports a failed install with its last lines, writes no stamp, drops a stale one, and installs again next time", async () => {
    const dir = await checkout("fail");
    await ensureDependencies(dir, { setup: SETUP }, fakeInstaller());
    await writeFile(join(dir, "package.json"), '{ "name": "patient", "dependencies": { "missing-pkg": "^1" } }\n');

    const failing = fakeInstaller("fail");
    const result = await ensureDependencies(dir, { setup: SETUP }, { runner: failing.runner });
    expect(result).toMatchObject({ ok: false, cached: false, exitCode: 1, timedOut: false });
    expect(result?.outputTail).toHaveLength(SETUP_TAIL_LINES);
    expect(result?.outputTail.at(-1)).toBe("npm error line 99");
    await expect(readFile(stampPath(dir), "utf8")).rejects.toThrow();

    await ensureDependencies(dir, { setup: SETUP }, { runner: failing.runner });
    expect(failing.commands).toHaveLength(2);
  });

  it("reports a timed-out install as failed and passes setupTimeoutSec to the runner", async () => {
    const dir = await checkout("timeout");
    const seen: number[] = [];
    const runner: CommandRunner = async (command, options) => {
      seen.push(options.timeoutMs);
      return fakeInstaller("timeout").runner(command, options);
    };
    expect(await ensureDependencies(dir, { setup: SETUP, setupTimeoutSec: 7 }, { runner })).toMatchObject({ ok: false, timedOut: true, exitCode: null });
    expect(await ensureDependencies(dir, { setup: SETUP }, { runner })).toMatchObject({ ok: false });
    expect(seen).toEqual([7_000, 600_000]);
  });

  it("does nothing when no setup is configured", async () => {
    const { runner, commands } = fakeInstaller();
    expect(await ensureDependencies(root, {}, { runner })).toBeUndefined();
    expect(await ensureDependencies(root, { setup: "  " }, { runner })).toBeUndefined();
    expect(commands).toEqual([]);
  });

  it("runs a real setup command through the shell runner", async () => {
    const dir = await checkout("real");
    const command = `${shellQuote(process.execPath)} -e "require('node:fs').mkdirSync('node_modules/dep', { recursive: true })"`;
    const result = await ensureDependencies(dir, { setup: command, setupTimeoutSec: 20 }, { runner: runShellCommand });
    expect(result).toMatchObject({ ok: true, cached: false, exitCode: 0 });
    expect((await ensureDependencies(dir, { setup: command }, { runner: runShellCommand }))?.cached).toBe(true);
  });
});

describe("runLogSetupLogger", () => {
  it("logs test.setup with the duration and whether it was cached, and the tail only on failure", async () => {
    const runLog = new RunLog(join(root, "runs"), { night: "2026-12-21" });
    const log = runLogSetupLogger(runLog, { pass: 2, cell: "sw-7343-5.x", agent: "Surveyor", step: "expose" });
    const base = { command: SETUP, hash: "h", exitCode: 0, timedOut: false, outputTail: [] };
    await log("/wt", { ...base, ok: true, cached: true, durationMs: 0 });
    await log("/wt", { ...base, ok: false, cached: false, durationMs: 9, exitCode: 1, outputTail: ["npm error 404"] });
    const lines = (await readFile(runLog.jsonlPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toEqual([
      expect.objectContaining({ event: "test.setup", pass: 2, cell: "sw-7343-5.x", agent: "Surveyor", step: "expose", data: { cwd: "/wt", command: SETUP, cached: true, ok: true, durationMs: 0, exitCode: 0, timedOut: false } }),
      expect.objectContaining({ event: "test.setup", data: expect.objectContaining({ ok: false, cached: false, durationMs: 9, outputTail: ["npm error 404"] }) }),
    ]);
  });
});
