// Surveyor: runs the fix's test on the unfixed target line to prove exposure (SPEC sections 4 and 5). No model.
import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import { checkoutFiles, ensureWorktree, resolveCommit, restoreWorktree } from "../adapters/git.js";
import type { SternwayConfig, TestsConfig } from "../config.js";
import { writeFileAtomic } from "../durability/fsutil.js";
import type { Cell, Exposure } from "../types.js";
import { ensureDependencies, type SetupLogger, type SetupResult } from "./setup.js";

// ---------------------------------------------------------------- classification (pure)

export interface TestRun {
  exitCode: number | null;
  timedOut: boolean;
  output: string;
}

export interface Classification {
  exposure: Exposure;
  /** Id of the rule that decided, e.g. "assertion" or "module_not_found". */
  rule: string;
  /** The output line that matched, or a short explanation. */
  match: string;
}

interface Rule {
  id: string;
  exposure: Exclude<Exposure, "not_affected">;
  /** Index in the output where the rule matches, or -1. */
  find: (output: string) => number;
}

function byPattern(pattern: RegExp): (output: string) => number {
  return (output) => output.search(pattern);
}

/**
 * Index of the first line that, trimmed, satisfies `test` given the next non-blank line, trimmed; -1
 * when none. Line-based rather than a regex, so no pattern with ambiguous repetition is used (Sonar
 * typescript:S5852).
 */
function byLine(test: (line: string, next: () => string) => boolean): (output: string) => number {
  return (output) => {
    const raw = output.split("\n");
    let index = 0;
    for (let i = 0; i < raw.length; i++) {
      const line = raw[i] ?? "";
      const next = (): string => raw.slice(i + 1).find((candidate) => candidate.trim() !== "")?.trim() ?? "";
      if (test(line.trim(), next)) return index + line.length - line.trimStart().length;
      index += line.length + 1;
    }
    return -1;
  };
}

/** "not ok " followed by a digit, as tap prints a failed test. */
function isTapNotOk(line: string): boolean {
  const digit = line.charAt("not ok ".length);
  return line.startsWith("not ok ") && digit >= "0" && digit <= "9" && digit !== "";
}

/**
 * Failure patterns, checked in order: everything that means "the test could not run here" comes
 * first, so a run that both fails to import and reports a failure is unknown, never affected.
 * Covers node:test, tap, vitest and jest output; extend by adding rows.
 */
export const FAILURE_RULES: readonly Rule[] = [
  // MODULE_NOT_FOUND (CommonJS require) also matches ERR_MODULE_NOT_FOUND (ESM import).
  { id: "module_not_found", exposure: "unknown", find: byPattern(/MODULE_NOT_FOUND|Cannot find (?:module|package)|Module not found|Failed to (?:load url|resolve import)/) },
  // `node --test <file>` when the file is not on this checkout.
  { id: "test_file_missing", exposure: "unknown", find: byPattern(/Could not find '[^'\n]+'/) },
  { id: "missing_export", exposure: "unknown", find: byPattern(/does not provide an export named|ERR_PACKAGE_PATH_NOT_EXPORTED/) },
  { id: "syntax_error", exposure: "unknown", find: byPattern(/SyntaxError|Jest encountered an unexpected token|ERR_UNKNOWN_FILE_EXTENSION/) },
  { id: "compile_error", exposure: "unknown", find: byPattern(/error TS\d+|TSError|Transform failed|Unable to compile TypeScript/) },
  { id: "missing_fixture", exposure: "unknown", find: byPattern(/ENOENT|no such file or directory/) },
  { id: "no_tests", exposure: "unknown", find: byPattern(/No test files found|No tests found|no tests? (?:files? )?(?:were )?found/i) },
  { id: "assertion", exposure: "affected", find: byPattern(/AssertionError|ERR_ASSERTION/) },
  {
    id: "jest_expect",
    exposure: "affected",
    find: (output) => {
      const direct = output.indexOf("expect(received)");
      return direct === -1 ? byLine((line, next) => line.startsWith("Expected:") && next().startsWith("Received:"))(output) : direct;
    },
  },
  { id: "tap_not_ok", exposure: "affected", find: byLine((line) => isTapNotOk(line)) },
];

function lineAt(text: string, index: number): string {
  const start = text.lastIndexOf("\n", index) + 1;
  const end = text.indexOf("\n", index);
  return text.slice(start, end === -1 ? undefined : end).trim();
}

/** Decides the exposure from one test run. Pure: same run, same answer. */
export function classifyTestRun(run: TestRun): Classification {
  if (run.timedOut) return { exposure: "unknown", rule: "timeout", match: "test command timed out" };
  if (run.exitCode === 0) return { exposure: "not_affected", rule: "exit_zero", match: "exit code 0" };
  for (const rule of FAILURE_RULES) {
    const found = rule.find(run.output);
    if (found !== -1) return { exposure: rule.exposure, rule: rule.id, match: lineAt(run.output, found) };
  }
  return { exposure: "unknown", rule: "unrecognized_failure", match: `exit code ${String(run.exitCode)} without a recognized assertion failure` };
}

// ---------------------------------------------------------------- command runner

export interface CommandResult extends TestRun {
  durationMs: number;
}

export type CommandRunner = (command: string, options: { cwd: string; timeoutMs: number }) => Promise<CommandResult>;

/** Output kept in memory per run; the classifier and the evidence only need the end. */
const MAX_OUTPUT_CHARS = 1_000_000;

/**
 * Absolute path of taskkill.exe under the Windows system directory, so the kill never resolves a
 * binary through PATH (Sonar typescript:S4036).
 */
export function taskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(env.SystemRoot ?? String.raw`C:\Windows`, "System32", "taskkill.exe");
}

/** Kills the shell and everything it started; the direct kill is a fallback where taskkill is unavailable. */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  try {
    if (pid !== undefined && process.platform === "win32") {
      spawn(taskkillPath(), ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => undefined);
    } else if (pid !== undefined) {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    // already gone
  }
  child.kill("SIGKILL");
}

/** Runs `command` through the shell, stdout and stderr interleaved; kills the whole tree on timeout. */
export const runShellCommand: CommandRunner = (command, { cwd, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    // Intentionally run through the shell with PATH lookup: `command` is the user-configured
    // config.tests.perCell (e.g. "npx vitest run {files}"), which needs the patient repo's toolchain.
    const child = spawn(command, { cwd, shell: true, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let settled = false;
    const append = (chunk: Buffer): void => {
      output += chunk.toString();
      if (output.length > MAX_OUTPUT_CHARS) output = output.slice(-MAX_OUTPUT_CHARS / 2);
    };
    const finish = (exitCode: number | null, timedOut: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, timedOut, output, durationMs: Date.now() - started });
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    // On timeout the tree is killed and the run settles at once: a grandchild that survives the
    // kill may keep the pipes open, and must not keep the night waiting.
    const timer = setTimeout(() => {
      killTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
      finish(null, true);
    }, timeoutMs);
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => finish(code, false));
  });

/** Quotes one argument for the shell `spawn(..., { shell: true })` uses on this platform. */
export function shellQuote(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (/^[\w@%+=:,./\\-]+$/.test(arg)) return arg;
  if (platform === "win32") return `"${arg.replaceAll('"', '""')}"`;
  return `'${arg.replaceAll("'", String.raw`'\''`)}'`;
}

export function perCellCommand(template: string, files: readonly string[], platform: NodeJS.Platform = process.platform): string {
  return template.replaceAll("{files}", files.map((file) => shellQuote(file, platform)).join(" "));
}

// ---------------------------------------------------------------- survey

export interface SurveyorInput {
  cell: Cell;
  /** The local clone of the patient repo that owns the worktrees. */
  repo: string;
  stateRoot: string;
  /** runs/<night>: evidence goes to <runDir>/evidence/<cellId>/expose.json. */
  runDir: string;
  /** The tests of the cell's line (lineOverrides already merged). */
  config: Pick<SternwayConfig, "tests">;
  runner?: CommandRunner;
  /** Logs the dependency setup (test.setup). */
  setupLog?: SetupLogger;
  now?: () => Date;
}

export interface SurveyorOutput {
  exposure: Exposure;
  reason: Classification;
  evidencePath: string;
}

export interface TestFileOrigin {
  path: string;
  /** The file already exists on the line at its base SHA. */
  onLine: boolean;
  /** Its folder exists on the line (a new file in a new folder is allowed and recorded). */
  dirOnLine: boolean;
}

/** The dependency setup before a test run, as the evidence records it. */
export interface SetupEvidence {
  command: string;
  ok: boolean;
  cached: boolean;
  durationMs: number;
}

export interface ExposeEvidence {
  cellId: string;
  line: string;
  baseSha: string;
  fixMergeSha: string;
  testFiles: TestFileOrigin[];
  /** Present when tests.setup ran (or was cached) before the run. */
  setup?: SetupEvidence;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  classification: Exposure;
  reason: Classification;
  outputTail: string[];
  at: string;
}

export const OUTPUT_TAIL_LINES = 80;
export const EXPOSE_FILE = "expose.json";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function testFileOrigins(worktree: string, files: readonly string[]): Promise<TestFileOrigin[]> {
  return Promise.all(
    files.map(async (path) => ({ path, onLine: await exists(join(worktree, path)), dirOnLine: await exists(join(worktree, dirname(path))) })),
  );
}

export function tailLines(text: string, count = OUTPUT_TAIL_LINES): string[] {
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
  return lines.slice(-count);
}

/** Where a cell's evidence file `name` goes: runs/<night>/evidence/<cellId>/<name>. */
export function evidencePathFor(runDir: string, cellId: string, name: string): string {
  return join(runDir, "evidence", cellId, name);
}

export interface FixTestRun {
  command: string;
  result: CommandResult;
  reason: Classification;
  /** The dependency setup that ran first, when one is configured. */
  setup?: SetupResult;
}

/** The rule of a run whose dependency setup failed: the test never ran, so it proves nothing. */
export const SETUP_FAILED_RULE = "setup_failed";

/** A failed setup as a test run: exposure unknown, the setup's command, exit and last lines as its evidence. */
export function setupFailedRun(setup: SetupResult): FixTestRun {
  const exit = setup.timedOut ? "timed out" : `exit ${String(setup.exitCode)}`;
  // The first error line names the cause (e.g. npm's ETARGET), so the summary says why without opening the evidence.
  const cause = setup.outputTail.find((line) => line.toLowerCase().includes("error"))?.trim();
  const match = `tests.setup failed (${exit}): ${setup.command}`;
  return {
    command: setup.command,
    result: { exitCode: setup.exitCode, timedOut: setup.timedOut, output: setup.outputTail.join("\n"), durationMs: setup.durationMs },
    reason: { exposure: "unknown", rule: SETUP_FAILED_RULE, match: cause === undefined ? match : match + " | " + cause },
    setup,
  };
}

export interface TestRunOptions {
  runner?: CommandRunner | undefined;
  /** Logs the setup (test.setup). */
  log?: SetupLogger | undefined;
}

/**
 * Installs the checkout's dependencies (tests.setup, cached by a stamp), then runs the fix's tests there. A failed
 * setup never runs the tests: the result is unknown with rule setup_failed (see setupFailedRun).
 */
export async function runFixTestsWithSetup(worktree: string, testFiles: readonly string[], tests: TestsConfig, options: TestRunOptions = {}): Promise<FixTestRun> {
  const runner = options.runner ?? runShellCommand;
  const setup = await ensureDependencies(worktree, tests, { runner, log: options.log });
  if (setup?.ok === false) return setupFailedRun(setup);
  const run = await runFixTests(worktree, testFiles, tests, runner);
  return setup === undefined ? run : { ...run, setup };
}

/** Runs the per-cell test command on the fix's test files in `worktree`, as it stands, and classifies it. */
export async function runFixTests(
  worktree: string,
  testFiles: readonly string[],
  tests: SternwayConfig["tests"],
  runner: CommandRunner = runShellCommand,
): Promise<FixTestRun> {
  const command = perCellCommand(tests.perCell, testFiles);
  const result = await runner(command, { cwd: worktree, timeoutMs: tests.timeoutSec * 1000 });
  return { command, result, reason: classifyTestRun(result) };
}

/** The evidence record of one run of the fix's tests (the shape of expose.json). */
export function testRunEvidence(cell: Cell, baseSha: string, testFiles: TestFileOrigin[], run: FixTestRun, at: Date): ExposeEvidence {
  return {
    cellId: cell.id,
    line: cell.line,
    baseSha,
    fixMergeSha: cell.fix.mergeSha,
    testFiles,
    ...(run.setup === undefined ? {} : { setup: { command: run.setup.command, ok: run.setup.ok, cached: run.setup.cached, durationMs: run.setup.durationMs } }),
    command: run.command,
    exitCode: run.result.exitCode,
    timedOut: run.result.timedOut,
    durationMs: run.result.durationMs,
    classification: run.reason.exposure,
    reason: run.reason,
    outputTail: tailLines(run.result.output),
    at: at.toISOString(),
  };
}

/**
 * Runs the fix's tests on the line at the cell's base SHA and records the evidence. The dependencies are installed
 * first (a failed install is exposure unknown, rule setup_failed, with its last lines as evidence). Only the test
 * files come from the fix merge; the worktree is put back at the base SHA afterwards, even on a throw.
 * Returns the exposure; the caller sets the cell status.
 */
export async function survey(input: SurveyorInput): Promise<SurveyorOutput> {
  const { cell, config } = input;
  const runner = input.runner ?? runShellCommand;
  const worktree = await ensureWorktree(input.repo, cell.id, cell.line, cell.baseSha, input.stateRoot, cell.branch);
  const head = await resolveCommit(worktree.path, "HEAD");
  if (head !== worktree.baseSha) {
    throw new Error(`worktree ${worktree.path} is at ${head}, not the base ${worktree.baseSha}; exposure must run on the unfixed line`);
  }

  try {
    await restoreWorktree(worktree.path, worktree.baseSha); // leftovers from an interrupted run
    const testFiles = await testFileOrigins(worktree.path, cell.fix.testFiles);
    await checkoutFiles(worktree.path, cell.fix.mergeSha, cell.fix.testFiles);

    const run = await runFixTestsWithSetup(worktree.path, cell.fix.testFiles, config.tests, { runner, log: input.setupLog });
    const evidence = testRunEvidence(cell, worktree.baseSha, testFiles, run, (input.now ?? (() => new Date()))());
    const evidencePath = evidencePathFor(input.runDir, cell.id, EXPOSE_FILE);
    await writeFileAtomic(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    return { exposure: run.reason.exposure, reason: run.reason, evidencePath };
  } finally {
    await restoreWorktree(worktree.path, worktree.baseSha);
  }
}
