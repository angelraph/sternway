// Workflow trace-fix: bounds -> bisect -> attribute -> ranges (SPEC section 5a).
//
// Plain functions, not an Omega defineWorkflow: Omega checkpoints a workflow per superstep, while the
// bisect step must resume between probes (its own bisect log does that), and its tool steps would need
// an OmegaApp runtime that Sternway does not build yet. The per-fix checkpoint at
// state/fixes/<pr>/trace.checkpoint.json plays the role of the cookbook 39 checkpoint.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureClone } from "../adapters/git.js";
import type { GitHubAdapter, RepoRef } from "../adapters/github.js";
import {
  attributeOrigin,
  computeRanges,
  findBounds,
  runBisect,
  type ProbeEvent,
  type TraceUnknown,
  type TracerInput,
  type TracerOutput,
} from "../crew/tracer.js";
import { runLogSetupLogger } from "../crew/setup.js";
import { runShellCommand, type CommandRunner } from "../crew/surveyor.js";
import { isMissingFile, writeFileAtomic } from "../durability/fsutil.js";
import type { RunLog } from "../durability/runlog.js";
import type { Fix, Trace } from "../types.js";

export type TraceFixStepId = "bounds" | "bisect" | "attribute" | "ranges";

export const TRACE_FIX_STEPS: readonly TraceFixStepId[] = ["bounds", "bisect", "attribute", "ranges"];

export interface TraceFixCheckpoint {
  pr: number;
  lastDoneStep?: TraceFixStepId;
  /** True once the trace is final (all steps done, or origin unknown). */
  done: boolean;
  trace: Trace;
  /** Commit of the good tag: the lower bisect bound. */
  goodSha?: string;
  /** The first bad commit, before it is attributed. */
  originSha?: string;
  savedAt: string;
}

export interface TraceFixInput {
  fix: Fix;
  /** Path or URL of the patient repo; cloned once to <stateRoot>/clones/source. */
  sourceRepo: string;
  stateRoot: string;
  config: TracerInput["config"];
  github: Pick<GitHubAdapter, "listPullsForCommit">;
  repo: RepoRef;
  runLog: RunLog;
  pass?: number;
  runner?: CommandRunner;
  now?: () => Date;
  onProbe?: (event: ProbeEvent) => void | Promise<void>;
  /** At most this many bisect probes in this call (a night pass's batch); the result then says paused. */
  probeBatch?: number;
  /** Checked before each probe; true pauses the bisect (the process is stopping). */
  shouldStop?: () => boolean;
}

export class TraceCheckpointError extends Error {
  override readonly name = "TraceCheckpointError";
}

export function fixDir(stateRoot: string, pr: number): string {
  return join(stateRoot, "fixes", String(pr));
}

export function traceCheckpointPath(stateRoot: string, pr: number): string {
  return join(fixDir(stateRoot, pr), "trace.checkpoint.json");
}

export function bisectLogPath(stateRoot: string, pr: number): string {
  return join(fixDir(stateRoot, pr), "bisect.log");
}

export function sourceClonePath(stateRoot: string): string {
  return join(stateRoot, "clones", "source");
}

/** Undefined when the fix has no checkpoint; throws TraceCheckpointError when it is corrupt. */
export async function loadTraceCheckpoint(stateRoot: string, pr: number): Promise<TraceFixCheckpoint | undefined> {
  const path = traceCheckpointPath(stateRoot, pr);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
  let value: Partial<TraceFixCheckpoint>;
  try {
    value = JSON.parse(text) as Partial<TraceFixCheckpoint>;
  } catch (error) {
    throw new TraceCheckpointError(`corrupt trace checkpoint ${path}: ${(error as Error).message}`, { cause: error });
  }
  if (value.pr !== pr || typeof value.trace !== "object" || value.trace === null) {
    throw new TraceCheckpointError(`corrupt trace checkpoint ${path}: not the trace of PR #${pr}`);
  }
  return value as TraceFixCheckpoint;
}

function isDone(checkpoint: TraceFixCheckpoint, step: TraceFixStepId): boolean {
  return checkpoint.lastDoneStep !== undefined && TRACE_FIX_STEPS.indexOf(checkpoint.lastDoneStep) >= TRACE_FIX_STEPS.indexOf(step);
}

/**
 * Traces one fix to its origin and per-line ranges. Every finished step is checkpointed before the next
 * begins; a restarted run skips finished steps and resumes the bisect from its log. Never guesses: any
 * step that cannot decide ends the trace with origin "unknown" and the reason.
 */
export async function runTraceFix(input: TraceFixInput): Promise<TracerOutput> {
  const { fix, stateRoot, runLog } = input;
  const pass = input.pass ?? 0;
  const now = input.now ?? (() => new Date());
  const logPath = bisectLogPath(stateRoot, fix.pr);
  const checkpoint: TraceFixCheckpoint = (await loadTraceCheckpoint(stateRoot, fix.pr)) ?? {
    pr: fix.pr,
    done: false,
    trace: { pr: fix.pr, probes: 0, skips: 0, origin: "unknown", ranges: [] },
    savedAt: now().toISOString(),
  };
  const output = (): TracerOutput => ({ ...checkpoint.trace, bisectLogPath: logPath });
  if (checkpoint.done) return output();

  const save = async (step: TraceFixStepId, data: Record<string, unknown>): Promise<void> => {
    checkpoint.lastDoneStep = step;
    checkpoint.savedAt = now().toISOString();
    await writeFileAtomic(traceCheckpointPath(stateRoot, fix.pr), `${JSON.stringify(checkpoint, null, 2)}\n`);
    await runLog.log({ event: "step.done", pass, agent: "Tracer", step, data: { pr: fix.pr, ...data } });
  };
  const giveUp = async (step: TraceFixStepId, result: TraceUnknown): Promise<TracerOutput> => {
    checkpoint.trace.origin = "unknown";
    checkpoint.trace.reason = result.reason;
    checkpoint.done = true;
    await save(step, { origin: "unknown", reason: result.reason, detail: result.detail });
    return output();
  };

  const tracer: TracerInput = {
    fix,
    clonePath: await ensureClone(input.sourceRepo, sourceClonePath(stateRoot)),
    config: input.config,
    runner: input.runner ?? runShellCommand,
    setupLog: runLogSetupLogger(runLog, { pass, agent: "Tracer", step: "probe" }),
  };

  if (!isDone(checkpoint, "bounds")) {
    const bounds = await findBounds(tracer);
    if (bounds.kind === "unknown") return giveUp("bounds", bounds);
    checkpoint.trace.bad = bounds.bad;
    checkpoint.trace.good = bounds.goodTag;
    checkpoint.goodSha = bounds.good;
    await save("bounds", { bad: bounds.bad, good: bounds.goodTag });
  }

  if (!isDone(checkpoint, "bisect")) {
    const bisect = await runBisect({
      ...tracer,
      bad: checkpoint.trace.bad ?? "",
      good: checkpoint.goodSha ?? "",
      logPath,
      runLog,
      pass,
      ...(input.onProbe === undefined ? {} : { onProbe: input.onProbe }),
      ...(input.probeBatch === undefined ? {} : { probeBatch: input.probeBatch }),
      ...(input.shouldStop === undefined ? {} : { shouldStop: input.shouldStop }),
    });
    checkpoint.trace.probes = bisect.probes;
    checkpoint.trace.skips = bisect.skips;
    // The bisect log is durable after every probe, so a paused bisect needs no checkpoint of its own.
    if (bisect.kind === "paused") return { ...output(), paused: true };
    if (bisect.kind === "unknown") return giveUp("bisect", bisect);
    checkpoint.originSha = bisect.sha;
    await save("bisect", { origin: bisect.sha, probes: bisect.probes, skips: bisect.skips });
  }

  const originSha = checkpoint.originSha ?? "";
  if (!isDone(checkpoint, "attribute")) {
    const origin = await attributeOrigin({ clonePath: tracer.clonePath, sha: originSha, tagPattern: input.config.trace.tagPattern, github: input.github, repo: input.repo });
    checkpoint.trace.origin = origin;
    await save("attribute", { ...origin });
  }

  checkpoint.trace.ranges = await computeRanges(tracer, originSha);
  checkpoint.done = true;
  await save("ranges", { ranges: checkpoint.trace.ranges });
  return output();
}
