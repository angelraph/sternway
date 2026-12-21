// Dependencies before tests: tests.setup (npm install by default) runs in a checkout before any test there, so a red
// test means "the test failed", never "the checkout had no node_modules". A stamp in node_modules records the hash of
// the manifest and lockfiles it was installed for; the same hash skips the install. No model.
import { createHash } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { excludeLocally } from "../adapters/git.js";
import type { TestsConfig } from "../config.js";
import { isMissingFile, writeFileAtomic } from "../durability/fsutil.js";
import type { RunLog } from "../durability/runlog.js";
import type { AgentName, CellId } from "../types.js";
import type { CommandRunner } from "./surveyor.js";

export const SETUP_STAMP_FILE = ".sternway-setup.json";
/** Output lines a failed setup keeps as evidence. */
export const SETUP_TAIL_LINES = 40;
/** Files whose content decides what an install puts into node_modules. */
export const DEPENDENCY_FILES = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml"] as const;

export interface SetupResult {
  ok: boolean;
  /** True when the stamp matched and nothing ran. */
  cached: boolean;
  command: string;
  /** Hash of the setup command and the dependency files present. */
  hash: string;
  durationMs: number;
  exitCode: number | null;
  timedOut: boolean;
  /** The last SETUP_TAIL_LINES lines of the install output (empty when cached). */
  outputTail: string[];
}

/** Called once per checkout that has a setup command, cached or not. */
export type SetupLogger = (cwd: string, result: SetupResult) => Promise<unknown>;

interface Stamp {
  hash: string;
  command: string;
  at: string;
}

async function readIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** sha256 over the setup command and each dependency file present in `dir`, by name. */
export async function dependencyHash(dir: string, command: string): Promise<string> {
  const hash = createHash("sha256").update(`setup\0${command}\0`);
  for (const name of DEPENDENCY_FILES) {
    const text = await readIfExists(join(dir, name));
    if (text !== undefined) hash.update(`${name}\0${text}\0`);
  }
  return hash.digest("hex");
}

export function stampPath(dir: string): string {
  return join(dir, "node_modules", SETUP_STAMP_FILE);
}

async function readStamp(dir: string): Promise<Stamp | undefined> {
  const text = await readIfExists(stampPath(dir));
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as Stamp;
  } catch {
    return undefined;
  }
}

function tail(text: string): string[] {
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
  return text === "" ? [] : lines.slice(-SETUP_TAIL_LINES);
}

export interface EnsureDependenciesOptions {
  runner: CommandRunner;
  log?: SetupLogger | undefined;
  now?: () => Date;
}

/**
 * Runs tests.setup in `dir` unless node_modules carries a stamp for the same hash. A failed or timed-out setup writes
 * no stamp (and drops a stale one), so the next run installs again. Undefined when no setup is configured.
 */
export async function ensureDependencies(dir: string, tests: Pick<TestsConfig, "setup" | "setupTimeoutSec">, options: EnsureDependenciesOptions): Promise<SetupResult | undefined> {
  const command = tests.setup?.trim() ?? "";
  if (command === "") return undefined;
  // node_modules (and the stamp in it) stays out of git: neither `git status` nor `git clean` sees it.
  await excludeLocally(dir, "/node_modules/");
  const hash = await dependencyHash(dir, command);
  const stamp = await readStamp(dir);
  let result: SetupResult;
  if (stamp?.hash === hash && (await isDirectory(join(dir, "node_modules")))) {
    result = { ok: true, cached: true, command, hash, durationMs: 0, exitCode: 0, timedOut: false, outputTail: [] };
  } else {
    // node_modules installed for another checkout (the Tracer's clone moves between commits) makes npm resolve against
    // it and fail (ERESOLVE on peer ranges), so a mismatched install starts from nothing; npm's cache keeps it cheap.
    await rm(join(dir, "node_modules"), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    const run = await options.runner(command, { cwd: dir, timeoutMs: (tests.setupTimeoutSec ?? 600) * 1000 });
    const ok = run.exitCode === 0 && !run.timedOut;
    if (ok) {
      const at = (options.now ?? (() => new Date()))().toISOString();
      await writeFileAtomic(stampPath(dir), `${JSON.stringify({ hash, command, at } satisfies Stamp)}\n`);
    }
    result = { ok, cached: false, command, hash, durationMs: run.durationMs, exitCode: run.exitCode, timedOut: run.timedOut, outputTail: tail(run.output) };
  }
  await options.log?.(dir, result);
  return result;
}

/** A SetupLogger that writes one test.setup event per checkout to the night log. */
export function runLogSetupLogger(runLog: RunLog, at: { pass?: number | undefined; cell?: CellId | undefined; agent: AgentName; step: string }): SetupLogger {
  return (cwd, result) =>
    runLog.log({
      event: "test.setup",
      pass: at.pass ?? 0,
      agent: at.agent,
      step: at.step,
      ...(at.cell === undefined ? {} : { cell: at.cell }),
      data: {
        cwd,
        command: result.command,
        cached: result.cached,
        ok: result.ok,
        durationMs: result.durationMs,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        ...(result.ok ? {} : { outputTail: result.outputTail }),
      },
    });
}
