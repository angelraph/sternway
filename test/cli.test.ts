import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { COMMAND_HELP, USAGE, UsageError, createNightHandler, createOnceHandler, createReportHandler, isEntryPoint, main, parseCommand, type NightCommandDeps } from "../src/cli.js";
import type { runHarbormaster } from "../src/crew/harbormaster.js";
import { parseJsonLines } from "../src/durability/fsutil.js";
import type { NightLogLine } from "../src/types.js";
import type { runBackportCell } from "../src/workflow/backport-cell.js";
import { loadNightState, type NightClock } from "../src/workflow/night.js";
import type { CrewSetup } from "../src/workflow/night-crew.js";
import { crewConfig, fixCell, writeQueue } from "./fixtures/night-crew.js";
import { makeTempDir, removeTempDir } from "./helpers/child.js";

describe("parseCommand", () => {
  it.each(["night", "report", "admit"] as const)("parses %s", (name) => {
    expect(parseCommand([name])).toEqual({ kind: name });
  });

  it("parses bench and its subcommands", () => {
    expect(parseCommand(["bench"])).toEqual({ kind: "bench", action: "run", split: "report" });
    expect(parseCommand(["bench", "--split", "all", "--only", "b-7343"])).toEqual({ kind: "bench", action: "run", split: "all", only: "b-7343" });
    expect(parseCommand(["bench", "trace", "--only", "ghsa-1234"])).toEqual({ kind: "bench", action: "trace", only: "ghsa-1234" });
    expect(parseCommand(["bench", "trace"])).toEqual({ kind: "bench", action: "trace" });
    expect(parseCommand(["bench", "pick", "--repo", "acme/fastify", "--line", "5.x", "--hand", "3", "--force"])).toEqual({
      kind: "bench",
      action: "pick",
      repo: "acme/fastify",
      line: "5.x",
      source: "main",
      hand: 3,
      bot: 5,
      none: 5,
      dev: 5,
      force: true,
    });
    expect(parseCommand(["bench", "pick-advisories", "--repo", "acme/fastify", "--package", "fastify", "--controls", "2"])).toEqual({
      kind: "bench",
      action: "pick-advisories",
      repo: "acme/fastify",
      packageName: "fastify",
      source: "main",
      controls: 2,
      force: false,
    });
  });

  it("parses night --hours H --every M, decimals included", () => {
    expect(parseCommand(["night", "--hours", "1.5", "--every=2"])).toEqual({ kind: "night", hours: 1.5, every: 2 });
    expect(parseCommand(["night", "--every", "10"])).toEqual({ kind: "night", every: 10 });
  });

  it.each([
    [["night", "--hours", "0"], "--hours must be a positive number"],
    [["night", "--hours", "0.0"], "--hours must be a positive number"],
    [["night", "--every", "abc"], "--every must be a positive number"],
    [["night", "--every", "1e3"], "--every must be a positive number"],
    [["night", "--hours", "-1"], "night:"],
    [["night", "--hours"], "night:"],
    [["night", "--line", "5.x"], "night:"],
  ])("rejects %j", (argv, message) => {
    expect(() => parseCommand(argv)).toThrow(UsageError);
    expect(() => parseCommand(argv)).toThrow(message);
  });

  it.each([[[]], [["help"]], [["--help"]], [["-h"]]])("treats %j as help", (argv) => {
    expect(parseCommand(argv)).toEqual({ kind: "help" });
  });

  it.each([
    [["night", "--help"], "night"],
    [["once", "--pr", "1", "-h"], "once"],
    [["report", "--help"], "report"],
    [["admit", "--help"], "admit"],
    [["bench", "--help"], "bench"],
    [["bench", "--split", "dev", "--help"], "bench"],
    [["bench", "trace", "--help"], "bench trace"],
    [["bench", "pick", "-h"], "bench pick"],
    [["bench", "pick-advisories", "--help"], "bench pick-advisories"],
    [["help", "bench", "pick"], "bench pick"],
    [["help", "night"], "night"],
  ])("treats %j as the help of %s", (argv, topic) => {
    expect(parseCommand(argv)).toEqual({ kind: "help", topic });
  });

  it("refuses help for a command that does not exist", () => {
    expect(() => parseCommand(["help", "deploy"])).toThrow('help: no command "deploy"');
    expect(() => parseCommand(["deploy", "--help"])).toThrow('unknown command "deploy"');
  });

  it("documents usage and exit codes for every command", () => {
    expect(USAGE).toContain("Exit codes:");
    for (const [topic, text] of Object.entries(COMMAND_HELP)) {
      expect(text.startsWith(`Usage: sternway ${topic}`)).toBe(true);
      expect(text).toContain("Exit codes:");
      expect(text).toContain("  2  ");
    }
  });

  it("parses audit with every flag, and refuses bad values", () => {
    expect(parseCommand(["audit"])).toEqual({ kind: "audit" });
    expect(parseCommand(["audit", "--since", "v5.0.0", "--lines", "5.x, 4.x,5.x", "--limit", "3", "--only=7343", "--queue"])).toEqual({
      kind: "audit",
      since: "v5.0.0",
      lines: ["5.x", "4.x"],
      limit: 3,
      only: 7343,
      queue: true,
    });
    expect(() => parseCommand(["audit", "--lines", "5.x,a b"])).toThrow("audit: --lines must be line names");
    expect(() => parseCommand(["audit", "--limit", "0"])).toThrow("audit: --limit must be a positive integer");
    expect(() => parseCommand(["audit", "--since", " "])).toThrow("audit: --since must not be empty");
    expect(() => parseCommand(["audit", "--dry-run"])).toThrow(UsageError);
  });

  it("parses verify [dir] [--json], and refuses two folders or an unknown flag", () => {
    expect(parseCommand(["verify"])).toEqual({ kind: "verify" });
    expect(parseCommand(["verify", "runs/2026-12-20", "--json"])).toEqual({ kind: "verify", dir: "runs/2026-12-20", json: true });
    expect(() => parseCommand(["verify", "a", "b"])).toThrow("verify: one night folder at most, got 2");
    expect(() => parseCommand(["verify", ""])).toThrow("verify: the night folder must not be empty");
    expect(() => parseCommand(["verify", "--online"])).toThrow("verify:");
    expect(parseCommand(["verify", "--help"])).toEqual({ kind: "help", topic: "verify" });
    expect(parseCommand(["help", "audit"])).toEqual({ kind: "help", topic: "audit" });
  });

  it("parses report --night YYYY-MM-DD", () => {
    expect(parseCommand(["report", "--night", "2026-12-21"])).toEqual({ kind: "report", night: "2026-12-21" });
  });

  it("parses once --pr N", () => {
    expect(parseCommand(["once", "--pr", "7343"])).toEqual({ kind: "once", pr: 7343 });
  });

  it("parses once --dry-run with an optional --state, and refuses --state without --dry-run", () => {
    expect(parseCommand(["once", "--pr", "7343", "--line", "5.x", "--dry-run"])).toEqual({ kind: "once", pr: 7343, line: "5.x", dryRun: true });
    expect(parseCommand(["once", "--dry-run", "--pr=7343", "--state", "tmp/s"])).toEqual({ kind: "once", pr: 7343, dryRun: true, state: "tmp/s" });
    expect(() => parseCommand(["once", "--pr", "1", "--state", "x"])).toThrow("--state is only for --dry-run");
    expect(() => parseCommand(["once", "--pr", "1", "--dry-run", "--state", " "])).toThrow("--state must not be empty");
    expect(COMMAND_HELP.once).toContain("--dry-run");
  });

  it("routes once to the dry-run handler only with --dry-run", async () => {
    const real = vi.fn(async () => 0);
    const dry = vi.fn(async () => 0);
    const once = createOnceHandler(real, dry);
    await once({ kind: "once", pr: 1 });
    await once({ kind: "once", pr: 2, dryRun: true });
    expect(real).toHaveBeenCalledWith({ kind: "once", pr: 1 });
    expect(dry).toHaveBeenCalledWith({ kind: "once", pr: 2, dryRun: true });
  });

  it("parses once --pr N --line L, including the = form", () => {
    expect(parseCommand(["once", "--pr=7343", "--line", "5.x"])).toEqual({ kind: "once", pr: 7343, line: "5.x" });
  });

  it.each([
    [["once"], "--pr is required"],
    [["once", "--line", "5.x"], "--pr is required"],
    [["once", "--pr", "0"], "positive integer"],
    [["once", "--pr", "-3"], ""],
    [["once", "--pr", "12a"], "positive integer"],
    [["once", "--pr", "1.5"], "positive integer"],
    [["once", "--pr", "1", "--line", " "], "--line must not be empty"],
    [["once", "--pr", "1", "--force"], "once:"],
    [["once", "--pr", "1", "extra"], "once:"],
    [["once", "--pr"], "once:"],
    [["night", "--pr", "1"], "night:"],
    [["bench", "extra"], "bench:"],
    [["bench", "--split", "tuning"], "--split must be report, dev or all"],
    [["bench", "--only", "B_1"], "--only must be a case id"],
    [["bench", "trace", "--split", "dev"], "bench trace:"],
    [["bench", "pick", "--line", "5.x"], "--repo is required"],
    [["bench", "pick", "--repo", "acme", "--line", "5.x"], "--repo must be owner/name"],
    [["bench", "pick", "--repo", "a/b"], "--line is required"],
    [["bench", "pick", "--repo", "a/b", "--line", "5.x", "--hand", "-1"], "bench pick:"],
    [["bench", "pick", "--repo", "a/b", "--line", "5.x", "--dev", "x"], "--dev must be a whole number"],
    [["bench", "pick-advisories"], "--repo is required"],
    [["bench", "pick-advisories", "--repo", "a/b", "--package", " "], "--package must not be empty"],
    [["report", "--night", "21-12-2026"], "--night must be a date YYYY-MM-DD"],
    [["report", "--night", "2026-13-45"], "--night must be a date YYYY-MM-DD"],
    [["report", "--pr", "1"], "report:"],
    [["deploy"], 'unknown command "deploy"'],
  ])("rejects %j", (argv, message) => {
    expect(() => parseCommand(argv)).toThrow(UsageError);
    expect(() => parseCommand(argv)).toThrow(message);
  });
});

function captureIo() {
  const io = { out: vi.fn<(text: string) => void>(), err: vi.fn<(text: string) => void>() };
  return io;
}

describe("main", () => {
  it("prints usage and exits 0 for help", async () => {
    const io = captureIo();
    await expect(main([], {}, io)).resolves.toBe(0);
    expect(io.out).toHaveBeenCalledWith(USAGE);
  });

  it("prints one command's help and exits 0", async () => {
    const io = captureIo();
    await expect(main(["bench", "trace", "--help"], {}, io)).resolves.toBe(0);
    expect(io.out).toHaveBeenCalledWith(COMMAND_HELP["bench trace"]);
  });

  it("exits 2 with usage on a usage error", async () => {
    const io = captureIo();
    await expect(main(["once"], {}, io)).resolves.toBe(2);
    expect(io.err.mock.calls[0]?.[0]).toContain("--pr is required");
    expect(io.err.mock.calls[0]?.[0]).toContain(USAGE);
  });

  it("exits 1 when the command has no handler yet", async () => {
    const io = captureIo();
    await expect(main(["night"], {}, io)).resolves.toBe(1);
    expect(io.err).toHaveBeenCalledWith('sternway: "night" is not implemented yet\n');
  });

  it("dispatches the parsed command to its handler", async () => {
    const once = vi.fn(async () => 0);
    await expect(main(["once", "--pr", "9", "--line", "4.x"], { once }, captureIo())).resolves.toBe(0);
    expect(once).toHaveBeenCalledWith({ kind: "once", pr: 9, line: "4.x" });
  });

  it("writes to process stdout and stderr by default", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await expect(main(["--help"])).resolves.toBe(0);
      await expect(main(["bench"])).resolves.toBe(1);
      expect(stdout).toHaveBeenCalledWith(USAGE);
      expect(stderr).toHaveBeenCalledWith('sternway: "bench" is not implemented yet\n');
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it("rethrows unexpected errors", async () => {
    const boom = new Error("boom");
    const report = vi.fn(async () => {
      throw boom;
    });
    await expect(main(["report"], { report }, captureIo())).rejects.toBe(boom);
  });
});

describe("isEntryPoint", () => {
  const here = fileURLToPath(import.meta.url);

  it("is true when the script path is this module", () => {
    expect(isEntryPoint(pathToFileURL(here).href, here)).toBe(true);
  });

  it("is false for another module or no script", () => {
    expect(isEntryPoint("file:///elsewhere/cli.js", here)).toBe(false);
    expect(isEntryPoint(import.meta.url, undefined)).toBe(false);
  });
});

// A full configured night is 21 passes of real file I/O: more than vitest's 5 s default on a loaded machine.
describe("createNightHandler", { timeout: 30_000 }, () => {
  const config = crewConfig({ schedule: { passEveryMin: 20, nightHours: 7 } });

  /** A clock that jumps over every sleep. */
  function virtualClock(start: string): NightClock {
    let now = Date.parse(start);
    return {
      now: () => new Date(now),
      sleep: async (ms) => {
        now += Math.max(0, ms);
      },
    };
  }

  async function withHandler(test: (dir: string, deps: NightCommandDeps, runners: { harbormaster: ReturnType<typeof vi.fn<typeof runHarbormaster>>; backportCell: ReturnType<typeof vi.fn<typeof runBackportCell>> }) => Promise<void>) {
    const dir = await makeTempDir("cli-night");
    try {
      const stateRoot = join(dir, "state");
      const harbormaster = vi.fn<typeof runHarbormaster>(async () => ({ newCells: [], refusals: [], scannedAt: "now" }));
      const backportCell = vi.fn<typeof runBackportCell>(async (input) => ({ cell: { ...input.cell, status: "backported" }, outcome: "registered" }));
      const setup: CrewSetup = {
        config,
        stateRoot,
        sourceRepo: "unused",
        cellRepo: "unused",
        repoRef: { owner: "acme", repo: "patient" },
        github: {} as CrewSetup["github"],
        baseShaFor: async () => "b".repeat(40),
        cellDeps: {} as CrewSetup["cellDeps"],
        runners: { harbormaster, backportCell, traceFix: async (input) => ({ pr: input.fix.pr, probes: 1, skips: 0, origin: "unknown", ranges: [], bisectLogPath: "x" }) },
      };
      const deps: NightCommandDeps = {
        stateRoot,
        runsRoot: join(dir, "runs"),
        setup: async () => setup,
        night: { clock: virtualClock("2026-12-21T14:00:00.000Z"), signals: new EventEmitter(), admitted: async () => true },
        io: captureIo(),
      };
      await test(dir, deps, { harbormaster, backportCell });
    } finally {
      await removeTempDir(dir);
    }
  }

  it("runs the night with --hours and --every overriding the config", async () => {
    await withHandler(async (dir, deps, { harbormaster }) => {
      await expect(createNightHandler(deps)({ kind: "night", hours: 1, every: 30 })).resolves.toBe(0);
      expect(harbormaster).toHaveBeenCalledTimes(2);
      expect(await loadNightState(join(dir, "state"))).toMatchObject({ passEveryMin: 30, nightHours: 1, pass: 2, finishedAt: "2026-12-21T15:00:00.000Z" });
    });
  });

  it("takes the schedule from the config without flags", async () => {
    await withHandler(async (dir, deps) => {
      await expect(createNightHandler(deps)({ kind: "night" })).resolves.toBe(0);
      expect(await loadNightState(join(dir, "state"))).toMatchObject({ passEveryMin: 20, nightHours: 7, pass: 21 });
    });
  });

  it("runs once for one fix and line and returns its exit code", async () => {
    await withHandler(async (dir, deps, { backportCell }) => {
      await writeQueue(join(dir, "state"), [fixCell(3, "5.x"), fixCell(3, "4.x")]);
      await expect(createNightHandler(deps)({ kind: "once", pr: 3, line: "4.x" })).resolves.toBe(0);
      expect(backportCell.mock.calls.map(([input]) => input.cell.id)).toEqual(["sw-3-4.x"]);
      await expect(createNightHandler(deps)({ kind: "once", pr: 3 })).resolves.toBe(0);
      // This fake saves no checkpoint, so 4.x is still open: the whole fix runs in line order.
      expect(backportCell.mock.calls.map(([input]) => input.cell.id)).toEqual(["sw-3-4.x", "sw-3-5.x", "sw-3-4.x"]);
      const lines = parseJsonLines(await readFile(join(dir, "runs", "2026-12-21", "night.jsonl"), "utf8")) as NightLogLine[];
      expect(lines.filter((line) => line.event === "process.started")).toHaveLength(2);
    });
  });

  it("reports a setup failure and a command it does not handle with exit 1", async () => {
    await withHandler(async (_dir, deps) => {
      const io = captureIo();
      const failing = createNightHandler({ ...deps, io, setup: async () => Promise.reject(new Error("PATIENT_REPO is not set")) });
      await expect(failing({ kind: "night" })).resolves.toBe(1);
      expect(io.err).toHaveBeenCalledWith("sternway night: PATIENT_REPO is not set\n");
      const other = captureIo();
      await expect(createNightHandler({ ...deps, io: other })({ kind: "bench", action: "run", split: "report" })).resolves.toBe(1);
      expect(other.err).toHaveBeenCalledWith("sternway bench: not a night command: bench\n");
    });
  });

  it("writes the morning report after the night ends, and rebuilds it with report", async () => {
    await withHandler(async (dir, deps) => {
      await expect(createNightHandler(deps)({ kind: "night", hours: 1 })).resolves.toBe(0);
      const reportPath = join(dir, "runs", "2026-12-21", "morning-report.md");
      const first = await readFile(reportPath, "utf8");
      expect(first).toContain("# ⚓ Sternway: morning report, 2026-12-21");
      expect(first).toContain("| 5.x | unknown (no SonarQube client configured) | 0 | 0 |");
      const logPath = join(dir, "runs", "2026-12-21", "night.jsonl");
      const humanPath = join(dir, "runs", "2026-12-21", "night-shift.log");
      const logBefore = await readFile(logPath);
      const humanBefore = await readFile(humanPath);
      const io = captureIo();
      await expect(createReportHandler({ ...deps, io })({ kind: "report" })).resolves.toBe(0);
      expect(io.out).toHaveBeenCalledWith(`morning report for 2026-12-21: ${reportPath}\n`);
      expect(await readFile(reportPath, "utf8")).toBe(first);
      // The rebuild writes no event: the committed log stays byte for byte as it was.
      expect((await readFile(logPath)).equals(logBefore)).toBe(true);
      expect((await readFile(humanPath)).equals(humanBefore)).toBe(true);
      const lines = parseJsonLines(logBefore.toString("utf8")) as NightLogLine[];
      expect(lines.filter((line) => line.event === "line.health")).toHaveLength(2);
      expect(lines.filter((line) => line.event === "purser.written")).toHaveLength(1);
    });
  });

  it("refuses a report without a night or its run log", async () => {
    await withHandler(async (_dir, deps) => {
      const io = captureIo();
      await expect(createReportHandler({ ...deps, io })({ kind: "report" })).resolves.toBe(1);
      expect(io.err.mock.calls[0]?.[0]).toMatch(/^sternway report: no night to report/);
      await expect(createReportHandler({ ...deps, io })({ kind: "report", night: "2026-12-01" })).resolves.toBe(1);
      expect(io.err.mock.calls[1]?.[0]).toMatch(/^sternway report: no run log for the night 2026-12-01/);
      await expect(createReportHandler({ ...deps, io })({ kind: "bench", action: "run", split: "report" })).resolves.toBe(1);
      expect(io.err.mock.calls[2]?.[0]).toBe("sternway report: not a report command: bench\n");
    });
  });

  it("is wired to main for night and once", async () => {
    await withHandler(async (_dir, deps) => {
      const handler = createNightHandler(deps);
      await expect(main(["night", "--hours", "0.5", "--every", "10"], { night: handler }, captureIo())).resolves.toBe(0);
      await expect(main(["once", "--pr", "77"], { once: handler }, captureIo())).resolves.toBe(1);
    });
  });
});
