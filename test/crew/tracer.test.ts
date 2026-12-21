import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureClone } from "../../src/adapters/git.js";
import {
  attributeOrigin,
  computeRanges,
  expectedProbes,
  findBounds,
  lineRef,
  originLine,
  probeAt,
  runBisect,
  summarizeBisectLog,
  verdictOf,
  withOriginLine,
  type BisectInput,
  type TracerInput,
} from "../../src/crew/tracer.js";
import type { CommandResult, CommandRunner } from "../../src/crew/surveyor.js";
import { RunLog } from "../../src/durability/runlog.js";
import { BUG_COMMIT, createTraceRepo, traceConfig, traceFix, type TraceRepo } from "../fixtures/trace-repo.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

let root: string;
let repo: TraceRepo;
let clonePath: string;

beforeAll(async () => {
  root = await makeTempDir("tracer");
  repo = await createTraceRepo(root);
  clonePath = await ensureClone(repo.dir, join(root, "clone"));
}, 120_000);

afterAll(async () => {
  await removeTempDir(root);
});

function fixedRunner(result: Omit<CommandResult, "durationMs">): CommandRunner & { calls: number } {
  const runner = Object.assign(
    async (): Promise<CommandResult> => {
      runner.calls++;
      return { ...result, durationMs: 0 };
    },
    { calls: 0 },
  );
  return runner;
}

const red = { exitCode: 1, timedOut: false, output: "AssertionError [ERR_ASSERTION]: expected" };
const green = { exitCode: 0, timedOut: false, output: "" };
const cannotImport = { exitCode: 1, timedOut: false, output: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module" };

function tracer(runner: CommandRunner): TracerInput {
  return { fix: traceFix(repo), clonePath, config: traceConfig(), runner };
}

function bisectInput(name: string, runner: CommandRunner, bad: number, good: number): BisectInput {
  return {
    ...tracer(runner),
    bad: repo.commits[bad] ?? "",
    good: repo.commits[good] ?? "",
    logPath: join(root, name, "bisect.log"),
    runLog: new RunLog(join(root, name, "runs"), { night: "2026-12-19" }),
  };
}

describe("tracer helpers", () => {
  it("maps exposure to a bisect verdict", () => {
    expect([verdictOf("affected"), verdictOf("not_affected"), verdictOf("unknown")]).toEqual(["bad", "good", "skip"]);
  });

  it("estimates the probes of a bisection", () => {
    expect([expectedProbes(0), expectedProbes(2), expectedProbes(26), expectedProbes(16_000)]).toEqual([1, 1, 5, 14]);
  });

  it("names a line by its remote-tracking branch", () => {
    expect(lineRef("1.x")).toBe("origin/1.x");
    expect(lineRef("1.x", "upstream")).toBe("upstream/1.x");
  });

  it("counts probes and trailing skips in a bisect log", () => {
    const log = [
      "# bad: [b] x",
      "git bisect start 'b' 'g'",
      "git bisect skip 1111",
      "git bisect good 2222",
      "git bisect skip 3333",
      "git bisect skip 4444",
      "# first bad commit: [b] x",
    ].join("\r\n");
    expect(summarizeBisectLog(log)).toEqual({ probes: 4, skips: 3, consecutiveSkips: 2 });
    expect(summarizeBisectLog("")).toEqual({ probes: 0, skips: 0, consecutiveSkips: 0 });
  });

  it("appends exactly one origin line to a bisect log, replacing an earlier one", () => {
    const log = "# bad: [b] x\r\ngit bisect start 'b' 'g'\r\ngit bisect bad 1111\r\n";
    const once = withOriginLine(log, "1111");
    expect(once).toBe("# bad: [b] x\ngit bisect start 'b' 'g'\ngit bisect bad 1111\n# sternway: first bad commit: [1111]\n");
    expect(withOriginLine(once, "2222")).toBe(once.replace(originLine("1111"), originLine("2222")));
    expect(summarizeBisectLog(once)).toEqual(summarizeBisectLog(log));
  });
});

describe("runBisect", { timeout: 60_000 }, () => {
  it("stops with ONLY_SKIPPED_LEFT when git has nothing but skipped commits", async () => {
    const runner = fixedRunner(cannotImport);
    const outcome = await runBisect(bisectInput("ambiguous", runner, 10, 8));
    expect(outcome).toMatchObject({ kind: "unknown", reason: "ONLY_SKIPPED_LEFT", probes: 1, skips: 1 });
    expect(runner.calls).toBe(1);
  });

  it("finds the first bad commit and, replayed from its log, does not probe again", async () => {
    const runner = fixedRunner(red);
    const input = bisectInput("replay", runner, 10, 8);
    expect(await runBisect(input)).toEqual({ kind: "found", sha: repo.commits[9], probes: 1, skips: 0 });
    const concluded = await readFile(input.logPath, "utf8");
    expect(concluded.trimEnd().split("\n").at(-1)).toBe(originLine(repo.commits[9] ?? ""));
    // git bisect replay accepts the concluded log: the second run replays it and probes nothing.
    const again = fixedRunner(red);
    expect(await runBisect({ ...input, runner: again })).toEqual({ kind: "found", sha: repo.commits[9], probes: 1, skips: 0 });
    expect(again.calls).toBe(0);
    expect(await readFile(input.logPath, "utf8")).toBe(concluded);
  });
});

describe("probes with the dependency setup and per-line tests", { timeout: 60_000 }, () => {
  /** Fails tests.setup ("install"), records every command, and runs nothing else. */
  function recording(setupOk: boolean): CommandRunner & { commands: string[] } {
    const commands: string[] = [];
    const runner = async (command: string): Promise<CommandResult> => {
      commands.push(command);
      if (command === "install") return { exitCode: setupOk ? 0 : 1, timedOut: false, output: setupOk ? "" : "npm error ETARGET", durationMs: 0 };
      return { ...red, durationMs: 0 };
    };
    return Object.assign(runner, { commands });
  }

  it("skips a probe whose dependency setup fails, without running the test", async () => {
    const runner = recording(false);
    const config = { ...traceConfig(), tests: { ...traceConfig().tests, setup: "install" } };
    const probe = await probeAt({ ...tracer(runner), config }, repo.commits[20] ?? "");
    expect(probe).toMatchObject({ verdict: "skip", classification: { exposure: "unknown", rule: "setup_failed" } });
    expect(runner.commands).toEqual(["install"]);
  });

  it("names each tried tag's verdict and rule when no tag is good", async () => {
    const bounds = await findBounds({ ...tracer(fixedRunner(red)), config: traceConfig({ maxTags: 2 }) });
    expect(bounds).toEqual({ kind: "unknown", reason: "NO_GOOD_TAG", detail: "the test passes on none of 2 tag(s) tried: v1.4.0 bad (assertion), v1.3.0 bad (assertion)" });
  });

  it("counts setup failures as bisect skips, so too many of them end the trace", async () => {
    const runner = recording(false);
    const input = bisectInput("setup-skips", runner, 30, 8);
    const outcome = await runBisect({ ...input, config: { ...input.config, tests: { ...input.config.tests, setup: "install" } } });
    expect(outcome).toMatchObject({ kind: "unknown", reason: "TOO_MANY_SKIPS", skips: 4 });
  });

  it("probes the source with its overrides and each line's newest tag with that line's", async () => {
    const runner = recording(true);
    const config = { ...traceConfig(), source: "main", lineOverrides: { main: { tests: { perCell: "main-run {files}" } }, "1.x": { tests: { perCell: "one-run {files}" } } } };
    await probeAt({ ...tracer(runner), config }, repo.commits[20] ?? "");
    await computeRanges({ ...tracer(runner), config }, repo.commits[5] ?? "");
    expect(runner.commands).toEqual(["main-run test/parse.test.mjs", "one-run test/parse.test.mjs", "node --test test/parse.test.mjs"]);
  });
});

describe("attributeOrigin and computeRanges", { timeout: 60_000 }, () => {
  it("leaves the PR out when GitHub knows none, and the tag out when no tag contains the commit", async () => {
    const github = { listPullsForCommit: async () => [] };
    const base = { clonePath, tagPattern: String.raw`^v\d+\.\d+\.\d+$`, github, repo: { owner: "a", repo: "b" } };
    expect(await attributeOrigin({ ...base, sha: repo.commits[BUG_COMMIT] ?? "" })).toEqual({ sha: repo.commits[BUG_COMMIT], introducedIn: "v1.1.0" });
    expect(await attributeOrigin({ ...base, sha: repo.commits[40] ?? "" })).toEqual({ sha: repo.commits[40] });
  });

  it("marks a range unconfirmed when the line's newest tag is green", async () => {
    const runner = fixedRunner(green);
    expect(await computeRanges(tracer(runner), repo.commits[BUG_COMMIT] ?? "")).toEqual([
      { line: "1.x", introduced: "v1.1.0", fixed: "unreleased", confirmed: false },
    ]);
    expect(runner.calls).toBe(1);
  });

  it("includes every line whose tags contain an older origin", async () => {
    const runner = fixedRunner(red);
    const ranges = await computeRanges(tracer(runner), repo.commits[5] ?? "");
    expect(ranges).toEqual([
      { line: "1.x", introduced: "v1.0.0", fixed: "unreleased", confirmed: true },
      { line: "0.x", introduced: "v1.0.0", fixed: "unreleased", confirmed: true },
    ]);
  });
});
