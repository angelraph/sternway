// Tirion CLI invocation (SPEC section 4, "Wright: how Tirion is called"), supervised by Omega:
// SubagentSupervisor + LocalSandbox({ inheritEnv: false }) with only the provider keys passed through.
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { LocalSandbox, type Sandbox, type SubagentSupervisor } from "@future-agi/omega-core";
import { FORBIDDEN_TIRION_ENV } from "../config.js";
import { authorAndCommitterEnv, resolveGitIdentity, type GitIdentity } from "./git-identity.js";

/** The Tirion executable as an absolute path, plus arguments placed before Tirion's own (a test fake's script). */
export interface TirionCommand {
  command: string;
  args: string[];
}

export interface TirionRunOptions {
  taskFile: string;
  cwd: string;
  timeoutSec: number;
  tirion: TirionCommand;
  resumeSessionId?: string;
  /** Where Tirion writes its result-json aggregate; defaults to tirion-result.json beside the task file. */
  resultFile?: string;
  /** Names of provider env variables to pass through. GitHub and Sonar tokens are always dropped. */
  passEnv?: string[];
  /** Author and committer of the commit Tirion makes, set in its sandbox's environment. Default: resolveGitIdentity(). */
  gitIdentity?: GitIdentity;
  /** Grace on top of --timeout before the sandbox stops Tirion itself. Default 60 s. */
  killGraceMs?: number;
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
  /** The Omega subagent session that ran Tirion. */
  subagentSessionId: string;
  /** The last part of Tirion's stderr, for the run log. */
  stderrTail: string;
}

export interface TirionSupervision {
  supervisor: SubagentSupervisor;
  /** Called once per id as soon as Tirion reveals its session id (log line or result file). Awaited before runTirion returns. */
  onSessionId?: (sessionId: string) => Promise<void>;
  /** Builds the sandbox; defaults to tirionSandbox. */
  sandbox?: (root: string, passEnv: readonly string[], timeoutMs: number, env: Record<string, string>) => Sandbox;
  readFile?: (path: string) => Promise<string>;
}

/** What Tirion needs to find its own settings; passed through when set. */
export const TIRION_SETTINGS_ENV = ["TIRION_HOME", "TIRION_SETTINGS_PATH"] as const;
const DEFAULT_KILL_GRACE_MS = 60_000;
const STDERR_TAIL_CHARS = 2_000;
/** Tirion's own session ids start with this prefix. */
const SESSION_ID_PREFIX = "sess_";
const SESSION_ID_PATTERN = /^[\w.-]+$/;

export class TirionNotFoundError extends Error {
  override readonly name = "TirionNotFoundError";
}

/**
 * The tirion executable, never looked up on PATH: TIRION_PATH when set (it must be absolute), else the
 * standard install location (%LOCALAPPDATA%\Programs\tirion\tirion.exe on Windows, ~/.local/bin/tirion elsewhere).
 */
export function resolveTirionCommand(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): TirionCommand {
  const configured = env.TIRION_PATH?.trim();
  if (configured !== undefined && configured !== "") {
    if (!isAbsolute(configured)) throw new TirionNotFoundError(`TIRION_PATH must be an absolute path, got "${configured}"`);
    if (!exists(configured)) throw new TirionNotFoundError(`TIRION_PATH names no file: ${configured}`);
    return { command: configured, args: [] };
  }
  const base = platform === "win32" ? env.LOCALAPPDATA : env.HOME;
  const candidate = base === undefined ? undefined : platform === "win32" ? join(base, "Programs", "tirion", "tirion.exe") : join(base, ".local", "bin", "tirion");
  if (candidate === undefined || !exists(candidate)) {
    throw new TirionNotFoundError(`tirion not found${candidate === undefined ? "" : ` at ${candidate}`}; set TIRION_PATH to the absolute path of the tirion executable`);
  }
  return { command: candidate, args: [] };
}

/** The variables copied into Tirion's sandbox: its settings variables and the provider keys, never a token. */
export function tirionEnvNames(passEnv: readonly string[] = []): string[] {
  return [...new Set([...TIRION_SETTINGS_ENV, ...passEnv])].filter((name) => !FORBIDDEN_TIRION_ENV.has(name.toUpperCase()));
}

/**
 * LocalSandbox rooted at the worktree: no inherited environment, only `tirionEnvNames(passEnv)` passed through, plus
 * `env` (the git identity variables) set for every command.
 */
export function tirionSandbox(root: string, passEnv: readonly string[], timeoutMs: number, env: Record<string, string> = {}): Sandbox {
  return new LocalSandbox({ mode: "local", root, inheritEnv: false, secretEnv: tirionEnvNames(passEnv), env, timeoutMs });
}

export function tirionArgs(options: Pick<TirionRunOptions, "cwd" | "taskFile" | "timeoutSec" | "resumeSessionId">, resultFile: string): string[] {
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

/** Maps a process exit to what Wright does next. */
export function classifyExit(exitCode: number): TirionOutcome {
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

export type ParsedResult = Pick<TirionResult, "sessionId" | "costUsd" | "classification">;

/** Reads the fields Sternway uses from a result-json aggregate; unknown or missing fields are left out. */
export function parseResultJson(text: string): ParsedResult {
  let result: Record<string, unknown> | undefined;
  try {
    result = asRecord(JSON.parse(text));
  } catch {
    result = undefined;
  }
  if (result === undefined) return {};
  const parsed: ParsedResult = {};
  if (typeof result.session_id === "string") parsed.sessionId = result.session_id;
  if (typeof result.exit_classification === "string") parsed.classification = result.exit_classification;
  const cost = parseCost(result);
  if (cost !== undefined) parsed.costUsd = cost;
  return parsed;
}

const ID_PUNCTUATION = new Set(['"', "'", "`", "(", ")", "[", "]", "{", "}", "<", ">", ",", ";", ":", "="]);

function trimPunctuation(word: string): string {
  let start = 0;
  let end = word.length;
  while (start < end && ID_PUNCTUATION.has(word.charAt(start))) start++;
  while (end > start && ID_PUNCTUATION.has(word.charAt(end - 1))) end--;
  return word.slice(start, end);
}

/** Tirion's session id in one log line (the `--prompt` log opens with it), or undefined. */
export function sessionIdFromLogLine(line: string): string | undefined {
  for (const word of line.split(/\s+/)) {
    const token = trimPunctuation(word);
    if (token.length > SESSION_ID_PREFIX.length && token.startsWith(SESSION_ID_PREFIX) && SESSION_ID_PATTERN.test(token)) return token;
  }
  return undefined;
}

/** Watches stderr chunks for the session id line and reports each new id once, in order. */
class SessionIdWatcher {
  private buffer = "";
  private seenInLog = false;
  private found: string | undefined;
  private pending: Promise<void> = Promise.resolve();
  private failure: unknown;

  private readonly onSessionId: ((sessionId: string) => Promise<void>) | undefined;

  constructor(onSessionId: ((sessionId: string) => Promise<void>) | undefined) {
    this.onSessionId = onSessionId;
  }

  readonly push = (chunk: string): void => {
    if (this.seenInLog) return;
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      const id = sessionIdFromLogLine(line);
      if (id !== undefined) {
        this.seenInLog = true;
        this.buffer = "";
        this.report(id);
        return;
      }
    }
  };

  report(id: string): void {
    if (this.found === id) return;
    this.found = id;
    const callback = this.onSessionId;
    if (callback === undefined) return;
    this.pending = this.pending.then(() => callback(id)).catch((error: unknown) => {
      this.failure ??= error;
    });
  }

  /** Waits for every report; rethrows the first callback failure (the checkpoint write must not be lost silently). */
  async settled(): Promise<void> {
    const last = this.seenInLog ? undefined : sessionIdFromLogLine(this.buffer);
    this.buffer = "";
    if (last !== undefined && this.found === undefined) this.report(last);
    await this.pending;
    if (this.failure !== undefined) throw this.failure;
  }

  get sessionId(): string | undefined {
    return this.found;
  }
}

/** The exit code Sternway acts on: a sandbox timeout is 143, a cancellation 130, else the process's own code. */
function effectiveExitCode(result: { exitCode: number; timedOut: boolean; cancelled: boolean }): number {
  if (result.timedOut) return 143;
  if (result.cancelled) return 130;
  return result.exitCode;
}

/**
 * Runs Tirion headless once as an Omega subagent and returns its classified exit plus session id and cost.
 * The session id is reported through `onSessionId` as soon as Tirion logs it, before the run ends.
 */
export async function runTirion(options: TirionRunOptions, supervision: TirionSupervision): Promise<TirionResult> {
  const resultFile = options.resultFile ?? join(dirname(options.taskFile), "tirion-result.json");
  await rm(resultFile, { force: true }); // a previous attempt's aggregate must not be read as this one's
  const timeoutMs = options.timeoutSec * 1000 + (options.killGraceMs ?? DEFAULT_KILL_GRACE_MS);
  const passEnv = options.passEnv ?? [];
  const gitEnv = authorAndCommitterEnv(options.gitIdentity ?? resolveGitIdentity());
  const sandbox = (supervision.sandbox ?? tirionSandbox)(options.cwd, passEnv, timeoutMs, gitEnv);
  const watcher = new SessionIdWatcher(supervision.onSessionId);

  const started = await supervision.supervisor.start({
    task: `Resolve the backport described in ${options.taskFile}`,
    profile: {
      id: "sternway-wright-tirion",
      name: "Tirion (Sternway Wright)",
      runtime: "code-agent",
      command: options.tirion.command,
      args: [...options.tirion.args, ...tirionArgs(options, resultFile)],
      timeoutMs,
    },
    sandbox,
    cwd: ".",
    stdin: "",
    timeoutMs,
    onStderrChunk: watcher.push,
  });
  const record = await supervision.supervisor.wait(started.id);
  const run = record.result;

  let text = "";
  try {
    text = await (supervision.readFile ?? ((path: string) => readFile(path, "utf8")))(resultFile);
  } catch {
    // no result file (killed, or failed before writing): the exit code alone decides
  }
  const parsed = parseResultJson(text);
  if (parsed.sessionId !== undefined) watcher.report(parsed.sessionId);
  await watcher.settled();
  if (run === undefined) throw new Error(`Tirion did not start: ${record.message ?? record.error ?? record.status}`);

  const exitCode = effectiveExitCode(run);
  const result: TirionResult = {
    exitCode,
    outcome: classifyExit(exitCode),
    ...parsed,
    subagentSessionId: record.id,
    stderrTail: run.stderr.slice(-STDERR_TAIL_CHARS),
  };
  const sessionId = result.sessionId ?? watcher.sessionId ?? options.resumeSessionId;
  if (sessionId !== undefined) result.sessionId = sessionId;
  return result;
}
