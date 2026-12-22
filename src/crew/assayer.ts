// Assayer: proves red->green, runs the suite, pushes the branch, reads the Sonar gate (SPEC sections 4, 5 step 5
// `verify` and 9). No model. Every sub-step writes its result to the cell checkpoint before the next one, keyed by
// the branch head: a resumed verify of the same head never re-runs a stored step, pushes twice or waits again.
import { readFile } from "node:fs/promises";
import { checkoutBranch, checkoutDetached, checkoutFiles, commitInfo, currentBranch, push, resolveCommit, resolveTree, restoreWorktree, type PushResult } from "../adapters/git.js";
import type { GitHubAdapter, RepoRef } from "../adapters/github.js";
import { SonarRefusedError, type SonarClient, type SonarIssue, type SonarTarget } from "../adapters/sonarcloud.js";
import type { SternwayConfig } from "../config.js";
import type { CheckpointStore } from "../durability/checkpoint.js";
import { writeFileAtomic } from "../durability/fsutil.js";
import type { Journal } from "../durability/journal.js";
import type { RunLog } from "../durability/runlog.js";
import { cellBranch } from "../policy/branch-guard.js";
import type { Cell, CellStatus, Exposure, RefusalCode, SonarGate, SonarIssueRecord, TestFailure, TestVerdict, Trace, VerifyRecord } from "../types.js";
import { DEFAULT_SONAR_URL, buildPrBody, prTitle, readAdvisory, sonarViewUrl } from "./registrar.js";
import { SETUP_TAIL_LINES, ensureDependencies, type SetupLogger, type SetupResult } from "./setup.js";
import {
  EXPOSE_FILE,
  SETUP_FAILED_RULE,
  evidencePathFor,
  runFixTestsWithSetup,
  runShellCommand,
  tailLines,
  testFileOrigins,
  testRunEvidence,
  type Classification,
  type CommandRunner,
  type ExposeEvidence,
  type FixTestRun,
} from "./surveyor.js";
import type { SonarFailures } from "./wright.js";

export type { TestVerdict } from "../types.js";

export const VERIFY_FILE = "verify.json";
/** A head with the base's tree: what Tirion said about it, kept as the explanation (no push, no PR). */
export const NO_CHANGE_FILE = "no-change.json";
/** A failed dependency setup during verify: the SetupResult with its last lines. */
export const SETUP_FILE = "setup.json";
/** Wright attempts after which a failed verify refuses instead of sending the cell back. */
export const MAX_WRIGHT_ATTEMPTS = 2;

/** The read-only part of the Sonar client the Assayer uses. */
export type SonarReader = Pick<SonarClient, "waitForAnalysis" | "projectStatus" | "issues">;

export interface AssayerInput {
  /** A cell whose branch sternway/<cellId> has the clean pick or the Wright's resolved commit. */
  cell: Cell;
  worktreePath: string;
  /** runs/<night>: verify.json goes to <runDir>/evidence/<cellId>/, the Surveyor's expose.json is read there. */
  runDir: string;
  /** The tests of the cell's line (lineOverrides already merged). */
  config: { tests: SternwayConfig["tests"]; sonar: SternwayConfig["sonar"]; upstream?: SternwayConfig["upstream"] };
  /** The draft PR of this branch, when one exists: the gate is then read for the PR. */
  pullRequest?: number;
  remote?: string;
  /** The patient repo: where the draft PR is opened when sonar.gateOn is "pull_request". */
  repo: RepoRef;
  /** The fix's trace and the SonarQube host, for the early PR body (the Registrar builds the final one the same way). */
  trace?: Trace;
  sonarBaseUrl?: string;
  /**
   * false in a BackportBench replay: red->green and the suite only; the branch is not pushed and no Sonar gate is
   * read (the bench reads it itself, only when bench.sonar is enabled). Default true.
   */
  publish?: boolean;
}

export interface AssayerDeps {
  checkpoints: CheckpointStore;
  journal: Journal;
  runLog: RunLog;
  sonar: SonarReader;
  /** Opens the early draft PR (gateOn "pull_request"); the adapter refuses any head outside sternway/*. */
  github: Pick<GitHubAdapter, "createOrUpdateDraftPr">;
  runner?: CommandRunner;
  /** Logs each dependency setup (test.setup). */
  setupLog?: SetupLogger;
  pass?: number;
  now?: () => Date;
}

export interface AssayerOutput {
  /** passed: the Registrar is next. retry: back to the Wright. waiting: try again next pass. */
  result: "passed" | "retry" | "refused" | "waiting";
  cell: Cell;
  headSha: string;
  tests?: TestVerdict;
  sonar?: SonarGate;
  next?: "Registrar" | "Wright";
  /** What this call did with the branch; absent when the push was already recorded. */
  push?: PushResult;
  retry?: true;
  /** Exactly what the Wright's task file takes on the retry. */
  sonarFeedback?: SonarFailures;
  waiting?: true;
  reason?: string;
  refusal?: { code: RefusalCode; detail: string };
}

/** Which version of a test file the green run used. The fix's own test runs on the head, as expose put it on the base. */
export interface TestFileVersion {
  path: string;
  version: "fix_merge";
  sha: string;
}

/** no-change.json: why a cell ended NO_CHANGE. `message` is Tirion's commit message, the explanation of the empty head. */
export interface NoChangeEvidence {
  cellId: string;
  line: string;
  baseSha: string;
  headSha: string;
  tree: string;
  subject: string;
  message: string;
  at: string;
}

/** verify.json: the green run on the head in the shape of expose.json, plus the red run and the suite. */
export interface VerifyEvidence extends ExposeEvidence {
  headSha: string;
  tests: TestVerdict;
  /** The version of each test file the green run ran: the fix's, from its merge commit. */
  testVersions: TestFileVersion[];
  red: {
    /** "expose": the Surveyor's evidence for this base SHA was reused; "run": the Assayer ran it. */
    source: "expose" | "run";
    evidencePath?: string;
    command: string;
    exitCode: number | null;
    timedOut: boolean;
    classification: Exposure;
    reason: Classification;
    outputTail: string[];
  };
  suite?: { command: string; exitCode: number | null; timedOut: boolean; durationMs: number; passed: boolean; outputTail: string[] };
}

// ---------------------------------------------------------------- helpers (pure)

/** The analysis the gate is read for: the PR when one exists, otherwise the cell's branch. */
export function sonarTargetFor(cell: Cell, pullRequest?: number): SonarTarget {
  return pullRequest === undefined ? { branch: cellBranch(cell) } : { pullRequest: String(pullRequest) };
}

/** The gate of a head SHA, or why there is none yet (no analysis, or a gate without a result). */
export type GateRead = { kind: "gate"; gate: SonarGate } | { kind: "waiting"; reason: string };

/**
 * The Assayer's wait: until SonarQube has analysed `head`, then the gate and open issues of `target`. A missing or
 * unfinished analysis is "waiting" with the reason; a refused (non-allowlisted) call still throws.
 */
export async function readSonarGate(sonar: SonarReader, config: SternwayConfig["sonar"], head: string, target: SonarTarget): Promise<GateRead> {
  const { projectKey, analysisTimeoutSec, pollSec } = config;
  try {
    await sonar.waitForAnalysis(projectKey, head, target, analysisTimeoutSec, pollSec);
    const status = await sonar.projectStatus(projectKey, target);
    if (status.status !== "OK" && status.status !== "ERROR") return { kind: "waiting", reason: `the quality gate of ${head} has no result (status ${status.status})` };
    const issues = await sonar.issues(projectKey, target);
    return { kind: "gate", gate: { status: status.status, conditions: failedConditions(status.conditions), analysedSha: head, target, issues: issues.map(issueRecord) } };
  } catch (error) {
    if (error instanceof SonarRefusedError) throw error;
    return { kind: "waiting", reason: `SonarQube has no result for ${head} yet: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function failedConditions(conditions: readonly unknown[]): unknown[] {
  return conditions.filter((condition) => typeof condition === "object" && condition !== null && (condition as { status?: unknown }).status === "ERROR");
}

/** The repository path of a Sonar component key (`<projectKey>:<path>`). */
function componentPath(component: string): string {
  const colon = component.indexOf(":");
  return colon === -1 ? component : component.slice(colon + 1);
}

export function issueRecord(issue: SonarIssue): SonarIssueRecord {
  const record: SonarIssueRecord = { key: issue.key, rule: issue.rule, component: issue.component, file: componentPath(issue.component), message: issue.message };
  if (issue.severity !== undefined) record.severity = issue.severity;
  if (issue.line !== undefined) record.line = issue.line;
  return record;
}

/** The Wright's retry input for a failed gate: failed conditions, issue keys and messages. */
export function gateFeedback(gate: SonarGate): SonarFailures {
  return {
    conditions: gate.conditions,
    issues: (gate.issues ?? []).map(({ key, rule, message, component, severity, line }) => {
      const issue: SonarIssue = { key, rule, message, component };
      if (severity !== undefined) issue.severity = severity;
      if (line !== undefined) issue.line = line;
      return issue;
    }),
  };
}

function testFailure(verdict: TestFailure["verdict"], run: Pick<FixTestRun, "command" | "result">): TestFailure {
  return { verdict, command: run.command, exitCode: run.result.exitCode, timedOut: run.result.timedOut, outputTail: tailLines(run.result.output) };
}

function passed(run: Pick<FixTestRun, "result">): boolean {
  return run.result.exitCode === 0 && !run.result.timedOut;
}

async function readExpose(path: string): Promise<ExposeEvidence | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as ExposeEvidence;
  } catch {
    return undefined;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

// ---------------------------------------------------------------- the step

interface Context {
  input: AssayerInput;
  wt: string;
  branch: string;
  head: string;
  base: string;
  runner: CommandRunner;
  setupLog: SetupLogger | undefined;
  now: () => Date;
}

function testRunOptions(ctx: Context): { runner: CommandRunner; log: SetupLogger | undefined } {
  return { runner: ctx.runner, log: ctx.setupLog };
}

/** A setup that failed before a run, or undefined. */
function failedSetup(run: Pick<FixTestRun, "reason" | "setup">): SetupResult | undefined {
  return run.reason.rule === SETUP_FAILED_RULE ? run.setup : undefined;
}

/**
 * The red run: the Surveyor's stored exposure for this base SHA when present; otherwise the fix's test files
 * from the merge on the line's base SHA, with the worktree put back on the branch head afterwards.
 */
async function redRun(ctx: Context): Promise<{ red: VerifyEvidence["red"]; setup?: SetupResult | undefined }> {
  const { cell } = ctx.input;
  const exposePath = evidencePathFor(ctx.input.runDir, cell.id, EXPOSE_FILE);
  const stored = await readExpose(exposePath);
  if (stored?.baseSha === ctx.base && stored.fixMergeSha === cell.fix.mergeSha) {
    const { command, exitCode, timedOut, classification, reason, outputTail } = stored;
    return { red: { source: "expose", evidencePath: exposePath, command, exitCode, timedOut, classification, reason, outputTail } };
  }
  try {
    await checkoutDetached(ctx.wt, ctx.base);
    await checkoutFiles(ctx.wt, cell.fix.mergeSha, cell.fix.testFiles);
    const run = await runFixTestsWithSetup(ctx.wt, cell.fix.testFiles, ctx.input.config.tests, testRunOptions(ctx));
    const { exitCode, timedOut } = run.result;
    const red: VerifyEvidence["red"] = { source: "run", command: run.command, exitCode, timedOut, classification: run.reason.exposure, reason: run.reason, outputTail: tailLines(run.result.output) };
    return { red, setup: failedSetup(run) };
  } finally {
    await restoreWorktree(ctx.wt, ctx.base);
    await checkoutBranch(ctx.wt, ctx.branch);
  }
}

/**
 * The green run: the fix's test files at the fix's version (from its merge commit) on top of the branch head, the way
 * expose puts them on the base. A line that already handles the bug passes on its own copy, so the line's copy proves nothing.
 */
async function greenRun(ctx: Context): Promise<{ run: FixTestRun; evidence: ExposeEvidence; versions: TestFileVersion[] }> {
  const { cell } = ctx.input;
  try {
    const origins = await testFileOrigins(ctx.wt, cell.fix.testFiles);
    await checkoutFiles(ctx.wt, cell.fix.mergeSha, cell.fix.testFiles);
    const versions = cell.fix.testFiles.map((path): TestFileVersion => ({ path, version: "fix_merge", sha: cell.fix.mergeSha }));
    const run = await runFixTestsWithSetup(ctx.wt, cell.fix.testFiles, ctx.input.config.tests, testRunOptions(ctx));
    return { run, evidence: testRunEvidence(cell, ctx.base, origins, run, ctx.now()), versions };
  } finally {
    await restoreWorktree(ctx.wt, ctx.head);
  }
}

/** The line's suite on the head, after the dependency setup; a failed setup returns it instead of a run. */
async function suiteRun(ctx: Context): Promise<{ run: Pick<FixTestRun, "command" | "result"> } | { setup: SetupResult }> {
  const { tests } = ctx.input.config;
  try {
    const setup = await ensureDependencies(ctx.wt, tests, testRunOptions(ctx));
    if (setup?.ok === false) return { setup };
    return { run: { command: tests.suite, result: await ctx.runner(tests.suite, { cwd: ctx.wt, timeoutMs: tests.timeoutSec * 1000 }) } };
  } finally {
    await restoreWorktree(ctx.wt, ctx.head);
  }
}

/** Runs the `verify` step for one cell. */
export async function runAssayer(input: AssayerInput, deps: AssayerDeps): Promise<AssayerOutput> {
  const now = deps.now ?? (() => new Date());
  const pass = deps.pass ?? 0;
  const wt = input.worktreePath;
  const branch = cellBranch(input.cell);
  const stored = await deps.checkpoints.load(input.cell.id);
  let cell: Cell = { ...input.cell, ...(stored?.cell.verify === undefined ? {} : { verify: stored.cell.verify }), ...(stored?.cell.pr === undefined ? {} : { pr: stored.cell.pr }) };
  let lastDoneStep = stored?.lastDoneStep ?? "resolve";

  // Leftovers of an interrupted run (a red run stops detached at the base) are discarded first.
  await restoreWorktree(wt, "HEAD");
  if ((await currentBranch(wt)) !== branch) await checkoutBranch(wt, branch);
  const head = await resolveCommit(wt, "HEAD");
  const expected = cell.wright?.commitSha ?? cell.pick?.sha;
  if (expected !== undefined && expected !== head) throw new Error(`${branch} is at ${head}, not at the commit to verify ${expected}`);

  const ctx: Context = { input, wt, branch, head, base: await resolveCommit(wt, cell.baseSha), runner: deps.runner ?? runShellCommand, setupLog: deps.setupLog, now };
  let record: VerifyRecord = cell.verify?.headSha === head ? cell.verify : { headSha: head, redBefore: false, greenAfter: false, suitePassed: false };

  const save = async (): Promise<void> => {
    cell = { ...cell, verify: record, updatedAt: now().toISOString() };
    await deps.checkpoints.save({ cell, lastDoneStep, savedAt: cell.updatedAt });
  };
  const log = (event: string, data: Record<string, unknown>) =>
    deps.runLog.log({ event: event === "assayer.wait" || event === "pr.opened" ? event : `step.${event}`, pass, cell: cell.id, agent: "Assayer", step: "verify", data: { headSha: head, ...data } });
  const output = (result: AssayerOutput["result"], extra: Partial<AssayerOutput> = {}): AssayerOutput => {
    const out: AssayerOutput = { result, cell, headSha: head, ...extra };
    if (record.tests !== undefined) out.tests = record.tests;
    if (record.sonar !== undefined) out.sonar = record.sonar;
    return out;
  };
  const refuse = async (code: RefusalCode, detail: string, data: Record<string, unknown> = {}, status: CellStatus = "refused"): Promise<AssayerOutput> => {
    const refusal = { code, detail };
    cell = { ...cell, status, refusal };
    await save();
    await log("refused", { code, detail, ...data });
    return output("refused", { refusal });
  };
  /** A failed verify: one more Wright attempt when allowed, otherwise the refusal. */
  const fail = async (feedback: SonarFailures, code: RefusalCode, detail: string): Promise<AssayerOutput> => {
    const attempts = cell.wright?.attempts ?? 0;
    if (cell.pick?.result === "conflict" && attempts < MAX_WRIGHT_ATTEMPTS) {
      await log("retry", { attempts, tests: record.tests, gate: record.sonar?.status });
      return output("retry", { retry: true, sonarFeedback: feedback, next: "Wright" });
    }
    const why = cell.pick?.result === "conflict" ? `after ${attempts} Wright attempts` : "on a clean pick, which the Wright cannot rework";
    return refuse(code, `${detail} ${why}`, { attempts });
  };
  /** A failed dependency setup proves nothing either way: EXPOSURE_UNKNOWN, its last lines in setup.json. */
  const setupRefusal = async (setup: SetupResult, before: string): Promise<AssayerOutput> => {
    const path = evidencePathFor(input.runDir, cell.id, SETUP_FILE);
    await writeJson(path, setup);
    const exit = setup.timedOut ? "timed out" : `exit ${String(setup.exitCode)}`;
    const detail = `tests.setup \`${setup.command}\` failed before the ${before} (${exit}); its last ${SETUP_TAIL_LINES} lines are in ${path}`;
    return refuse("EXPOSURE_UNKNOWN", detail, { setup: path });
  };

  /**
   * The draft PR of the branch, through the journal like the push. A kill between intent and done leaves no PR
   * behind the next call cannot find: the adapter looks the head up first and updates what it finds.
   */
  const openDraftPr = async (): Promise<{ number: number; url: string; action: string }> => {
    const key = `assayer.pr:${cell.id}`;
    await deps.journal.recordIntent(key, "assayer.pr", { cell: cell.id, branch, base: cell.line, sha: head });
    const advisory = await readAdvisory(input.runDir, cell.fix.pr);
    const body = buildPrBody({
      cell,
      repo: input.repo,
      upstream: input.config.upstream,
      exposeEvidencePath: evidencePathFor(input.runDir, cell.id, EXPOSE_FILE),
      sonarUrl: sonarViewUrl(input.config.sonar.projectKey, undefined, input.sonarBaseUrl ?? DEFAULT_SONAR_URL),
      ...(input.trace === undefined ? {} : { trace: input.trace }),
      ...(advisory === undefined ? {} : { advisory }),
    });
    const pr = await deps.github.createOrUpdateDraftPr(input.repo, { head: branch, base: cell.line, title: prTitle(cell), body }, `registrar:${cell.id}`);
    await deps.journal.recordDone(key, { number: pr.number, url: pr.url, action: pr.action });
    return pr;
  };

  // 0. an empty head is no backport: the same tree as the base means the line already handles the bug (needs a person)
  const tree = await resolveTree(wt, head);
  if (tree === (await resolveTree(wt, ctx.base))) {
    const info = await commitInfo(wt, head);
    const message = [info.subject, info.body].filter((part) => part !== "").join("\n\n");
    const path = evidencePathFor(input.runDir, cell.id, NO_CHANGE_FILE);
    const evidence: NoChangeEvidence = { cellId: cell.id, line: cell.line, baseSha: ctx.base, headSha: head, tree, subject: info.subject, message, at: now().toISOString() };
    await writeJson(path, evidence);
    const said = info.subject === "" ? "" : ` Tirion said: ${info.subject}`;
    return refuse("NO_CHANGE", `${branch} has the same tree as ${cell.line} at ${ctx.base}: Tirion found the line already handles this and made no change; a person should confirm.${said} Its message is in ${path}`, { evidence: path, tree }, "needs_human");
  }

  // 1. red -> green
  if (record.tests === undefined) {
    const { red, setup } = await redRun(ctx);
    if (setup !== undefined) return setupRefusal(setup, `red run at ${ctx.base}`);
    const redBefore = red.classification === "affected";
    if (!redBefore) {
      return refuse("EXPOSURE_UNKNOWN", `the fix's test did not fail on ${cell.line} at ${ctx.base} (${red.reason.rule}: ${red.reason.match}); red->green cannot be proven`);
    }
    const green = await greenRun(ctx);
    const greenSetup = failedSetup(green.run);
    if (greenSetup !== undefined) return setupRefusal(greenSetup, `green run on ${head}`);
    const greenAfter = passed(green.run);
    const tests: TestVerdict = greenAfter ? "red_to_green" : "still_red";
    const evidencePath = evidencePathFor(input.runDir, cell.id, VERIFY_FILE);
    const evidence: VerifyEvidence = { ...green.evidence, headSha: head, tests, testVersions: green.versions, red };
    await writeJson(evidencePath, evidence);
    record = { ...record, redBefore, greenAfter, tests, evidencePath };
    if (!greenAfter) record.failure = testFailure("still_red", green.run);
    await save();
    await log("tests", { tests, red: red.source, greenExit: green.run.result.exitCode, evidence: evidencePath });
  }

  // 2. the line's suite
  if (record.tests === "red_to_green" && record.suite === undefined) {
    const suiteOut = await suiteRun(ctx);
    if ("setup" in suiteOut) return setupRefusal(suiteOut.setup, `suite on ${head}`);
    const suite = suiteOut.run;
    const ok = passed(suite);
    const evidencePath = record.evidencePath ?? evidencePathFor(input.runDir, cell.id, VERIFY_FILE);
    const evidence = JSON.parse(await readFile(evidencePath, "utf8")) as VerifyEvidence;
    const { exitCode, timedOut, durationMs } = suite.result;
    evidence.suite = { command: suite.command, exitCode, timedOut, durationMs, passed: ok, outputTail: tailLines(suite.result.output) };
    if (!ok) evidence.tests = "broke_suite";
    await writeJson(evidencePath, evidence);
    record = { ...record, suite: ok ? "passed" : "failed", suitePassed: ok };
    if (!ok) record = { ...record, tests: "broke_suite", failure: testFailure("broke_suite", suite) };
    await save();
    await log("suite", { passed: ok, exit: exitCode, timedOut });
  }

  if (record.tests !== "red_to_green") {
    const failure = record.failure;
    const feedback: SonarFailures = { conditions: [], issues: [], ...(failure === undefined ? {} : { tests: failure }) };
    const exit = failure?.timedOut === true ? "timed out" : `exit ${String(failure?.exitCode)}`;
    if (record.tests === "broke_suite") {
      return fail(feedback, "SUITE_BROKEN", `the suite \`${failure?.command ?? ""}\` failed on ${head} (${exit}); its last lines are in ${record.evidencePath ?? VERIFY_FILE}`);
    }
    return fail(feedback, "GATE_FAILED_TWICE", `the fix's tests still fail on ${head} (${exit})`);
  }

  if (input.publish === false) {
    lastDoneStep = "verify";
    await save();
    await log("done", { tests: record.tests, gate: "not_checked", replay: true, evidence: record.evidencePath });
    return output("passed", { next: "Registrar" });
  }

  // 3. push, through the journal; push() itself skips when the remote already has the head
  let pushed: PushResult | undefined;
  if (record.pushed !== true) {
    const key = `assayer.push:${cell.id}:${head}`;
    if (!(await deps.journal.isDone(key))) {
      await deps.journal.recordIntent(key, "git-push", { cell: cell.id, branch, sha: head });
      pushed = await push(wt, branch, input.remote);
      await deps.journal.recordDone(key, { result: pushed });
      await log("pushed", { branch, result: pushed });
    }
    record = { ...record, pushed: true };
    await save();
  }

  // 4. the Sonar gate of the head SHA; a stored result for it means no new wait
  let gate = record.sonar?.analysedSha === head ? record.sonar : undefined;
  if (gate === undefined) {
    // The free plan has no branch results: the draft PR is opened first, only now that red->green, the suite and the push are done.
    if (input.config.sonar.gateOn === "pull_request" && cell.pr === undefined && input.pullRequest === undefined) {
      const opened = await openDraftPr();
      cell = { ...cell, pr: { number: opened.number, url: opened.url, draft: true, early: true } };
      await save();
      await log("pr.opened", { number: opened.number, url: opened.url, action: opened.action });
    }
    const target = sonarTargetFor(cell, input.pullRequest ?? cell.pr?.number);
    const read = await readSonarGate(deps.sonar, input.config.sonar, head, target);
    if (read.kind === "waiting") {
      await log("assayer.wait", { reason: read.reason, target });
      return output("waiting", { waiting: true, reason: read.reason, ...(pushed === undefined ? {} : { push: pushed }) });
    }
    gate = read.gate;
    record = { ...record, sonar: gate };
    await save();
    await log("gate", { status: gate.status, target, failedConditions: gate.conditions.length, issues: gate.issues?.length ?? 0 });
  }

  // 5. decide
  const extra = pushed === undefined ? {} : { push: pushed };
  if (gate.status === "ERROR") {
    const result = await fail(gateFeedback(gate), "GATE_FAILED_TWICE", `the SonarQube quality gate failed on ${head} (${gate.conditions.length} failed conditions, ${gate.issues?.length ?? 0} open issues)`);
    return { ...result, ...extra };
  }
  lastDoneStep = "verify";
  await save();
  await log("done", { tests: record.tests, gate: gate.status, evidence: record.evidencePath });
  return output("passed", { next: "Registrar", ...extra });
}
