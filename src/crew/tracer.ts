// Tracer: bisects the fix's test to the origin commit (SPEC section 5a). No model; touches only its own clone.
import { readFile } from "node:fs/promises";
import {
  bisectLog,
  bisectMark,
  bisectReplay,
  bisectReset,
  bisectStart,
  checkoutDetached,
  checkoutFiles,
  countCommits,
  listTags,
  resolveCommit,
  restoreWorktree,
  type BisectState,
} from "../adapters/git.js";
import type { GitHubAdapter, RepoRef } from "../adapters/github.js";
import { testsFor, type SternwayConfig } from "../config.js";
import { isMissingFile, writeFileAtomic } from "../durability/fsutil.js";
import type { RunLog } from "../durability/runlog.js";
import type { Exposure, Fix, LineName, Trace, TraceOrigin, TraceRange } from "../types.js";
import type { SetupLogger } from "./setup.js";
import { runFixTestsWithSetup, type Classification, type CommandRunner } from "./surveyor.js";

/** Why a trace ends with `origin: "unknown"`. */
export type TraceReason = "TEST_NOT_RED_AT_PARENT" | "NO_GOOD_TAG" | "MAX_PROBES" | "TOO_MANY_SKIPS" | "ONLY_SKIPPED_LEFT";

export interface TraceUnknown {
  kind: "unknown";
  reason: TraceReason;
  detail: string;
}

/** What the Tracer needs for every step. */
export interface TracerInput {
  fix: Fix;
  /** Path to a clean clone of the source line (state/clones/source); the Tracer owns its HEAD. */
  clonePath: string;
  /** Probes on the source line use its lineOverrides (when `source` is set); range probes use each line's. */
  config: Pick<SternwayConfig, "lines" | "tests" | "trace"> & Partial<Pick<SternwayConfig, "source" | "lineOverrides">>;
  runner: CommandRunner;
  /** Remote whose branches are the release lines in the clone. */
  remote?: string;
  /** Logs the dependency setup before each probe (test.setup). */
  setupLog?: SetupLogger;
}

/** paused: the bisection stopped at its batch (or a stop request) and is not finished; run the trace again to go on. */
export type TracerOutput = Trace & { bisectLogPath: string; paused?: true };

/** More consecutive skips than this end the bisection (SPEC section 5a). */
export const MAX_CONSECUTIVE_SKIPS = 3;

// ---------------------------------------------------------------- probe

export type ProbeVerdict = "good" | "bad" | "skip";

export interface ProbeResult {
  sha: string;
  verdict: ProbeVerdict;
  classification: Classification;
}

const VERDICTS: Record<Exposure, ProbeVerdict> = { affected: "bad", not_affected: "good", unknown: "skip" };

export function verdictOf(exposure: Exposure): ProbeVerdict {
  return VERDICTS[exposure];
}

/**
 * Runs the fix's tests on the commit checked out in the clone, with the test commands of `line` (default: the
 * source line): the dependencies are installed first, and a failed install is a skip (rule setup_failed). Only the
 * test files come from the fix merge, and the clone is put back at `sha` afterwards, even on a throw.
 */
async function probeCheckedOut(input: TracerInput, sha: string, line = input.config.source): Promise<ProbeResult> {
  const { clonePath, fix, config } = input;
  try {
    await checkoutFiles(clonePath, fix.mergeSha, fix.testFiles);
    const run = await runFixTestsWithSetup(clonePath, fix.testFiles, testsFor(config, line), { runner: input.runner, log: input.setupLog });
    return { sha, verdict: verdictOf(run.reason.exposure), classification: run.reason };
  } finally {
    await restoreWorktree(clonePath, sha);
  }
}

/** Checks out `ref` (detached) and probes it with the tests of `line` (default: the source line). */
export async function probeAt(input: TracerInput, ref: string, line?: LineName): Promise<ProbeResult> {
  return probeCheckedOut(input, await checkoutDetached(input.clonePath, ref), line ?? input.config.source);
}

function tagPattern(input: TracerInput): RegExp {
  return new RegExp(input.config.trace.tagPattern);
}

function unknown(reason: TraceReason, detail: string): TraceUnknown {
  return { kind: "unknown", reason, detail };
}

// ---------------------------------------------------------------- step 1: bounds

export interface Bounds {
  kind: "found";
  /** First parent of the fix merge: the test fails there. */
  bad: string;
  /** Newest release tag before the fix where the test passes, and its commit. */
  goodTag: string;
  good: string;
}

/**
 * bad = first parent of the fix merge, which must be red. good = the newest release tag reachable from
 * bad (so on the source line, before the fix) where the test passes, trying at most trace.maxTags tags.
 */
export async function findBounds(input: TracerInput): Promise<Bounds | TraceUnknown> {
  const bad = await resolveCommit(input.clonePath, `${input.fix.mergeSha}^1`);
  const atParent = await probeAt(input, bad);
  if (atParent.verdict !== "bad") {
    return unknown("TEST_NOT_RED_AT_PARENT", `the test is ${atParent.verdict} at ${bad} (${atParent.classification.rule}), not red`);
  }
  const tags = await listTags(input.clonePath, tagPattern(input), { mergedInto: bad, order: "newest-first" });
  const tried = tags.slice(0, input.config.trace.maxTags);
  // Each tag's verdict and rule: a red tag (the bug predates it) reads differently from a skipped one (no runnable test).
  const seen: string[] = [];
  for (const tag of tried) {
    const probe = await probeAt(input, tag);
    if (probe.verdict === "good") return { kind: "found", bad, goodTag: tag, good: probe.sha };
    seen.push(tag + " " + probe.verdict + " (" + probe.classification.rule + ")");
  }
  return unknown("NO_GOOD_TAG", `the test passes on none of ${tried.length} tag(s) tried: ${seen.join(", ") || "(none)"}`);
}

// ---------------------------------------------------------------- step 2: bisect

export interface BisectLogSummary {
  /** Probes recorded (good, bad and skip marks after the start). */
  probes: number;
  skips: number;
  /** Skips at the end of the log, with no good or bad after them. */
  consecutiveSkips: number;
}

const MARK_LINE = /^git bisect (good|bad|skip)\b/;

/** Counts the probes of a `git bisect log` text. Pure. */
export function summarizeBisectLog(text: string): BisectLogSummary {
  const summary: BisectLogSummary = { probes: 0, skips: 0, consecutiveSkips: 0 };
  for (const line of text.split(/\r?\n/)) {
    const mark = MARK_LINE.exec(line.trim())?.[1];
    if (mark === undefined) continue;
    summary.probes++;
    if (mark === "skip") {
      summary.skips++;
      summary.consecutiveSkips++;
    } else {
      summary.consecutiveSkips = 0;
    }
  }
  return summary;
}

/**
 * Marks the origin in a saved bisect log. Git writes its own "# first bad commit" line only on some
 * versions and paths, so the log Sternway ships as evidence states the origin itself. A comment line:
 * `git bisect replay` runs only the lines that start with `git bisect`.
 */
export const ORIGIN_LINE_PREFIX = "# sternway: first bad commit: ";

/** The origin line of a concluded bisection. Pure. */
export function originLine(sha: string): string {
  return `${ORIGIN_LINE_PREFIX}[${sha}]`;
}

/** `git bisect log` text with exactly one origin line at the end, replacing any earlier one. Pure. */
export function withOriginLine(log: string, sha: string): string {
  const lines = log.split(/\r?\n/).filter((line) => line !== "" && !line.startsWith(ORIGIN_LINE_PREFIX));
  return [...lines, originLine(sha), ""].join("\n");
}

/** Probes a bisection over `commits` candidates needs, about log2. */
export function expectedProbes(commits: number): number {
  return commits <= 2 ? 1 : Math.ceil(Math.log2(commits));
}

export interface ProbeEvent {
  pr: number;
  n: number;
  expected: number;
  sha: string;
  verdict: ProbeVerdict;
  rule: string;
}

export interface BisectInput extends TracerInput {
  bad: string;
  good: string;
  /** state/fixes/<pr>/bisect.log: rewritten after every probe, replayed on resume. */
  logPath: string;
  runLog: RunLog;
  pass?: number;
  /** Called after each probe is durable (log written, event logged). */
  onProbe?: (event: ProbeEvent) => void | Promise<void>;
  /** At most this many probes in this call (one night pass's batch); then the bisection pauses. Unbounded when absent. */
  probeBatch?: number;
  /** Checked before each probe: true pauses the bisection (the process is stopping). */
  shouldStop?: () => boolean;
}

/** paused: the batch ran out or a stop was asked for; the saved log resumes the bisection later. */
export type BisectOutcome = ({ kind: "found"; sha: string } | { kind: "paused" } | TraceUnknown) & { probes: number; skips: number };

async function readIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

/** Starts the bisection, or replays the saved log so that no recorded probe runs again. */
async function startOrReplay(input: BisectInput): Promise<BisectState> {
  const { clonePath, logPath } = input;
  await restoreWorktree(clonePath, "HEAD"); // leftovers of an interrupted probe
  await bisectReset(clonePath);
  if ((await readIfExists(logPath)) !== undefined) return bisectReplay(clonePath, logPath);
  const state = await bisectStart(clonePath, input.bad, input.good);
  await writeFileAtomic(logPath, await bisectLog(clonePath));
  return state;
}

function stopReason(summary: BisectLogSummary, maxProbes: number): TraceUnknown | undefined {
  if (summary.consecutiveSkips > MAX_CONSECUTIVE_SKIPS) {
    return unknown("TOO_MANY_SKIPS", `${summary.consecutiveSkips} consecutive probes could not run the test`);
  }
  if (summary.probes >= maxProbes) {
    return unknown("MAX_PROBES", `no origin after ${summary.probes} probes (trace.maxProbes = ${maxProbes})`);
  }
  return undefined;
}

/**
 * Drives `git bisect` one probe at a time between good and bad. After every probe the bisect log is
 * written atomically and a tracer.probe event is logged. Once the origin is found, the log is written
 * again with the origin line appended (see ORIGIN_LINE_PREFIX). Ends with `git bisect reset`.
 */
export async function runBisect(input: BisectInput): Promise<BisectOutcome> {
  const { clonePath, logPath, fix } = input;
  try {
    let state = await startOrReplay(input);
    let summary = summarizeBisectLog(await bisectLog(clonePath));
    const expected = expectedProbes(await countCommits(clonePath, input.good, input.bad));
    let probedNow = 0;
    for (;;) {
      const counts = { probes: summary.probes, skips: summary.skips };
      if (state.kind === "found") {
        await writeFileAtomic(logPath, withOriginLine(await bisectLog(clonePath), state.sha));
        return { kind: "found", sha: state.sha, ...counts };
      }
      if (state.kind === "ambiguous") return { ...unknown("ONLY_SKIPPED_LEFT", state.detail), ...counts };
      const stop = stopReason(summary, input.config.trace.maxProbes);
      if (stop !== undefined) return { ...stop, ...counts };
      if (probedNow >= (input.probeBatch ?? Number.POSITIVE_INFINITY) || input.shouldStop?.() === true) return { kind: "paused", ...counts };

      probedNow++;
      const probe = await probeCheckedOut(input, state.sha);
      state = await bisectMark(clonePath, probe.verdict, probe.sha);
      const log = await bisectLog(clonePath);
      await writeFileAtomic(logPath, log);
      summary = summarizeBisectLog(log);

      const event: ProbeEvent = { pr: fix.pr, n: summary.probes, expected, sha: probe.sha, verdict: probe.verdict, rule: probe.classification.rule };
      await input.runLog.log({ event: "tracer.probe", pass: input.pass ?? 0, agent: "Tracer", step: "bisect", data: { ...event } });
      await input.onProbe?.(event);
    }
  } finally {
    await restoreWorktree(clonePath, "HEAD");
    await bisectReset(clonePath);
  }
}

// ---------------------------------------------------------------- step 3: attribute

export interface AttributeInput {
  clonePath: string;
  sha: string;
  tagPattern: string;
  github: Pick<GitHubAdapter, "listPullsForCommit">;
  repo: RepoRef;
}

/** origin SHA → its PR (merged first) and the oldest release tag that contains it. */
export async function attributeOrigin(input: AttributeInput): Promise<TraceOrigin> {
  const origin: TraceOrigin = { sha: input.sha };
  const [pull] = await input.github.listPullsForCommit(input.repo, input.sha);
  if (pull !== undefined) {
    origin.pr = pull.number;
    origin.title = pull.title;
  }
  const [introducedIn] = await listTags(input.clonePath, new RegExp(input.tagPattern), { contains: input.sha, order: "oldest-first" });
  if (introducedIn !== undefined) origin.introducedIn = introducedIn;
  return origin;
}

// ---------------------------------------------------------------- step 4: ranges

export function lineRef(line: LineName, remote = "origin"): string {
  return `${remote}/${line}`;
}

/**
 * Per configured line: introduced = the oldest tag on the line that contains the origin, confirmed when
 * the test is red on the line's newest tag. Lines whose tags never contain the origin are left out.
 */
export async function computeRanges(input: TracerInput, originSha: string): Promise<TraceRange[]> {
  const pattern = tagPattern(input);
  const ranges: TraceRange[] = [];
  for (const line of input.config.lines) {
    const ref = lineRef(line, input.remote);
    const [introduced] = await listTags(input.clonePath, pattern, { mergedInto: ref, contains: originSha, order: "oldest-first" });
    if (introduced === undefined) continue;
    const [newest = introduced] = await listTags(input.clonePath, pattern, { mergedInto: ref, order: "newest-first" });
    const probe = await probeAt(input, newest, line);
    ranges.push({ line, introduced, fixed: "unreleased", confirmed: probe.verdict === "bad" });
  }
  return ranges;
}
