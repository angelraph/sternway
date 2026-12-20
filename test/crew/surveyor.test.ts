import { readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureWorktree } from "../../src/adapters/git.js";
import {
  classifyTestRun,
  perCellCommand,
  runShellCommand,
  shellQuote,
  survey,
  tailLines,
  taskkillPath,
  type CommandRunner,
  type ExposeEvidence,
  type SurveyorInput,
} from "../../src/crew/surveyor.js";
import { TEST_FILE, createExposureRepo, exposureCell, type ExposureRepo } from "../fixtures/exposure-repo.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";
import { commitFile, git } from "../helpers/git-repo.js";

let root: string;
let fixture: ExposureRepo;

beforeAll(async () => {
  root = await makeTempDir("surveyor");
  fixture = await createExposureRepo(root);
}, 60_000);

afterAll(async () => {
  await removeTempDir(root);
});

const tests = { perCell: "node --test {files}", suite: "npm test", timeoutSec: 60, testGlobs: ["test/**"] };

function surveyInput(line: keyof ExposureRepo["lines"], runner?: CommandRunner): SurveyorInput {
  const base = {
    cell: exposureCell(fixture, line),
    repo: fixture.dir,
    stateRoot: join(root, "state"),
    runDir: join(root, "runs", "2026-12-19"),
    config: { tests },
    now: () => new Date("2026-12-19T15:00:00.000Z"),
  };
  return runner === undefined ? base : { ...base, runner };
}

async function readEvidence(path: string): Promise<ExposeEvidence> {
  return JSON.parse(await readFile(path, "utf8")) as ExposeEvidence;
}

async function expectRestored(cellId: string, baseSha: string): Promise<void> {
  const worktree = join(root, "state", "worktrees", cellId);
  expect(await git(worktree, "rev-parse", "HEAD")).toBe(baseSha);
  expect(await git(worktree, "status", "--porcelain")).toBe("");
  await expect(stat(join(worktree, TEST_FILE))).rejects.toThrow();
}

describe("survey", { timeout: 60_000 }, () => {
  it("proves a line with the bug is affected and writes the evidence", async () => {
    const result = await survey(surveyInput("2.x"));
    expect(result).toMatchObject({ exposure: "affected", reason: { rule: "assertion" } });
    expect(result.evidencePath).toBe(join(root, "runs", "2026-12-19", "evidence", "sw-1-2.x", "expose.json"));

    const evidence = await readEvidence(result.evidencePath);
    expect(evidence).toMatchObject({
      cellId: "sw-1-2.x",
      line: "2.x",
      baseSha: fixture.lines["2.x"],
      fixMergeSha: fixture.fixSha,
      command: `node --test ${TEST_FILE}`,
      timedOut: false,
      classification: "affected",
      testFiles: [{ path: TEST_FILE, onLine: false, dirOnLine: false }],
      at: "2026-12-19T15:00:00.000Z",
    });
    expect(evidence.exitCode).not.toBe(0);
    expect(evidence.durationMs).toBeGreaterThanOrEqual(0);
    expect(evidence.outputTail.length).toBeLessThanOrEqual(80);
    expect(evidence.outputTail.join("\n")).toContain("parse trims both ends");
    await expectRestored("sw-1-2.x", fixture.lines["2.x"]);
  });

  it("reports a line that never had the bug as not_affected", async () => {
    const result = await survey(surveyInput("1.x"));
    expect(result.exposure).toBe("not_affected");
    expect((await readEvidence(result.evidencePath)).exitCode).toBe(0);
    await expectRestored("sw-1-1.x", fixture.lines["1.x"]);
  });

  it("reports unknown when the line lacks the module the test imports", async () => {
    const result = await survey(surveyInput("0.x"));
    expect(result).toMatchObject({ exposure: "unknown", reason: { rule: "module_not_found" } });
    await expectRestored("sw-1-0.x", fixture.lines["0.x"]);
  });

  it("restores the worktree when the run throws", async () => {
    const throwing: CommandRunner = async (_command, { cwd }) => {
      await writeFile(join(cwd, "leftover.txt"), "x");
      throw new Error("runner crashed");
    };
    await expect(survey(surveyInput("2.x", throwing))).rejects.toThrow("runner crashed");
    await expectRestored("sw-1-2.x", fixture.lines["2.x"]);
  });

  it("passes the quoted command and timeout to the runner and records an existing test file", async () => {
    const seen: { command: string; timeoutMs: number }[] = [];
    const runner: CommandRunner = async (command, { cwd, timeoutMs }) => {
      seen.push({ command, timeoutMs });
      expect(await readFile(join(cwd, TEST_FILE), "utf8")).toContain("parse trims both ends");
      return { exitCode: null, timedOut: true, output: "", durationMs: 60_000 };
    };
    const input = surveyInput("1.x", runner);
    const cell = { ...input.cell, id: "sw-2-1.x" as const, fix: { ...input.cell.fix, testFiles: [TEST_FILE, "src/parse.mjs"] } };
    const result = await survey({ ...input, cell });
    expect(seen).toEqual([{ command: `node --test ${TEST_FILE} src/parse.mjs`, timeoutMs: 60_000 }]);
    expect(result.reason).toEqual({ exposure: "unknown", rule: "timeout", match: "test command timed out" });
    expect((await readEvidence(result.evidencePath)).testFiles).toEqual([
      { path: TEST_FILE, onLine: false, dirOnLine: false },
      { path: "src/parse.mjs", onLine: true, dirOnLine: true },
    ]);
  });

  it("refuses a worktree that has moved past the base SHA", async () => {
    const input = surveyInput("1.x");
    const cell = { ...input.cell, id: "sw-3-1.x" as const };
    const worktree = await ensureWorktree(fixture.dir, cell.id, cell.line, cell.baseSha, input.stateRoot);
    await commitFile(worktree.path, "extra.txt", "x\n", "picked");
    await expect(survey({ ...input, cell })).rejects.toThrow(/not the base/);
  });
});

describe("classifyTestRun", () => {
  const failed = (output: string) => classifyTestRun({ exitCode: 1, timedOut: false, output });

  it.each([
    ["node:test assertion", "✖ parse (1.2ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n", "affected", "assertion"],
    ["node:test tap", "TAP version 13\nnot ok 1 - parse\n  ---\n  code: 'ERR_ASSERTION'\n", "affected", "assertion"],
    ["node-tap", "TAP version 14\n# Subtest: parse\n    not ok 1 - should be equal\n      found: a\n      wanted: b\n", "affected", "tap_not_ok"],
    ["vitest assertion", " FAIL  test/a.test.ts > parse\nAssertionError: expected ' a' to be 'a' // Object.is equality\n", "affected", "assertion"],
    ["jest expect", " FAIL  test/a.test.js\n  ● parse\n    expect(received).toBe(expected)\n    Expected: \"a\"\n    Received: \" a\"\n", "affected", "jest_expect"],
    ["jest plain diff", "  ● parse\n    Expected: 2\n    Received: 1\n", "affected", "jest_expect"],
    ["node:test missing module", "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x/src/parse.mjs'\nnot ok 1 - test/a.test.mjs\n", "unknown", "module_not_found"],
    ["jest missing module", "  ● Test suite failed to run\n    Cannot find module '../src/parse' from 'test/a.test.js'\n", "unknown", "module_not_found"],
    ["vitest missing import", "Error: Failed to resolve import \"../src/parse\" from \"test/a.test.ts\". Does the file exist?\n", "unknown", "module_not_found"],
    ["vitest missing export", "SyntaxError: The requested module '../src/a.js' does not provide an export named 'parse'\n", "unknown", "missing_export"],
    ["jest syntax", "  ● Test suite failed to run\n    Jest encountered an unexpected token\n", "unknown", "syntax_error"],
    ["tap typescript", "TSError: ⨯ Unable to compile TypeScript:\ntest/a.ts(3,1): error TS2304: Cannot find name 'x'.\n", "unknown", "compile_error"],
    ["missing fixture", "Error: ENOENT: no such file or directory, open 'test/fixtures/a.json'\nnot ok 1\n", "unknown", "missing_fixture"],
    ["vitest no files", "No test files found, exiting with code 1\n", "unknown", "no_tests"],
    ["unrecognized", "Segmentation fault\n", "unknown", "unrecognized_failure"],
  ])("%s → %s", (_label, output, exposure, rule) => {
    expect(failed(output)).toMatchObject({ exposure, rule });
  });

  it("returns the matched line as the reason", () => {
    expect(failed("ok 1\nAssertionError: expected 1 to be 2\nmore").match).toBe("AssertionError: expected 1 to be 2");
  });

  it("treats exit 0 as not_affected and a timeout as unknown, whatever the output says", () => {
    expect(classifyTestRun({ exitCode: 0, timedOut: false, output: "not ok 1" }).exposure).toBe("not_affected");
    expect(classifyTestRun({ exitCode: null, timedOut: true, output: "AssertionError" }).rule).toBe("timeout");
  });
});

describe("command helpers", () => {
  it("quotes paths for sh and cmd", () => {
    expect(shellQuote("test/a.test.js", "linux")).toBe("test/a.test.js");
    expect(shellQuote("test/it's here.js", "linux")).toBe(String.raw`'test/it'\''s here.js'`);
    expect(shellQuote('test/a "b".js', "win32")).toBe('"test/a ""b"".js"');
    expect(perCellCommand("npx tap {files} --bail", ["a.js", "b c.js"], "linux")).toBe("npx tap a.js 'b c.js' --bail");
  });

  it("resolves taskkill from the Windows system directory, not PATH", () => {
    expect(taskkillPath({ SystemRoot: String.raw`D:\Win` })).toBe(String.raw`D:\Win\System32\taskkill.exe`);
    expect(taskkillPath({})).toBe(String.raw`C:\Windows\System32\taskkill.exe`);
  });

  it("keeps the last lines of output", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\r\n") + "\r\n";
    const tail = tailLines(text);
    expect(tail).toHaveLength(80);
    expect(tail[0]).toBe("line 20");
    expect(tail.at(-1)).toBe("line 99");
  });

  it("runs a real command and collects stdout and stderr", { timeout: 30_000 }, async () => {
    const result = await runShellCommand(`node -e "console.log('out'); console.error('err'); process.exit(3)"`, { cwd: root, timeoutMs: 20_000 });
    expect(result).toMatchObject({ exitCode: 3, timedOut: false });
    expect(result.output).toContain("out");
    expect(result.output).toContain("err");
  });

  it("kills a command that runs past its timeout", { timeout: 30_000 }, async () => {
    // The sleeper is short-lived and runs outside the fixture folder: where taskkill is not allowed
    // (some sandboxes), a surviving grandchild must neither hold that folder nor outlive the suite.
    const result = await runShellCommand(`node -e "setTimeout(() => {}, 4000)"`, { cwd: tmpdir(), timeoutMs: 300 });
    expect(result).toMatchObject({ exitCode: null, timedOut: true });
    expect(result.durationMs).toBeLessThan(3_000);
  });

  it("rejects when the working folder does not exist", { timeout: 30_000 }, async () => {
    await expect(runShellCommand("node -v", { cwd: join(root, "missing"), timeoutMs: 5_000 })).rejects.toThrow();
  });
});
