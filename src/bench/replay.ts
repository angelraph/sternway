// BackportBench: replays historical fixes whose human backports are known (docs/BENCH.md).
// Per case: a local replay/<line>-<id> branch at the line as it was before the human backport, the backport-cell
// workflow in replay mode onto sternway/bench-<id>, then observations for the pure scorer. Each result is written as
// soon as it is known; a case with a result file is skipped, and a case cut off mid-run resumes through the cell's
// own workflow checkpoint.
import { join } from "node:path";
import { checkoutFiles, commitInfo, diffNumstat, ensureLocalBranch, ensureWorktree, firstParentAt, pushForBenchSonar, resolveCommit, restoreWorktree } from "../adapters/git.js";
import type { RepoRef } from "../adapters/github.js";
import { testsFor, type SternwayConfig } from "../config.js";
import { readSonarGate } from "../crew/assayer.js";
import { runLogSetupLogger } from "../crew/setup.js";
import { SETUP_FAILED_RULE, runFixTestsWithSetup, runShellCommand } from "../crew/surveyor.js";
import { lineRef } from "../crew/tracer.js";
import { writeFileAtomic } from "../durability/fsutil.js";
import type { RunLog } from "../durability/runlog.js";
import { parseNumstat, type DiffStats } from "../policy/budget.js";
import { benchBranch, replayBranch } from "../policy/branch-guard.js";
import { matchesAnyGlob } from "../policy/glob.js";
import type { Cell } from "../types.js";
import { runBackportCell, type BackportCellDeps } from "../workflow/backport-cell.js";
import { benchCellId, fileExists, type BenchCase } from "./cases.js";
import { commitStats, fixFromCommit, latestSummary, minutesBetween, readJson, resultsDate, tryResolve, writeJson } from "./local.js";
import { benchSummary, purserBench, renderResults, resultsMdPath, type BenchSummary, type TraceSummary } from "./results.js";
import { scoreCase, type CaseObservation, type CaseResult, type GateObservation, type SternwayOutcome } from "./score.js";

export type { BenchCase } from "./cases.js";

export type SplitFilter = "report" | "dev" | "all";

export interface BenchRunInput {
  cases: readonly BenchCase[];
  split: SplitFilter;
  only?: string;
  /** The local patient clone (state/clones/patient): lines are its origin/<line> refs. */
  repo: string;
  stateRoot: string;
  /** bench/: results/, RESULTS.md. */
  benchDir: string;
  /** tracebench/: its newest summary is kept in RESULTS.md. */
  traceDir: string;
  config: Pick<SternwayConfig, "tests" | "budget" | "sensitivePaths" | "pilot" | "wright" | "sonar" | "bench"> & Partial<Pick<SternwayConfig, "lineOverrides" | "git">>;
  repoRef: RepoRef;
  remote?: string;
  /** results/<date>; defaults to the unfinished run's date, else today. */
  date?: string;
  /** Set when the bench runs inside a night: runs/<night>/bench.json is written for the Purser. */
  night?: { runsRoot: string; night: string };
}

export interface BenchRunDeps {
  /** The crew's cell dependencies; the replay never opens a PR, so no GitHub writer is needed. */
  cellDeps: Omit<BackportCellDeps, "runLog" | "pass" | "github" | "shouldStop" | "now">;
  runLog: RunLog;
  backportCell?: typeof runBackportCell;
  now?: () => Date;
  shouldStop?: () => boolean;
  log?: (line: string) => void;
}

export interface BenchRunOutput {
  date: string;
  summary: BenchSummary;
  ran: string[];
  skipped: string[];
  summaryPath: string;
  resultsMdPath: string;
  purserPath?: string;
}

const NO_PR: BackportCellDeps["github"] = {
  createOrUpdateDraftPr: () => Promise.reject(new Error("a BackportBench replay never opens a pull request")),
};

export function caseResultPath(benchDir: string, date: string, id: string): string {
  return join(benchDir, "results", date, `${id}.json`);
}

export function selectCases(cases: readonly BenchCase[], split: SplitFilter, only?: string): BenchCase[] {
  return cases.filter((item) => (only === undefined ? split === "all" || item.split === split : item.id === only));
}

interface Prepared {
  cell: Cell;
  base: string;
  humanSha?: string;
}

type Preparation = { kind: "ready"; prepared: Prepared } | { kind: "not_run"; reason: string };

function caseFacts(item: BenchCase): Pick<CaseObservation, "id" | "kind" | "split" | "line" | "sourcePr" | "humanBackportPr"> {
  return {
    id: item.id,
    kind: item.kind,
    split: item.split,
    line: item.line,
    sourcePr: item.sourcePr,
    ...(item.humanBackportPr === undefined ? {} : { humanBackportPr: item.humanBackportPr }),
  };
}

function notRunObservation(item: BenchCase, status: "not_run" | "error", reason: string, minutes: number): CaseObservation {
  return { ...caseFacts(item), status, reason, gate: { status: "not_checked", reason }, costUsd: 0, minutes };
}

function outcomeOf(cell: Cell): SternwayOutcome {
  const results: Record<string, SternwayOutcome["result"]> = { backported: "backported", not_affected: "not_affected", refused: "refused", needs_human: "needs_human" };
  const outcome: SternwayOutcome = { result: results[cell.status] ?? "unfinished" };
  if (cell.exposure !== undefined) outcome.exposure = cell.exposure;
  if (cell.refusal !== undefined) outcome.refusal = cell.refusal;
  if (cell.verify !== undefined) outcome.testsGreen = cell.verify.greenAfter;
  return outcome;
}

/** Runs BackportBench over the selected cases, then writes the summary, RESULTS.md and (in a night) bench.json. */
export async function runBench(input: BenchRunInput, deps: BenchRunDeps): Promise<BenchRunOutput> {
  const now = deps.now ?? (() => new Date());
  const remote = input.remote ?? "origin";
  const date = input.date ?? (await resultsDate(join(input.benchDir, "results"), now()));
  const backportCell = deps.backportCell ?? runBackportCell;
  const runner = deps.cellDeps.runner ?? runShellCommand;
  const say = deps.log ?? (() => undefined);
  const ran: string[] = [];
  const skipped: string[] = [];

  const resolveBase = async (item: BenchCase, source: string): Promise<{ base?: string; humanSha?: string; reason?: string }> => {
    if (item.kind === "none") {
      const { date: mergedAt } = await commitInfo(input.repo, source);
      const base = await firstParentAt(input.repo, lineRef(item.line, remote), mergedAt);
      return base === undefined ? { reason: `${item.line} has no commit at or before ${mergedAt}` } : { base };
    }
    if (item.humanBackportMergeSha === undefined) return { reason: "missing humanBackportMergeSha" };
    const humanSha = await tryResolve(input.repo, item.humanBackportMergeSha);
    if (humanSha === undefined) return { reason: `missing SHA ${item.humanBackportMergeSha} (humanBackportMergeSha) in the patient clone` };
    const pre = item.preBackportSha ?? `${humanSha}^1`;
    const base = await tryResolve(input.repo, pre);
    return base === undefined ? { reason: `missing SHA ${pre} (preBackportSha) in the patient clone` } : { base, humanSha };
  };

  const prepare = async (item: BenchCase): Promise<Preparation> => {
    const source = await tryResolve(input.repo, item.sourceMergeSha);
    if (source === undefined) return { kind: "not_run", reason: `missing SHA ${item.sourceMergeSha} (sourceMergeSha) in the patient clone` };
    const resolved = await resolveBase(item, source);
    if (resolved.base === undefined) return { kind: "not_run", reason: resolved.reason ?? "no base" };
    await ensureLocalBranch(input.repo, replayBranch(item.line, item.id), resolved.base);
    const id = benchCellId(item);
    const cell: Cell = {
      id,
      fix: await fixFromCommit(input.repo, item.sourcePr, source, input.config.tests.testGlobs),
      line: item.line,
      baseSha: resolved.base,
      status: "queued",
      branch: benchBranch(item.id),
      evidenceDir: join(deps.runLog.dir, "evidence", id),
      updatedAt: now().toISOString(),
    };
    return { kind: "ready", prepared: { cell, base: resolved.base, ...(resolved.humanSha === undefined ? {} : { humanSha: resolved.humanSha }) } };
  };

  /** The human backport's own test files, checked out from its merge, run on Sternway's branch head. */
  const behaviour = async (prepared: Prepared, head: string, human: DiffStats): Promise<NonNullable<CaseObservation["behaviour"]>> => {
    const files = human.files.filter((file) => matchesAnyGlob(file, input.config.tests.testGlobs));
    if (prepared.humanSha === undefined || files.length === 0) return { files: [], reason: "the human backport changes no test file" };
    const { cell } = prepared;
    const wt = (await ensureWorktree(input.repo, cell.id, cell.line, cell.baseSha, input.stateRoot, cell.branch)).path;
    try {
      await restoreWorktree(wt, head);
      await checkoutFiles(wt, prepared.humanSha, files);
      const log = runLogSetupLogger(deps.runLog, { cell: cell.id, agent: "Assayer", step: "bench.behaviour" });
      const run = await runFixTestsWithSetup(wt, files, testsFor(input.config, cell.line), { runner, log });
      if (run.reason.rule === SETUP_FAILED_RULE) return { files, reason: `${run.reason.match}; the human backport's tests did not run` };
      return { files, passed: run.result.exitCode === 0 && !run.result.timedOut };
    } finally {
      await restoreWorktree(wt, head);
    }
  };

  /** Only with bench.sonar: push the replay base and the result branch, then the Assayer's wait for the branch gate. */
  const sonarGate = async (item: BenchCase, prepared: Prepared, head: string): Promise<GateObservation> => {
    if (!input.config.bench.sonar) return { status: "not_checked", reason: "bench.sonar is off" };
    const branch = benchBranch(item.id);
    const key = `bench.push:${item.id}:${head}`;
    await deps.cellDeps.journal.recordIntent(key, "git-push", { case: item.id, branch, sha: head });
    await pushForBenchSonar(input.repo, prepared.base, replayBranch(item.line, item.id), remote);
    await pushForBenchSonar(input.repo, head, branch, remote);
    await deps.cellDeps.journal.recordDone(key, { branch });
    const read = await readSonarGate(deps.cellDeps.sonar, input.config.sonar, head, { branch });
    return read.kind === "gate" ? { status: read.gate.status } : { status: "not_checked", reason: read.reason };
  };

  const observe = async (item: BenchCase, prepared: Prepared, cell: Cell, startedAt: string): Promise<CaseObservation> => {
    const sternway = outcomeOf(cell);
    const human = prepared.humanSha === undefined ? undefined : await commitStats(input.repo, prepared.humanSha);
    const observation: CaseObservation = {
      ...caseFacts(item),
      status: "ran",
      sternway,
      gate: { status: "not_checked", reason: `Sternway did not backport (${sternway.result})` },
      costUsd: cell.wright?.costUsd ?? 0,
      minutes: 0,
    };
    if (sternway.result === "backported") {
      const head = await resolveCommit(input.repo, `refs/heads/${benchBranch(item.id)}`);
      const mine = parseNumstat(await diffNumstat(input.repo, prepared.base, head));
      observation.diff = { sternway: mine, ...(human === undefined ? {} : { human }) };
      if (human !== undefined) observation.behaviour = await behaviour(prepared, head, human);
      observation.gate = await sonarGate(item, prepared, head);
    }
    observation.minutes = minutesBetween(startedAt, now());
    return observation;
  };

  const startedAtOf = async (item: BenchCase): Promise<string> => {
    const path = join(input.stateRoot, "bench", `${item.id}.started.json`);
    const stored = await readJson<{ startedAt: string }>(path);
    if (stored !== undefined) return stored.startedAt;
    const startedAt = now().toISOString();
    await writeJson(path, { startedAt });
    return startedAt;
  };

  const runCase = async (item: BenchCase): Promise<CaseResult> => {
    const startedAt = await startedAtOf(item);
    let observation: CaseObservation;
    try {
      const preparation = await prepare(item);
      if (preparation.kind === "not_run") {
        observation = notRunObservation(item, "not_run", preparation.reason, 0);
      } else {
        const { prepared } = preparation;
        const out = await backportCell(
          { cell: prepared.cell, repo: input.repo, stateRoot: input.stateRoot, config: input.config, repoRef: input.repoRef, remote, replay: true },
          { ...deps.cellDeps, github: NO_PR, runLog: deps.runLog, pass: 0, now, ...(deps.shouldStop === undefined ? {} : { shouldStop: deps.shouldStop }) },
        );
        observation = await observe(item, prepared, out.cell, startedAt);
      }
    } catch (error) {
      observation = notRunObservation(item, "error", error instanceof Error ? error.message : String(error), minutesBetween(startedAt, now()));
    }
    return scoreCase(observation);
  };

  for (const item of selectCases(input.cases, input.split, input.only)) {
    const path = caseResultPath(input.benchDir, date, item.id);
    if (await fileExists(path)) {
      skipped.push(item.id);
      say(`${item.id}: already has a result (${path}); skipped\n`);
      continue;
    }
    if (deps.shouldStop?.() === true) break;
    await deps.runLog.log({ event: "bench.case", pass: 0, data: { case: item.id, phase: "start" } });
    const result = await runCase(item);
    await writeJson(path, result);
    await deps.runLog.log({ event: "bench.case", pass: 0, data: { case: item.id, phase: "done", status: result.status, score: { ...result.score } } });
    ran.push(item.id);
    const why = result.reason === undefined ? "" : " (" + result.reason + ")";
    say(`${item.id}: ${result.status}${why}\n`);
  }

  return finishBench(input, deps, date, ran, skipped);
}

/** Every case of the file, with its result in this run or "not run" with the reason; nothing is dropped. */
async function collectResults(input: BenchRunInput, date: string): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const item of input.cases) {
    const stored = await readJson<CaseResult>(caseResultPath(input.benchDir, date, item.id));
    results.push(stored ?? scoreCase(notRunObservation(item, "not_run", "no result in this bench run yet", 0)));
  }
  return results;
}

async function finishBench(input: BenchRunInput, deps: BenchRunDeps, date: string, ran: string[], skipped: string[]): Promise<BenchRunOutput> {
  const summary = benchSummary(date, await collectResults(input, date));
  const summaryPath = join(input.benchDir, "results", `${date}.json`);
  await writeJson(summaryPath, summary);
  const trace = await latestSummary<TraceSummary>(join(input.traceDir, "results"));
  const mdPath = resultsMdPath(input.benchDir);
  await writeFileAtomic(mdPath, renderResults(summary, trace));
  const output: BenchRunOutput = { date, summary, ran, skipped, summaryPath, resultsMdPath: mdPath };
  if (input.night !== undefined) {
    const purserPath = join(input.night.runsRoot, input.night.night, "bench.json");
    await writeJson(purserPath, purserBench(summary, summaryPath));
    output.purserPath = purserPath;
  }
  await deps.runLog.log({ event: "bench.finished", pass: 0, data: { date, ...summary.headline, ran: ran.length, skipped: skipped.length } });
  return output;
}
