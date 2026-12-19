// Tirion CLI invocation (SPEC section 4, "Wright: how Tirion is called").
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface TirionRunOptions {
  taskFile: string;
  cwd: string;
  timeoutSec: number;
  resumeSessionId?: string;
  /** Where Tirion writes its result-json aggregate; defaults to tirion-result.json beside the task file. */
  resultFile?: string;
  /** Names of extra env variables to pass through (the provider key). */
  passEnv?: string[];
  /** Tirion executable; defaults to "tirion". */
  command?: string;
}

/** 0 continue, 75 safe retry, 130/143 interrupted or timed out, 1 failed, 2/3 usage errors. */
export type TirionExitCode = 0 | 1 | 2 | 3 | 75 | 130 | 143;

export type TirionOutcome = "ok" | "retry" | "interrupted" | "timeout" | "failed" | "usage_error";

export interface TirionResult {
  exitCode: number;
  outcome: TirionOutcome;
  sessionId?: string;
  costUsd?: number;
  /** `exit_classification` from the result file (e.g. success, incomplete, connection_lost). */
  classification?: string;
}

export interface SpawnRequest {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** Hard kill after this many milliseconds, as a backstop for Tirion's own --timeout. */
  killAfterMs: number;
}

export interface SpawnOutcome {
  exitCode: number | null;
  signal: string | null;
}

export type SpawnFn = (request: SpawnRequest) => Promise<SpawnOutcome>;

export interface TirionDeps {
  spawn?: SpawnFn;
  env?: NodeJS.ProcessEnv;
  readFile?: (path: string) => Promise<string>;
}

/** Always passed through when set: what Tirion needs to start and to find its settings. */
const BASE_ENV = ["PATH", "SystemRoot", "HOME", "USERPROFILE", "TIRION_HOME", "TIRION_SETTINGS_PATH"];
/** Grace on top of --timeout before Sternway kills the process itself. */
const KILL_GRACE_MS = 60_000;

export const defaultSpawn: SpawnFn = (request) =>
  new Promise((resolve, reject) => {
    // `request.command` is the configurable Tirion executable ("tirion" by default), a user-installed
    // CLI with no fixed location, so it is resolved through the PATH passed in `request.env`.
    const child = spawn(request.command, request.args, { cwd: request.cwd, env: request.env, stdio: "ignore", windowsHide: true });
    const timer = setTimeout(() => child.kill("SIGTERM"), request.killAfterMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (exitCode, signal) => {
      clearTimeout(timer);
      resolve({ exitCode, signal });
    });
  });

/** Minimal child env: the base variables plus `passEnv`, only those that are set. */
export function childEnv(source: NodeJS.ProcessEnv, passEnv: string[] = []): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...BASE_ENV, ...passEnv]) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export function tirionArgs(options: TirionRunOptions, resultFile: string): string[] {
  const args = [
    "--cd",
    options.cwd,
    "--mode",
    "build",
    "--prompt",
    `@${options.taskFile}`,
    "--format",
    "result-json",
    "--result-file",
    resultFile,
    "--prompt-permission-mode",
    "fail-on-ask",
    "--timeout",
    String(options.timeoutSec),
  ];
  if (options.resumeSessionId !== undefined) args.push("--resume", options.resumeSessionId);
  return args;
}

/** Maps a process exit to what Wright does next. A kill by signal counts as interrupted/timeout. */
export function classifyExit(exitCode: number | null, signal: string | null = null): TirionOutcome {
  if (exitCode === null) return signal === "SIGINT" ? "interrupted" : "timeout";
  switch (exitCode) {
    case 0:
      return "ok";
    case 75:
      return "retry";
    case 130:
      return "interrupted";
    case 143:
      return "timeout";
    case 2:
    case 3:
      return "usage_error";
    default:
      return "failed";
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

/** Cost in USD from the result file: `cost.estimated_usd_micros`, `cost.total_cost_usd` or `cost_usd`. */
function parseCost(result: Record<string, unknown>): number | undefined {
  const cost = asRecord(result.cost);
  if (typeof cost?.estimated_usd_micros === "number") return cost.estimated_usd_micros / 1_000_000;
  if (typeof cost?.total_cost_usd === "number") return cost.total_cost_usd;
  if (typeof result.cost_usd === "number") return result.cost_usd;
  return undefined;
}

/** Reads the fields Sternway uses from a result-json aggregate; unknown or missing fields are left out. */
export function parseResultJson(text: string): Pick<TirionResult, "sessionId" | "costUsd" | "classification"> {
  let result: Record<string, unknown> | undefined;
  try {
    result = asRecord(JSON.parse(text));
  } catch {
    result = undefined;
  }
  if (result === undefined) return {};
  const parsed: Pick<TirionResult, "sessionId" | "costUsd" | "classification"> = {};
  if (typeof result.session_id === "string") parsed.sessionId = result.session_id;
  if (typeof result.exit_classification === "string") parsed.classification = result.exit_classification;
  const cost = parseCost(result);
  if (cost !== undefined) parsed.costUsd = cost;
  return parsed;
}

/** Runs Tirion headless once and returns its classified exit plus session id and cost. */
export async function runTirion(options: TirionRunOptions, deps: TirionDeps = {}): Promise<TirionResult> {
  const resultFile = options.resultFile ?? join(dirname(options.taskFile), "tirion-result.json");
  const outcome = await (deps.spawn ?? defaultSpawn)({
    command: options.command ?? "tirion",
    args: tirionArgs(options, resultFile),
    cwd: options.cwd,
    env: childEnv(deps.env ?? process.env, options.passEnv),
    killAfterMs: options.timeoutSec * 1000 + KILL_GRACE_MS,
  });
  const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
  let text = "";
  try {
    text = await read(resultFile);
  } catch {
    // no result file (killed, or failed before writing): the exit code alone decides
  }
  const result: TirionResult = {
    exitCode: outcome.exitCode ?? (outcome.signal === "SIGINT" ? 130 : 143),
    outcome: classifyExit(outcome.exitCode, outcome.signal),
    ...parseResultJson(text),
  };
  if (options.resumeSessionId !== undefined && result.sessionId === undefined) result.sessionId = options.resumeSessionId;
  return result;
}
