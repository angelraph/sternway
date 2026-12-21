// `sternway once --pr N [--line L] --dry-run [--state DIR]`: trace, expose, pick and resolve for real in a scratch
// clone; no push, no PR, no comment, no Omega receipt, no SonarQube wait. Every write the real crew would make to
// GitHub, SonarQube or Omega goes to a guard that refuses it, so a dry run cannot publish anything by mistake.
// GitHub is read as little as possible (the PR, then one attribution lookup), without a token when none is set; when
// the unauthenticated rate limit is hit, the same facts come from the clone's own history and the summary says so.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitInfo, commitsWithText, countCommits, ensureClone, resolveCommit } from "../adapters/git.js";
import { GitHubReader, createGitHubReadClient, isRateLimitError, prNumberFromSubject, type CommitPull, type GitHubReadClient, type RepoRef } from "../adapters/github.js";
import { resolveTirionCommand, type TirionCommand } from "../adapters/tirion.js";
import { fixFromCommit, readJson, tryResolve } from "../bench/local.js";
import type { CliIo, Command, CommandHandler } from "../cli.js";
import type { SternwayConfig } from "../config.js";
import type { SonarReader } from "../crew/assayer.js";
import { cellIdFor } from "../crew/harbormaster.js";
import { createOmegaClassifier, type ConflictClassifier } from "../crew/pilot.js";
import type { OmegaCli } from "../crew/registrar.js";
import { EXPOSE_FILE, evidencePathFor, type CommandRunner, type ExposeEvidence } from "../crew/surveyor.js";
import { lineRef } from "../crew/tracer.js";
import { createWrightSupervisor } from "../crew/wright.js";
import { CheckpointStore } from "../durability/checkpoint.js";
import { Journal } from "../durability/journal.js";
import { RunLog } from "../durability/runlog.js";
import type { Cell, Fix, LineName, Trace } from "../types.js";
import { runBackportCell, type BackportCellDeps, type BackportCellOutput } from "./backport-cell.js";
import { parseRepoRef, readCrewConfig } from "./night-crew.js";
import { runTraceFix, sourceClonePath } from "./trace-fix.js";

export interface DryRunOptions {
  pr: number;
  line?: LineName | undefined;
  /** Where clones, checkpoints and runs/ go; a new temp folder when absent. Never the repository's state/. */
  stateRoot?: string | undefined;
}

export interface DryRunDeps {
  env: NodeJS.ProcessEnv;
  /** Read-only GitHub; defaults to Octokit, authenticated only when GITHUB_TOKEN is set. */
  client?: GitHubReadClient;
  runner?: CommandRunner;
  /** The Pilot's rule 4; defaults to the Omega classifier on pilot.classifierModel. */
  classifier?: ConflictClassifier;
  /** The Wright's supervisor; Omega allows one per process, so tests running several dry runs pass one. */
  supervisor?: BackportCellDeps["supervisor"];
  now?: () => Date;
  /** Progress lines while the dry run works (the trace can take long). */
  progress?: (line: string) => void;
}

export interface DryRunCell {
  id: Cell["id"];
  line: LineName;
  baseSha: string;
  exposure?: Cell["exposure"];
  /** The Surveyor's rule and matched line. */
  exposeReason?: string;
  pick?: Cell["pick"];
  refusal?: Cell["refusal"];
  outcome: BackportCellOutput["outcome"] | "error";
  step?: string;
  reason?: string;
}

export interface DryRunResult {
  stateRoot: string;
  runDir: string;
  fix: Fix;
  /** Where the fix came from: the GitHub API, or the clone's history after the rate limit was hit. */
  fixFrom: "api" | "git";
  trace: Trace;
  cells: DryRunCell[];
  /** What the summary must say besides the cells: unauthenticated reads, the rate limit, a missing Tirion. */
  notes: string[];
}

export const RATE_LIMIT_NOTE = "GitHub's API rate limit was hit (unauthenticated: 60 requests an hour; set GITHUB_TOKEN for 5000)";

function refuseInDryRun(what: string): () => Promise<never> {
  return () => Promise.reject(new Error(`dry run: ${what} is never done in a dry run`));
}

/** The crew's write paths in a dry run: each one refuses. The workflow stops at verify, so none is reached. */
export const DRY_RUN_GITHUB: BackportCellDeps["github"] = { createOrUpdateDraftPr: refuseInDryRun("opening a pull request") };
export const DRY_RUN_SONAR: SonarReader = {
  waitForAnalysis: refuseInDryRun("waiting for SonarQube"),
  projectStatus: refuseInDryRun("reading the SonarQube gate"),
  issues: refuseInDryRun("reading SonarQube issues"),
};
export const DRY_RUN_OMEGA: OmegaCli = refuseInDryRun("an Omega delegated-work receipt");

interface Context {
  env: NodeJS.ProcessEnv;
  repoRef: RepoRef;
  clone: string;
  config: SternwayConfig;
  reader: GitHubReader;
  notes: string[];
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { status?: unknown }).status === 404;
}

function addNote(ctx: Context, note: string): void {
  if (!ctx.notes.includes(note)) ctx.notes.push(note);
}

/**
 * Runs `read`; on GitHub's rate limit, or a 404 (a fork carries none of its upstream's PRs, so the patient fork has no
 * PR #N even when its main has the commit), notes it and returns `fallback()` instead. Other errors throw.
 */
async function readOrFallback<T>(ctx: Context, what: string, read: () => Promise<T>, fallback: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const { owner, repo } = ctx.repoRef;
    if (isRateLimitError(error)) addNote(ctx, `${RATE_LIMIT_NOTE}; ${what} came from the clone's git history instead`);
    else if (isNotFound(error)) addNote(ctx, `${what} is not on GitHub as ${owner}/${repo}'s (a fork has none of its upstream's PRs); it came from the clone's git history`);
    else throw error;
    return fallback();
  }
}

/** The squash-merged commit of PR #pr on the source line: its subject ends with "(#pr)". */
async function localMergeCommit(ctx: Context, pr: number): Promise<string> {
  const ref = lineRef(ctx.config.source);
  const found = (await commitsWithText(ctx.clone, ref, `(#${pr})`)).find((commit) => prNumberFromSubject(commit.subject) === pr);
  if (found === undefined) throw new Error(`no commit on ${ref} has a subject ending with "(#${pr})"; set GITHUB_TOKEN so the PR can be read`);
  return found.sha;
}

/** The fix as the crew sees it, rebuilt from its commit in the clone; title and body from the PR when it was read. */
type Located = { sha: string; from: "git" } | { sha: string; title: string; body: string; from: "api" };

async function readFix(ctx: Context, pr: number): Promise<{ fix: Fix; from: "api" | "git" }> {
  const located = await readOrFallback<Located>(
    ctx,
    `PR #${pr}`,
    async () => {
      const pull = await ctx.reader.getMergedPull(ctx.repoRef, pr);
      if (pull === undefined) throw new Error(`PR #${pr} is not merged`);
      return { sha: pull.mergeSha, title: pull.title, body: pull.body, from: "api" as const };
    },
    async () => ({ sha: await localMergeCommit(ctx, pr), from: "git" as const }),
  );
  const sha = await tryResolve(ctx.clone, located.sha);
  if (sha === undefined) throw new Error(`the merge commit ${located.sha} of PR #${pr} is not in the clone`);
  const source = lineRef(ctx.config.source);
  if ((await countCommits(ctx.clone, source, sha)) !== 0) throw new Error(`PR #${pr} (${sha}) is not on ${source}; only fixes merged into the source line are backported`);
  const fix = await fixFromCommit(ctx.clone, pr, sha, ctx.config.tests.testGlobs);
  if (located.from === "api") return { fix: { ...fix, title: located.title, body: located.body }, from: "api" };
  return { fix, from: "git" };
}

/** The PR a squash-merged commit names in its subject, as the API would list it. */
export async function pullsFromSubject(clone: string, sha: string): Promise<CommitPull[]> {
  const { subject, date } = await commitInfo(clone, sha);
  const number = prNumberFromSubject(subject);
  return number === undefined ? [] : [{ number, title: subject, mergedAt: date, mergeSha: sha }];
}

/**
 * The Tracer's only GitHub read (who merged the origin commit). The subject's "(#N)" is the fallback on the rate limit,
 * and also when the API knows no PR: on a fork, upstream commits belong to no PR of the fork.
 */
function attributionReader(ctx: Context): { listPullsForCommit: (repo: RepoRef, sha: string) => Promise<CommitPull[]> } {
  return {
    listPullsForCommit: async (repo, sha) => {
      const fromSubject = (): Promise<CommitPull[]> => pullsFromSubject(ctx.clone, sha);
      const pulls = await readOrFallback(ctx, "the origin's PR", () => ctx.reader.listPullsForCommit(repo, sha), fromSubject);
      return pulls.length > 0 ? pulls : fromSubject();
    },
  };
}

/** Tirion when it is installed; otherwise a path that names no file (a conflicted pick then refuses WORKER_NOT_ADMITTED). */
function tirionFor(ctx: Context, stateRoot: string): TirionCommand {
  try {
    return resolveTirionCommand(ctx.env);
  } catch (error) {
    ctx.notes.push(`Tirion was not found (${(error as Error).message}); a conflicted pick ends at resolve`);
    return { command: join(stateRoot, "tirion-not-found"), args: [] };
  }
}

function selectLines(config: SternwayConfig, line: LineName | undefined): LineName[] {
  if (line === undefined) return config.lines;
  if (!config.lines.includes(line)) throw new Error(`--line ${line} is not one of the configured lines (${config.lines.join(", ")})`);
  return [line];
}

async function exposeReason(runDir: string, cell: Cell): Promise<string | undefined> {
  const evidence = await readJson<ExposeEvidence>(evidencePathFor(runDir, cell.id, EXPOSE_FILE));
  return evidence === undefined ? undefined : `${evidence.reason.rule}: ${evidence.reason.match}`;
}

function cellResult(cell: Cell, out: Pick<DryRunCell, "outcome" | "step" | "reason">, reason: string | undefined): DryRunCell {
  return {
    id: cell.id,
    line: cell.line,
    baseSha: cell.baseSha,
    ...(cell.exposure === undefined ? {} : { exposure: cell.exposure }),
    ...(reason === undefined ? {} : { exposeReason: reason }),
    ...(cell.pick === undefined ? {} : { pick: cell.pick }),
    ...(cell.refusal === undefined ? {} : { refusal: cell.refusal }),
    outcome: out.outcome,
    ...(out.step === undefined ? {} : { step: out.step }),
    ...(out.reason === undefined ? {} : { reason: out.reason }),
  };
}

/** Runs the dry run; throws only for a setup problem (no repo, no config, no such fix). */
export async function runDryRun(options: DryRunOptions, deps: DryRunDeps): Promise<DryRunResult> {
  const env = deps.env;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  const now = deps.now ?? (() => new Date());
  const say = deps.progress ?? (() => undefined);
  const stateRoot = options.stateRoot ?? (await mkdtemp(join(tmpdir(), "sternway-dry-run-")));
  const repoRef = parseRepoRef(env.PATIENT_REPO?.trim() ?? "");
  const sourceRepo = env.STERNWAY_SOURCE_REPO?.trim() || `https://github.com/${repoRef.owner}/${repoRef.repo}.git`;
  const notes: string[] = [];
  const token = env.GITHUB_TOKEN?.trim() ?? "";
  if (token === "") notes.push("GITHUB_TOKEN is not set: public reads only, unauthenticated (60 requests an hour); this dry run makes at most two");

  say(`cloning ${sourceRepo} into ${sourceClonePath(stateRoot)}\n`);
  // One scratch clone serves the Tracer (its HEAD) and the cells (their worktrees); they never run at the same time.
  const clone = await ensureClone(sourceRepo, sourceClonePath(stateRoot));
  const config = await readCrewConfig(env, clone);
  const lines = selectLines(config, options.line);
  const ctx: Context = { env, repoRef, clone, config, reader: new GitHubReader(deps.client ?? createGitHubReadClient(token)), notes };
  const runLog = new RunLog(join(stateRoot, "runs"), { now });
  await runLog.processStarted(0, { pid: process.pid, command: "once --dry-run", pr: options.pr, ...(options.line === undefined ? {} : { line: options.line }) });

  const { fix, from } = await readFix(ctx, options.pr);
  say(`fix #${fix.pr} ${fix.mergeSha.slice(0, 12)} "${fix.title}": ${fix.testFiles.length} test file(s); tracing\n`);
  const runner = deps.runner === undefined ? {} : { runner: deps.runner };
  const trace = await runTraceFix({ fix, sourceRepo, stateRoot, config, github: attributionReader(ctx), repo: repoRef, runLog, now, ...runner });

  const cellDeps: Omit<BackportCellDeps, "runLog"> = {
    checkpoints: new CheckpointStore(stateRoot),
    journal: new Journal(stateRoot, now),
    github: DRY_RUN_GITHUB,
    sonar: DRY_RUN_SONAR,
    omega: DRY_RUN_OMEGA,
    supervisor: deps.supervisor ?? createWrightSupervisor(stateRoot),
    tirion: tirionFor(ctx, stateRoot),
    classifier: deps.classifier ?? createOmegaClassifier({ model: config.pilot.classifierModel, env }),
    now,
    ...runner,
  };
  const cells: DryRunCell[] = [];
  for (const line of lines) {
    const cell: Cell = {
      id: cellIdFor(fix.pr, line),
      fix,
      line,
      baseSha: await resolveCommit(clone, lineRef(line)),
      status: "queued",
      evidenceDir: join(runLog.dir, "evidence", cellIdFor(fix.pr, line)),
      updatedAt: now().toISOString(),
    };
    say(`cell ${cell.id} at ${cell.baseSha.slice(0, 12)}\n`);
    try {
      const out = await runBackportCell({ cell, repo: clone, stateRoot, config, repoRef, trace, dryRun: true }, { ...cellDeps, runLog });
      cells.push(cellResult(out.cell, out, await exposeReason(runLog.dir, out.cell)));
    } catch (error) {
      cells.push(cellResult(cell, { outcome: "error", reason: (error as Error).message }, await exposeReason(runLog.dir, cell)));
    }
  }
  return { stateRoot, runDir: runLog.dir, fix, fixFrom: from, trace, cells, notes };
}

// ---------------------------------------------------------------- the summary (pure)

function short(sha: string | undefined): string {
  return sha === undefined ? "?" : sha.slice(0, 12);
}

export function traceSummary(trace: Trace): string {
  const probes = `${trace.probes} bisect probe(s), ${trace.skips} skipped`;
  if (trace.origin === "unknown") return `trace: origin unknown (${trace.reason ?? "no reason recorded"}); ${probes}`;
  const pr = trace.origin.pr === undefined ? "" : ` from PR #${trace.origin.pr}`;
  const introduced = trace.origin.introducedIn === undefined ? "" : `, first released in ${trace.origin.introducedIn}`;
  const ranges = trace.ranges.map((range) => `${range.line} since ${range.introduced}${range.confirmed ? " (confirmed)" : " (not confirmed)"}`);
  return `trace: origin ${short(trace.origin.sha)}${pr}${introduced}; good ${trace.good ?? "?"}, bad ${short(trace.bad)}; ${probes}; ranges: ${ranges.join(", ") || "none"}`;
}

function pickSummary(pick: Cell["pick"]): string {
  if (pick === undefined) return "not reached";
  if (pick.result === "clean") return `clean (${short(pick.sha)})`;
  return `conflict, ${pick.conflictClass ?? "unclassified"} (${(pick.files ?? []).join(", ")}): ${pick.reason ?? ""}`;
}

function withDetail(text: string, detail: string | undefined, open = " (", close = ")"): string {
  return detail === undefined ? text : text + open + detail + close;
}

export function cellSummary(cell: DryRunCell): string {
  const exposure = cell.exposure === undefined ? "not reached" : withDetail(cell.exposure, cell.exposeReason);
  const end = withDetail(cell.step === undefined ? cell.outcome : `${cell.outcome} at ${cell.step}`, cell.reason, ": ", "");
  return [`${cell.id} (${cell.line} at ${short(cell.baseSha)})`, `  exposure: ${exposure}`, `  pick: ${pickSummary(cell.pick)}`, `  end: ${end}`].join("\n");
}

export function dryRunSummary(result: DryRunResult): string {
  const fix = `fix: PR #${result.fix.pr} ${short(result.fix.mergeSha)} "${result.fix.title}" (read from ${result.fixFrom === "api" ? "the GitHub API" : "git history"}); test files: ${result.fix.testFiles.join(", ") || "none"}`;
  const lines = [`sternway once --dry-run: nothing was pushed, no PR, comment or Omega receipt was made`, fix, traceSummary(result.trace), ...result.cells.map(cellSummary)];
  for (const note of result.notes) lines.push(`note: ${note}`);
  lines.push(`state: ${result.stateRoot}`, `logs: ${join(result.runDir, "night.jsonl")}`, "");
  return lines.join("\n");
}

// ---------------------------------------------------------------- the CLI handler

export interface DryRunCommandDeps extends Partial<DryRunDeps> {
  io: CliIo;
}

/** `sternway once ... --dry-run`: prints the summary; exit 0 once the dry run finished, 1 on a setup error. */
export function createDryRunHandler(deps: DryRunCommandDeps): CommandHandler {
  return async (command: Command) => {
    const io = deps.io;
    try {
      if (command.kind !== "once" || command.dryRun !== true) throw new Error(`not a dry run: ${command.kind}`);
      const result = await runDryRun(
        { pr: command.pr, line: command.line, stateRoot: command.state },
        { ...deps, env: deps.env ?? process.env, progress: deps.progress ?? io.err },
      );
      io.out(dryRunSummary(result));
      return 0;
    } catch (error) {
      io.err(`sternway once --dry-run: ${(error as Error).message}\n`);
      return 1;
    }
  };
}
