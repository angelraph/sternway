// Wright: resolves a conflicted pick through Tirion, supervised by Omega (SPEC sections 4 and 5, step 4 `resolve`;
// cookbook 52/53). The only code writer. Crash-safe: Tirion's session id is checkpointed as soon as it is known,
// a stored id resumes with --resume, and a commit carrying `Sternway-Cell: <cellId>` means the step is done.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FileSubagentSessionStore, SubagentSupervisor } from "@future-agi/omega-core";
import { commitPatch, diffNumstat, excludeLocally, findCommitWithMessage, readFileAt, resolveCommit, restoreWorktree } from "../adapters/git.js";
import type { SonarIssue } from "../adapters/sonarcloud.js";
import { runTirion, type TirionCommand, type TirionResult, type TirionSupervision } from "../adapters/tirion.js";
import { resolveGitIdentity } from "../adapters/git-identity.js";
import type { SternwayConfig } from "../config.js";
import type { CheckpointStore } from "../durability/checkpoint.js";
import type { Journal } from "../durability/journal.js";
import type { RunLog } from "../durability/runlog.js";
import { allowedPathsFor, checkBudget, churn, maxChurn, parseNumstat, type AllowedPaths } from "../policy/budget.js";
import type { Cell, RefusalCode, TestFailure } from "../types.js";
import { isAdmitted, loadAdmission } from "./admission.js";
import { CONFLICT_FILE, STERNWAY_DIR } from "./pilot.js";

export const TASK_FILE = `${STERNWAY_DIR}/task.md`;
/** The refusal detail when Tirion is not admitted; `sternway night` and `once` print the same words. */
export const WORKER_NOT_ADMITTED_DETAIL = "Tirion is not admitted as an Omega code worker; run `sternway admit` until its kit status is passed";
export const RESULT_FILE = `${STERNWAY_DIR}/tirion-result.json`;
export const SUBAGENT_STORE_FILE = "subagents.json";
export const SUPERVISOR_ID = "sternway";
/** Safe retries after exit 75. */
export const MAX_RETRY_75 = 2;
/** Retries after exit 1 before refusing. */
export const MAX_RETRY_FAILED = 1;

/**
 * What the failed verify attaches to the retry: the failed Sonar conditions and issues, or, when the
 * fix's tests stayed red or the suite broke, that run (`tests`, with empty conditions and issues).
 */
export interface SonarFailures {
  conditions: unknown[];
  issues: SonarIssue[];
  tests?: TestFailure;
}

export interface WrightInput {
  cell: Cell;
  worktreePath: string;
  stateRoot: string;
  /** `git.identity` is the author and committer of Tirion's commit (see resolveGitIdentity). */
  config: { budget: SternwayConfig["budget"]; wright: SternwayConfig["wright"]; git?: SternwayConfig["git"] | undefined };
  /** Failing Sonar conditions and issues from the previous verify, on the single retry. */
  sonarFailures?: SonarFailures;
}

export interface WrightDeps {
  supervisor: SubagentSupervisor;
  tirion: TirionCommand;
  checkpoints: CheckpointStore;
  runLog: RunLog;
  journal?: Journal;
  pass?: number;
  now?: () => Date;
  /** Grace on top of --timeout before the sandbox stops Tirion. */
  killGraceMs?: number;
  sandbox?: TirionSupervision["sandbox"];
  /** Where a usage error is reported loudly; defaults to stderr. */
  alarm?: (text: string) => void;
}

export interface WrightOutput {
  /** resolved: a commit with the trailer passed the budget. clean: nothing to resolve. refused: see refusal. */
  result: "resolved" | "clean" | "refused";
  cell: Cell;
  commitSha?: string;
  tirionSessionId?: string;
  tirionCostUsd?: number;
  exitCode?: number;
  /** True when the resolved commit already existed and Tirion was not run. */
  reused?: boolean;
  refusal?: { code: RefusalCode; detail: string };
}

/** The supervisor Wright runs Tirion under: sessions in <stateRoot>/subagents.json, supervisor id "sternway". */
export function createWrightSupervisor(stateRoot: string): SubagentSupervisor {
  return new SubagentSupervisor({ store: new FileSubagentSessionStore(join(stateRoot, SUBAGENT_STORE_FILE)), supervisorId: SUPERVISOR_ID });
}

export function cellTrailer(cellId: string): string {
  return `Sternway-Cell: ${cellId}`;
}

// ---------------------------------------------------------------- the task file (pure)

export interface TaskFileInput {
  cell: Cell;
  /** The original fix's patch. */
  diff: string;
  /** .sternway/conflict.json as the Pilot wrote it (target file copies are listed separately). */
  conflict: unknown;
  /** The target line's version of each allowed exact path; "absent" when the line has no such file. */
  targetFiles: Record<string, string | "absent">;
  allowed: AllowedPaths;
  maxDiffRatio: number;
  sonar?: SonarFailures;
}

/** Longest block of any one kind put in the task; Tirion can read the worktree for the rest. */
const MAX_SECTION_CHARS = 60_000;

function fenced(text: string, language = ""): string {
  const body = text.length > MAX_SECTION_CHARS ? `${text.slice(0, MAX_SECTION_CHARS)}\n… (truncated; read the file itself)` : text;
  return [`~~~~${language}`, body.endsWith("\n") ? body.slice(0, -1) : body, "~~~~"].join("\n");
}

function conflictWithoutCopies(conflict: unknown): unknown {
  if (typeof conflict !== "object" || conflict === null || Array.isArray(conflict)) return conflict;
  return Object.fromEntries(Object.entries(conflict).filter(([key]) => key !== "targetFiles"));
}

export function buildTaskFile(input: TaskFileInput): string {
  const { cell } = input;
  const fixChurn = churn(cell.fix);
  const limit = maxChurn(cell.fix, input.maxDiffRatio);
  const trailer = cellTrailer(cell.id);
  const lines: string[] = [
    `# Sternway backport ${cell.id}: PR #${cell.fix.pr} onto ${cell.line}`,
    "",
    `You are resolving the cherry-pick of a merged fix onto the release line \`${cell.line}\` in this worktree`,
    `(branch \`sternway/${cell.id}\`, currently at the line's base \`${cell.baseSha}\`). The pick conflicted; the Pilot`,
    `classified it as **${cell.pick?.conflictClass ?? "unknown"}**${cell.pick?.reason === undefined ? "" : `: ${cell.pick.reason}`}.`,
    "",
    "## What to do",
    "",
    "1. Make the smallest change that keeps the fix's intent on this line. Adapt it to the line's code; do not port unrelated changes.",
    "2. Keep the fix's test (its test files are in the allowed paths) and make it pass on this line.",
    "3. Never edit a path outside the allowed paths below, not even to fix a test elsewhere.",
    `4. Stay within the diff budget: at most **${limit}** changed lines (additions + deletions) in total, ${input.maxDiffRatio}× the fix's ${fixChurn}.`,
    "5. Commit your change on the current branch with exactly this trailer line in the message (after a blank line):",
    "",
    `   ${trailer}`,
    "",
    "Sternway checks the budget and the paths after you finish; a change that breaks either is thrown away and the backport is refused.",
    "",
    "## Allowed paths",
    "",
    ...input.allowed.files.map((file) => `- \`${file}\``),
    ...input.allowed.globs.map((glob) => `- \`${glob}\` (glob)`),
    "",
  ];
  if (input.sonar?.tests !== undefined) {
    const failed = input.sonar.tests;
    const what = failed.verdict === "still_red" ? "the fix's tests still fail on this branch" : "the line's test suite fails on this branch";
    lines.push(
      `## Retry: ${what}`,
      "",
      "Your previous resolution is committed on this branch. Make the run below pass with another commit carrying the same trailer.",
      "",
      `Command: \`${failed.command}\` (${failed.timedOut ? "timed out" : `exit ${String(failed.exitCode)}`}). Last lines of its output:`,
      "",
      fenced(failed.outputTail.join("\n")),
      "",
    );
  } else if (input.sonar !== undefined) {
    lines.push(
      "## Retry: the SonarQube quality gate failed",
      "",
      "Your previous resolution is committed on this branch. Fix the failing conditions and issues below with another commit carrying the same trailer.",
      "",
      "### Failing conditions",
      "",
      fenced(JSON.stringify(input.sonar.conditions, null, 2), "json"),
      "",
      "### Issues",
      "",
      ...(input.sonar.issues.length === 0 ? ["(none listed)"] : input.sonar.issues.map((issue) => `- \`${issue.key}\` ${issue.rule} in \`${issue.component}${issue.line === undefined ? "" : `:${issue.line}`}\`: ${issue.message}`)),
      "",
    );
  }
  lines.push(
    "## The original pull request",
    "",
    `### ${cell.fix.title}`,
    "",
    cell.fix.body.trim() === "" ? "(no description)" : cell.fix.body.trim(),
    "",
    `### Its diff (merge ${cell.fix.mergeSha})`,
    "",
    fenced(input.diff, "diff"),
    "",
    `## The conflict (\`${CONFLICT_FILE}\`)`,
    "",
    fenced(JSON.stringify(conflictWithoutCopies(input.conflict), null, 2), "json"),
    "",
    `## The files on \`${cell.line}\` at the base`,
    "",
  );
  for (const [file, content] of Object.entries(input.targetFiles)) {
    lines.push(`### \`${file}\``, "", content === "absent" ? "(absent on this line)" : fenced(content), "");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- the step

function withWright(cell: Cell, patch: Partial<NonNullable<Cell["wright"]>>): Cell {
  return { ...cell, wright: { attempts: 0, ...cell.wright, ...patch } };
}

function addCost(previous: number | undefined, run: number | undefined): number | undefined {
  if (run === undefined) return previous;
  return (previous ?? 0) + run;
}

async function readConflict(worktree: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(worktree, CONFLICT_FILE), "utf8")) as unknown;
  } catch {
    return "(no conflict report)";
  }
}

async function writeTaskFile(input: WrightInput, base: string, allowed: AllowedPaths): Promise<string> {
  const wt = input.worktreePath;
  await mkdir(join(wt, STERNWAY_DIR), { recursive: true });
  await excludeLocally(wt, `/${STERNWAY_DIR}/`);
  const targetFiles: Record<string, string | "absent"> = {};
  for (const file of allowed.files) targetFiles[file] = (await readFileAt(wt, base, file)) ?? "absent";
  const text = buildTaskFile({
    cell: input.cell,
    diff: await commitPatch(wt, input.cell.fix.mergeSha),
    conflict: await readConflict(wt),
    targetFiles,
    allowed,
    maxDiffRatio: input.config.budget.maxDiffRatio,
    ...(input.sonarFailures === undefined ? {} : { sonar: input.sonarFailures }),
  });
  const path = join(wt, TASK_FILE);
  await writeFile(path, text);
  return path;
}

type AttemptVerdict = { next: "done" } | { next: "again" } | { next: "refuse"; code: RefusalCode; detail: string };

/** SPEC exit mapping: 0 ok · 75 retry (max 2) · 143/130 TIRION_TIMEOUT · 1 one retry then refuse · 2/3 refuse. */
export function nextAfterExit(result: Pick<TirionResult, "outcome" | "exitCode">, counts: { retry75: number; failed: number }): AttemptVerdict {
  switch (result.outcome) {
    case "ok":
      return { next: "done" };
    case "retry":
      return counts.retry75 < MAX_RETRY_75 ? { next: "again" } : { next: "refuse", code: "TIRION_FAILED", detail: `Tirion asked for a retry (exit 75) more than ${MAX_RETRY_75} times` };
    case "failed":
      return counts.failed < MAX_RETRY_FAILED ? { next: "again" } : { next: "refuse", code: "TIRION_FAILED", detail: `Tirion failed (exit ${result.exitCode}) again after ${MAX_RETRY_FAILED} retry` };
    case "usage_error":
      return { next: "refuse", code: "TIRION_FAILED", detail: `Tirion rejected its command line (exit ${result.exitCode}, usage error); check the installed version and Sternway's flags` };
    default:
      return { next: "refuse", code: "TIRION_TIMEOUT", detail: `Tirion ${result.outcome === "timeout" ? "timed out" : "was interrupted"} (exit ${result.exitCode})` };
  }
}

/** Runs the `resolve` step for one cell. */
export async function runWright(input: WrightInput, deps: WrightDeps): Promise<WrightOutput> {
  const now = deps.now ?? (() => new Date());
  const pass = deps.pass ?? 0;
  const wt = input.worktreePath;
  const stored = await deps.checkpoints.load(input.cell.id);
  let cell: Cell = stored?.cell.wright === undefined ? input.cell : { ...input.cell, wright: stored.cell.wright };
  const lastDoneStep = stored?.lastDoneStep ?? "pick";

  const save = async (step = lastDoneStep): Promise<void> => {
    cell = { ...cell, updatedAt: now().toISOString() };
    await deps.checkpoints.save({ cell, lastDoneStep: step, savedAt: cell.updatedAt });
  };
  const log = (event: string, data: Record<string, unknown>) => deps.runLog.log({ event: `step.${event}`, pass, cell: cell.id, agent: "Wright", step: "resolve", data });
  const output = (result: WrightOutput["result"], extra: Partial<WrightOutput> = {}): WrightOutput => {
    const out: WrightOutput = { result, cell, ...extra };
    if (cell.wright?.sessionId !== undefined) out.tirionSessionId = cell.wright.sessionId;
    if (cell.wright?.costUsd !== undefined) out.tirionCostUsd = cell.wright.costUsd;
    if (cell.wright?.exitCode !== undefined) out.exitCode = cell.wright.exitCode;
    return out;
  };
  const refuse = async (code: RefusalCode, detail: string, data: Record<string, unknown> = {}): Promise<WrightOutput> => {
    const refusal = { code, detail };
    cell = { ...cell, status: "refused", refusal };
    await save();
    await log("refused", { code, detail, ...data });
    return output("refused", { refusal });
  };

  if (!isAdmitted(await loadAdmission(input.stateRoot))) {
    return refuse("WORKER_NOT_ADMITTED", WORKER_NOT_ADMITTED_DETAIL);
  }
  if (cell.pick?.result !== "conflict") return output("clean");
  if (cell.pick.conflictClass === "refuse") throw new Error(`cell ${cell.id} was refused by the Pilot; the Wright never runs on it`);

  const base = await resolveCommit(wt, cell.baseSha);
  const trailer = cellTrailer(cell.id);
  const allowed = allowedPathsFor(cell.fix, input.config.budget.allowedExtraPaths);
  const retry = input.sonarFailures !== undefined;
  const doneSince = retry && cell.wright?.commitSha !== undefined ? cell.wright.commitSha : base;

  /** Checks the branch against the budget and records the result; resets the branch to the base when over it. */
  const finish = async (commitSha: string, reused: boolean): Promise<WrightOutput> => {
    const stats = parseNumstat(await diffNumstat(wt, base, "HEAD"));
    const verdict = checkBudget({ original: cell.fix, backport: stats, maxDiffRatio: input.config.budget.maxDiffRatio, allowed });
    if (!verdict.ok) {
      await restoreWorktree(wt, base);
      return refuse("DIFF_OVER_BUDGET", verdict.reason ?? "over budget", { churn: churn(stats), files: stats.files, extraFiles: verdict.extraFiles, resetTo: base });
    }
    cell = withWright(cell, { commitSha });
    await save("resolve");
    await log("done", { commit: commitSha, reused, churn: churn(stats), ratio: verdict.ratio, exit: cell.wright?.exitCode, sessionId: cell.wright?.sessionId, costUsd: cell.wright?.costUsd });
    return output("resolved", { commitSha, reused });
  };

  const existing = await findCommitWithMessage(wt, trailer, doneSince);
  if (existing !== undefined) return finish(existing, true);

  // A fresh start (no session to resume) begins from the line's base with nothing left over.
  if (cell.wright?.sessionId === undefined && !retry) await restoreWorktree(wt, base);
  const taskFile = await writeTaskFile({ ...input, cell }, base, allowed);

  const counts = { retry75: 0, failed: 0 };
  for (;;) {
    const resumeSessionId = cell.wright?.sessionId;
    const attempt = (cell.wright?.attempts ?? 0) + 1;
    const key = `wright.tirion:${cell.id}:${attempt}`;
    await deps.journal?.recordIntent(key, "tirion-run", { cell: cell.id, resume: resumeSessionId ?? null });
    const result = await runTirion(
      {
        taskFile,
        cwd: wt,
        timeoutSec: input.config.wright.timeoutSec,
        tirion: deps.tirion,
        resultFile: join(wt, RESULT_FILE),
        passEnv: input.config.wright.passEnv,
        gitIdentity: resolveGitIdentity(input.config.git?.identity),
        ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
        ...(deps.killGraceMs === undefined ? {} : { killGraceMs: deps.killGraceMs }),
      },
      {
        supervisor: deps.supervisor,
        ...(deps.sandbox === undefined ? {} : { sandbox: deps.sandbox }),
        onSessionId: async (sessionId) => {
          if (cell.wright?.sessionId === sessionId) return;
          cell = withWright(cell, { sessionId });
          await save();
        },
      },
    );
    // First thing after the run: the session id and cost go into the checkpoint.
    cell = withWright(cell, {
      attempts: attempt,
      exitCode: result.exitCode,
      subagentSessionId: result.subagentSessionId,
      ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
    });
    const costUsd = addCost(cell.wright?.costUsd, result.costUsd);
    if (costUsd !== undefined) cell = withWright(cell, { costUsd });
    await save();
    await deps.journal?.recordDone(key, { exit: result.exitCode, sessionId: result.sessionId ?? null, costUsd: result.costUsd ?? null });
    await log("attempt", { attempt, exit: result.exitCode, outcome: result.outcome, sessionId: result.sessionId, costUsd: result.costUsd, subagentSession: result.subagentSessionId });

    const verdict = nextAfterExit(result, counts);
    if (verdict.next === "done") break;
    if (verdict.next === "refuse") {
      if (result.outcome === "usage_error") {
        (deps.alarm ?? ((text: string) => process.stderr.write(text)))(`sternway: USAGE ERROR from Tirion for ${cell.id} (exit ${result.exitCode}):\n${result.stderrTail}\n`);
        await log("usage_error", { exit: result.exitCode, stderr: result.stderrTail });
      }
      return refuse(verdict.code, verdict.detail, { exit: result.exitCode });
    }
    if (result.outcome === "retry") counts.retry75++;
    else counts.failed++;
  }

  const commit = await findCommitWithMessage(wt, trailer, doneSince);
  if (commit === undefined) {
    if (!retry) await restoreWorktree(wt, base);
    return refuse("TIRION_FAILED", `Tirion exited 0 without a new commit carrying "${trailer}"`);
  }
  return finish(commit, false);
}
