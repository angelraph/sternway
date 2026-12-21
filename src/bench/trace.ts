// TraceBench: trace-fix on each advisory's fix commit, then Sternway's per-line range against the advisory's
// (docs/BENCH.md Track 2). Sternway's range on a line runs from the first tag containing the origin up to the first
// tag where the fix's test is green; every version where the two ranges differ is probed, so a tighter or wider
// verdict is backed by a test run on that version, and anything unproven stays "unknown".
import { join } from "node:path";
import { ensureClone, listTags } from "../adapters/git.js";
import type { GitHubReader, RepoRef } from "../adapters/github.js";
import type { SternwayConfig } from "../config.js";
import { lineRef, probeAt, type TracerInput } from "../crew/tracer.js";
import { runLogSetupLogger } from "../crew/setup.js";
import { runShellCommand, type CommandRunner } from "../crew/surveyor.js";
import { writeFileAtomic } from "../durability/fsutil.js";
import type { RunLog } from "../durability/runlog.js";
import type { Fix, Trace } from "../types.js";
import { runTraceFix, sourceClonePath } from "../workflow/trace-fix.js";
import { fileExists, type AdvisoryLine, type TraceCase } from "./cases.js";
import { commitStats, fixFromCommit, latestSummary, readJson, resultsDate, tryResolve, writeJson } from "./local.js";
import { renderResults, resultsMdPath, traceSummary, type BenchSummary, type TraceCaseResult, type TraceLineResult, type TraceSummary } from "./results.js";
import { caseVerdict, compareLineRange, controlPasses, type ProbeVerdict } from "./score.js";
import { compareVersions, parseVersion } from "./semver.js";

export interface TraceBenchInput {
  cases: readonly TraceCase[];
  only?: string;
  /** Path or URL of the patient repo; cloned into <stateRoot>/clones/source. */
  sourceRepo: string;
  /** TraceBench's own state root (state/tracebench), so its traces never mix with the night's. */
  stateRoot: string;
  traceDir: string;
  benchDir: string;
  config: Pick<SternwayConfig, "tests" | "trace"> & Partial<Pick<SternwayConfig, "source" | "lineOverrides">>;
  repoRef: RepoRef;
  date?: string;
}

export interface TraceBenchDeps {
  github: Pick<GitHubReader, "listPullsForCommit" | "listPullFileNames">;
  runLog: RunLog;
  runner?: CommandRunner;
  traceFix?: typeof runTraceFix;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface TraceBenchOutput {
  date: string;
  summary: TraceSummary;
  ran: string[];
  skipped: string[];
  summaryPath: string;
  resultsMdPath: string;
}

const PROBE_VERDICT: Record<"good" | "bad" | "skip", ProbeVerdict> = { good: "green", bad: "red", skip: "skip" };

export function traceResultPath(traceDir: string, date: string, id: string): string {
  return join(traceDir, "results", date, `${id}.json`);
}

function baseResult(item: TraceCase): Omit<TraceCaseResult, "status"> {
  return {
    id: item.id,
    kind: item.kind,
    ...(item.advisoryId === undefined ? {} : { advisoryId: item.advisoryId }),
    fixPr: item.fixPr,
    fixCommit: item.fixCommit,
    lines: [],
  };
}

function notRun(item: TraceCase, status: "not_run" | "error", reason: string): TraceCaseResult {
  return { ...baseResult(item), status, reason, ...(item.kind === "advisory" ? { verdict: "unknown" as const } : { controlPassed: false }) };
}

/** The tags that are versions, in version order. */
function sortedTags(tags: readonly string[]): string[] {
  return tags
    .flatMap((tag) => {
      const version = parseVersion(tag);
      return version === undefined ? [] : [{ tag, version }];
    })
    .sort((a, b) => compareVersions(a.version, b.version))
    .map((entry) => entry.tag);
}

function atOrAfter(tag: string, introduced: string): boolean {
  const a = parseVersion(tag);
  const b = parseVersion(introduced);
  return a !== undefined && b !== undefined && compareVersions(a, b) >= 0;
}

/** Probes per tag of one line (with that line's test commands), run once each; the clone is the Tracer's own. */
class Prober {
  readonly probes: Record<string, ProbeVerdict> = {};
  private readonly tracer: TracerInput;
  private readonly line: string;

  constructor(tracer: TracerInput, line: string) {
    this.tracer = tracer;
    this.line = line;
  }

  async verdict(tag: string): Promise<ProbeVerdict> {
    const known = this.probes[tag];
    if (known !== undefined) return known;
    const probe = await probeAt(this.tracer, tag, this.line);
    const verdict = PROBE_VERDICT[probe.verdict];
    this.probes[tag] = verdict;
    return verdict;
  }
}

/** Sternway's fixed version on the line: the first tag from `introduced` on where the test is green (capped). */
async function findFixed(prober: Prober, tags: readonly string[], introduced: string, maxProbes: number): Promise<string | undefined> {
  let probed = 0;
  for (const tag of tags.filter((candidate) => atOrAfter(candidate, introduced))) {
    if (probed >= maxProbes) return undefined;
    probed++;
    if ((await prober.verdict(tag)) === "green") return tag;
  }
  return undefined;
}

async function scoreLine(tracer: TracerInput, trace: Trace, advisory: AdvisoryLine, pattern: RegExp): Promise<TraceLineResult> {
  const base = { line: advisory.line, advisoryRange: advisory.vulnerableRange, patchedVersions: advisory.patchedVersions };
  const unknown = (reason: string): TraceLineResult => ({ ...base, sternway: {}, probes: {}, verdict: "unknown", extra: [], excluded: [], reason });
  if (trace.origin === "unknown") return unknown(`origin unknown: ${trace.reason ?? "bisect did not finish"}`);
  const ref = lineRef(advisory.line);
  if ((await tryResolve(tracer.clonePath, ref)) === undefined) return unknown(`no branch ${ref} in the clone`);
  const tags = sortedTags(await listTags(tracer.clonePath, pattern, { mergedInto: ref, order: "oldest-first" }));
  const introduced =
    trace.ranges.find((range) => range.line === advisory.line)?.introduced ??
    (await listTags(tracer.clonePath, pattern, { mergedInto: ref, contains: trace.origin.sha, order: "oldest-first" }))[0];
  const prober = new Prober(tracer, advisory.line);
  const maxProbes = tracer.config.trace.maxTags;
  const fixed = introduced === undefined ? undefined : await findFixed(prober, tags, introduced, maxProbes);
  const sternway = { ...(introduced === undefined ? {} : { introduced }), ...(fixed === undefined ? {} : { fixed }) };
  // Versions the advisory lists that Sternway leaves out must each be probed before a tighter range is claimed.
  const first = compareLineRange({ tags, advisoryRange: advisory.vulnerableRange, sternway, probes: prober.probes });
  const toProbe = tags.filter((tag) => first.excluded.includes(parseVersionLabel(tag))).slice(0, maxProbes);
  for (const tag of toProbe) await prober.verdict(tag);
  const score = compareLineRange({ tags, advisoryRange: advisory.vulnerableRange, sternway, probes: prober.probes });
  return { ...base, sternway, probes: { ...prober.probes }, ...score };
}

function parseVersionLabel(tag: string): string {
  const version = parseVersion(tag);
  return version === undefined ? tag : `${version.major}.${version.minor}.${version.patch}`;
}

/** Runs TraceBench over the cases, then writes the summary and RESULTS.md. */
export async function runTraceBench(input: TraceBenchInput, deps: TraceBenchDeps): Promise<TraceBenchOutput> {
  const now = deps.now ?? (() => new Date());
  const date = input.date ?? (await resultsDate(join(input.traceDir, "results"), now()));
  const traceFix = deps.traceFix ?? runTraceFix;
  const runner = deps.runner ?? runShellCommand;
  const say = deps.log ?? (() => undefined);
  const pattern = new RegExp(input.config.trace.tagPattern);
  const ran: string[] = [];
  const skipped: string[] = [];

  const originFiles = async (clone: string, trace: Trace): Promise<string[]> => {
    if (trace.origin === "unknown") return [];
    if (trace.origin.pr !== undefined) return deps.github.listPullFileNames(input.repoRef, trace.origin.pr);
    return (await commitStats(clone, trace.origin.sha)).files;
  };

  const runCase = async (item: TraceCase): Promise<TraceCaseResult> => {
    const clone = await ensureClone(input.sourceRepo, sourceClonePath(input.stateRoot));
    const sha = await tryResolve(clone, item.fixCommit);
    if (sha === undefined) return notRun(item, "not_run", `missing SHA ${item.fixCommit} (fixCommit) in the clone`);
    const fix: Fix = await fixFromCommit(clone, item.fixPr, sha, input.config.tests.testGlobs);
    if (fix.testFiles.length === 0) return notRun(item, "not_run", "no runnable test: the fix changes no test file");
    const { tests, trace: traceConfig, source, lineOverrides } = input.config;
    const config: TracerInput["config"] = {
      lines: item.lines.map((line) => line.line),
      tests,
      trace: traceConfig,
      ...(source === undefined ? {} : { source }),
      ...(lineOverrides === undefined ? {} : { lineOverrides }),
    };
    const trace = await traceFix({ fix, sourceRepo: input.sourceRepo, stateRoot: input.stateRoot, config, github: deps.github, repo: input.repoRef, runLog: deps.runLog, runner, now });
    const result: TraceCaseResult = { ...baseResult(item), status: "ran", origin: trace.origin, ...(trace.reason === undefined ? {} : { reason: trace.reason }) };
    if (item.kind === "control") {
      const files = await originFiles(clone, trace);
      return { ...result, originFiles: files, controlPassed: trace.origin !== "unknown" && controlPasses(files, fix.files) };
    }
    const tracer: TracerInput = { fix, clonePath: clone, config, runner, setupLog: runLogSetupLogger(deps.runLog, { agent: "Tracer", step: "tracebench.probe" }) };
    for (const advisory of item.lines) result.lines.push(await scoreLine(tracer, trace, advisory, pattern));
    return { ...result, verdict: caseVerdict(result.lines.map((line) => line.verdict)) };
  };

  for (const item of input.cases.filter((candidate) => input.only === undefined || candidate.id === input.only)) {
    const path = traceResultPath(input.traceDir, date, item.id);
    if (await fileExists(path)) {
      skipped.push(item.id);
      continue;
    }
    let result: TraceCaseResult;
    try {
      result = await runCase(item);
    } catch (error) {
      result = notRun(item, "error", error instanceof Error ? error.message : String(error));
    }
    await writeJson(path, result);
    ran.push(item.id);
    say(`${item.id}: ${result.status} ${result.verdict ?? (result.controlPassed === true ? "control passed" : "")}\n`);
  }

  const results: TraceCaseResult[] = [];
  for (const item of input.cases) {
    results.push((await readJson<TraceCaseResult>(traceResultPath(input.traceDir, date, item.id))) ?? notRun(item, "not_run", "no result in this TraceBench run yet"));
  }
  const summary = traceSummary(date, results);
  const summaryPath = join(input.traceDir, "results", `${date}.json`);
  await writeJson(summaryPath, summary);
  const bench = await latestSummary<BenchSummary>(join(input.benchDir, "results"));
  const mdPath = resultsMdPath(input.benchDir);
  await writeFileAtomic(mdPath, renderResults(bench, summary));
  await deps.runLog.log({ event: "bench.finished", pass: 0, data: { track: "TraceBench", date, ...summary.headline } });
  return { date, summary, ran, skipped, summaryPath, resultsMdPath: mdPath };
}
