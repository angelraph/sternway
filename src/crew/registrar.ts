// Registrar: exactly one draft PR per cell, then Omega's delegated-work receipts for the patch (SPEC sections 4, 5
// step 6 `register`, 8 and 9). No model. Every sub-step is written to the cell checkpoint before the next one, so a
// restarted register skips what is done. Sternway never merges and never marks a PR ready: the PR stays a draft
// whatever the release gate says, and the gate's result is recorded, not retried.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { advisoryPaths, advisoryRelativePath } from "../advisory/paths.js";
import type { DraftPrResult, GitHubAdapter, RepoRef } from "../adapters/github.js";
import type { SonarTarget } from "../adapters/sonarcloud.js";
import type { CheckpointStore } from "../durability/checkpoint.js";
import type { RunLog } from "../durability/runlog.js";
import { branchForCell } from "../policy/branch-guard.js";
import type { Cell, OmegaReceipts, Trace } from "../types.js";
import { scrubbedEnv, type OmegaCommand } from "./admission.js";
import { EXPOSE_FILE, evidencePathFor } from "./surveyor.js";
import { SUBAGENT_STORE_FILE } from "./wright.js";

export const POLICY_NOTE = "Sternway never merges. A maintainer decides.";
export const DEFAULT_SONAR_URL = "https://sonarcloud.io";
const OMEGA_DIR = "omega";
const OMEGA_TIMEOUT_MS = 5 * 60_000;
const REASON_CHARS = 500;

// ---------------------------------------------------------------- the PR body (pure)

/** The SonarQube Cloud view of the analysis the gate was read for. */
export function sonarViewUrl(projectKey: string, target: SonarTarget | undefined, baseUrl = DEFAULT_SONAR_URL): string {
  const url = new URL("summary/new_code", baseUrl.endsWith("/") ? baseUrl : baseUrl + "/");
  url.searchParams.set("id", projectKey);
  if (target !== undefined && "pullRequest" in target) url.searchParams.set("pullRequest", target.pullRequest);
  else if (target !== undefined) url.searchParams.set("branch", target.branch);
  return url.toString();
}

/** The `upstream` of the config (owner/name) as a repo reference; undefined when it is not set. Used only for links. */
export function upstreamRef(upstream: string | undefined): RepoRef | undefined {
  if (upstream === undefined) return undefined;
  const [owner, repo] = upstream.split("/");
  return owner === undefined || repo === undefined ? undefined : { owner, repo };
}

/**
 * The link to a fix or origin PR: in `upstream` (where fixes are merged) when the config names one, else in `repo`.
 * Draft backport PRs are always in `repo`; their link is the one GitHub returned, never built here.
 */
export function sourcePrUrl(repo: RepoRef, pr: number, upstream?: string): string {
  const home = upstreamRef(upstream) ?? repo;
  return `https://github.com/${home.owner}/${home.repo}/pull/${pr}`;
}

export interface PrBodyInput {
  cell: Cell;
  repo: RepoRef;
  /** config.upstream: where the fix was merged; only builds the fix link. */
  upstream?: string | undefined;
  /** runs/<night>/evidence/<cellId>/expose.json */
  exposeEvidencePath: string;
  sonarUrl: string;
  trace?: Trace;
  /** The Herald's draft for the fix: its five-line summary and the path of its .osv.json. */
  advisory?: { summary: string; osvPath: string };
}

export function prTitle(cell: Cell): string {
  return `[${cell.line}] ${cell.fix.title} (backport of #${cell.fix.pr})`;
}

function pickSection(cell: Cell): string[] {
  const pick = cell.pick;
  if (pick?.result === "clean") return ["Clean cherry-pick of `" + cell.fix.mergeSha + "` (picked as `" + (pick.sha ?? "unknown") + "`)."];
  const files = pick?.files === undefined || pick.files.length === 0 ? "" : " Conflicted files: " + pick.files.map((file) => "`" + file + "`").join(", ") + ".";
  const reason = pick?.reason === undefined ? "" : " (" + pick.reason + ")";
  return ["The cherry-pick conflicted. Conflict class: " + (pick?.conflictClass ?? "unknown") + reason + "." + files];
}

function tirionSection(cell: Cell): string[] {
  const wright = cell.wright;
  if (cell.pick?.result !== "conflict" || wright === undefined) return ["Clean pick, no Tirion."];
  const cost = wright.costUsd === undefined ? "cost not reported" : "cost $" + wright.costUsd.toFixed(2);
  const runs = wright.attempts === 1 ? "1 run" : String(wright.attempts) + " runs";
  return ["Tirion session `" + (wright.sessionId ?? "unknown") + "`, " + cost + " over " + runs + ". Resolved commit `" + (wright.commitSha ?? "unknown") + "`."];
}

function originSection(cell: Cell, trace: Trace | undefined): string[] {
  if (trace === undefined) return [];
  const lines = ["## Origin", ""];
  if (trace.origin === "unknown") {
    lines.push("The commit that introduced the bug is unknown" + (trace.reason === undefined ? "." : ": " + trace.reason + "."));
  } else {
    const origin = trace.origin;
    const pr = origin.pr === undefined ? "" : " (#" + String(origin.pr) + (origin.title === undefined ? "" : ", " + origin.title) + ")";
    const released = origin.introducedIn === undefined ? "" : ", first released in " + origin.introducedIn;
    lines.push("Introduced by `" + origin.sha + "`" + pr + released + " (found by git bisect with the fix's test).");
  }
  const range = trace.ranges.find((candidate) => candidate.line === cell.line);
  if (range !== undefined) {
    const check = range.confirmed ? "confirmed: the line's newest tag fails the test" : "unconfirmed: the line's newest tag did not fail the test";
    lines.push("", "Affected on `" + cell.line + "`: introduced " + range.introduced + ", fixed " + range.fixed + " (" + check + ").");
  }
  lines.push("");
  return lines;
}

function advisorySection(advisory: PrBodyInput["advisory"]): string[] {
  if (advisory === undefined) return [];
  return ["## Advisory draft", "", ...advisory.summary.trimEnd().split("\n"), "", "OSV record: `" + advisory.osvPath + "`.", ""];
}

/** The Herald's summary for the fix when runs/<night>/advisories/<pr>.md exists. */
export async function readAdvisory(runDir: string, pr: number): Promise<PrBodyInput["advisory"]> {
  try {
    const summary = await readFile(advisoryPaths(runDir, pr).md, "utf8");
    return { summary, osvPath: advisoryRelativePath(runDir, pr) };
  } catch {
    return undefined;
  }
}

/** The draft PR's body. Pure: the same cell and evidence give the same text. */
export function buildPrBody(input: PrBodyInput): string {
  const { cell } = input;
  const verify = cell.verify;
  const sonar = verify?.sonar;
  return [
    "Backport of #" + String(cell.fix.pr) + " (" + sourcePrUrl(input.repo, cell.fix.pr, input.upstream) + ") onto `" + cell.line + "`: " + cell.fix.title,
    "",
    "## Exposure",
    "",
    "The fix's test fails on `" + cell.line + "` at the base `" + cell.baseSha + "` (red). Evidence: `" + input.exposeEvidencePath + "`.",
    "",
    "## Pick",
    "",
    ...pickSection(cell),
    "",
    "## Red to green",
    "",
    "Red on the base, green on the head `" + (verify?.headSha ?? "unknown") + "`; the line's test suite " + (verify?.suitePassed === true ? "passed" : "did not pass") + ". Evidence: `" + (verify?.evidencePath ?? "none") + "`.",
    "",
    "## SonarQube",
    "",
    sonar === undefined ? "Quality gate: not read yet. " + input.sonarUrl : "Quality gate: " + sonar.status + " for the analysis of `" + sonar.analysedSha + "`. " + input.sonarUrl,
    "",
    "## Tirion",
    "",
    ...tirionSection(cell),
    "",
    ...originSection(cell, input.trace),
    ...advisorySection(input.advisory),
    POLICY_NOTE,
    "",
  ].join("\n");
}

// ---------------------------------------------------------------- the Omega CLI

export interface OmegaCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Runs `omega <args>`; tests pass a fake executable instead. */
export type OmegaCli = (args: string[]) => Promise<OmegaCliResult>;

/** The Omega CLI by absolute path (see resolveOmegaCommand), without the GitHub and Sonar tokens in its environment. */
export function omegaCli(omega: OmegaCommand, env: NodeJS.ProcessEnv = process.env): OmegaCli {
  return (args) =>
    new Promise((resolvePromise) => {
      const child = execFile(
        omega.command,
        [...omega.args, ...args],
        { env: scrubbedEnv(env), timeout: OMEGA_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          const exitCode = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
          resolvePromise({ exitCode, stdout, stderr });
        },
      );
      child.stdin?.end(); // no input ever: a prompt reads end-of-file and fails the step
    });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

/** `record` of Omega's `--json` output, or undefined when stdout is not such JSON. */
export function parseOmegaRecord(stdout: string): Record<string, unknown> | undefined {
  try {
    return asRecord(asRecord(JSON.parse(stdout))?.record);
  } catch {
    return undefined;
  }
}

function lastText(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > REASON_CHARS ? trimmed.slice(-REASON_CHARS) : trimmed;
}

/** Why the release gate did not pass: Omega's blocked reason, else the end of its output. */
export function gateReasons(result: OmegaCliResult): string[] {
  const summary = asRecord(parseOmegaRecord(result.stdout)?.summary);
  const reasons: string[] = [];
  if (typeof summary?.blockedReason === "string") reasons.push(summary.blockedReason);
  if (typeof summary?.status === "string" && summary.status !== "consolidated") reasons.push("gate status " + summary.status);
  if (reasons.length === 0) reasons.push("omega exited " + String(result.exitCode) + (result.stderr.trim() === "" ? "" : ": " + lastText(result.stderr)));
  return reasons;
}

// ---------------------------------------------------------------- the step

export interface RegistrarInput {
  /** A cell whose verify record is red->green, suite passed and Sonar gate OK for its head. */
  cell: Cell;
  worktreePath: string;
  /** runs/<night>: the evidence of the cell is under <runDir>/evidence/<cellId>/. */
  runDir: string;
  stateRoot: string;
  repo: RepoRef;
  /** config.upstream; only builds the fix link in the PR body. */
  upstream?: string | undefined;
  sonar: { projectKey: string; baseUrl?: string };
  trace?: Trace;
}

export interface RegistrarDeps {
  github: Pick<GitHubAdapter, "createOrUpdateDraftPr">;
  omega: OmegaCli;
  checkpoints: CheckpointStore;
  runLog: RunLog;
  pass?: number;
  now?: () => Date;
}

export interface RegistrarOutput {
  cell: Cell;
  pr: NonNullable<Cell["pr"]>;
  /** What this call did with GitHub; absent when the PR was already recorded. */
  action?: DraftPrResult["action"];
  receipts: OmegaReceipts;
  gate: NonNullable<OmegaReceipts["gate"]>;
}

/** Throws unless the verify record proves the cell: red->green, suite passed, Sonar gate OK for the verified head. */
export function assertRegistrable(cell: Cell): void {
  const verify = cell.verify;
  const problems: string[] = [];
  if (verify?.redBefore !== true || verify.greenAfter !== true) problems.push("red->green is not proven");
  if (verify?.suitePassed !== true) problems.push("the suite did not pass");
  if (verify?.sonar?.status !== "OK") problems.push("the SonarQube gate is not OK");
  else if (verify.sonar.analysedSha !== verify.headSha) problems.push("the SonarQube gate was read for another head");
  if (problems.length > 0) throw new Error(`cell ${cell.id} cannot be registered: ${problems.join("; ")}`);
}

type ReceiptKey = Exclude<keyof OmegaReceipts, "gate">;

/** Runs the `register` step for one cell. */
export async function runRegistrar(input: RegistrarInput, deps: RegistrarDeps): Promise<RegistrarOutput> {
  const now = deps.now ?? (() => new Date());
  const pass = deps.pass ?? 0;
  const stored = await deps.checkpoints.load(input.cell.id);
  let cell: Cell = { ...input.cell, ...(stored?.cell.pr === undefined ? {} : { pr: stored.cell.pr }), ...(stored?.cell.omega === undefined ? {} : { omega: stored.cell.omega }) };
  assertRegistrable(cell);
  const lastDoneStep = stored?.lastDoneStep ?? "verify";
  const branch = branchForCell(cell.id);
  const exposePath = evidencePathFor(input.runDir, cell.id, EXPOSE_FILE);
  const verifyPath = cell.verify?.evidencePath ?? exposePath;

  const save = async (step = lastDoneStep): Promise<void> => {
    cell = { ...cell, updatedAt: now().toISOString() };
    await deps.checkpoints.save({ cell, lastDoneStep: step, savedAt: cell.updatedAt });
  };
  const log = (event: string, data: Record<string, unknown>) => deps.runLog.log({ event: `step.${event}`, pass, cell: cell.id, agent: "Registrar", step: "register", data });

  // 1. exactly one draft PR: the adapter looks the head up first, so a crash after create never opens a second one
  let action: DraftPrResult["action"] | undefined;
  if (cell.pr === undefined || cell.pr.early === true) {
    const advisory = await readAdvisory(input.runDir, cell.fix.pr);
    const body = buildPrBody({
      cell,
      repo: input.repo,
      upstream: input.upstream,
      exposeEvidencePath: exposePath,
      sonarUrl: sonarViewUrl(input.sonar.projectKey, cell.verify?.sonar?.target, input.sonar.baseUrl),
      ...(input.trace === undefined ? {} : { trace: input.trace }),
      ...(advisory === undefined ? {} : { advisory }),
    });
    const pr = await deps.github.createOrUpdateDraftPr(input.repo, { head: branch, base: cell.line, title: prTitle(cell), body }, `registrar:${cell.id}`);
    action = pr.action;
    cell = { ...cell, pr: { number: pr.number, url: pr.url, draft: true } };
    await save();
    await log("pr", { action, number: pr.number, url: pr.url, draft: pr.draft });
  }
  const pr = cell.pr ?? { number: 0, url: "", draft: true as const };

  // 2. Omega receipts: patch, session, review, merge (Omega's integration receipt, not a GitHub merge), rest
  const store = join(input.stateRoot, OMEGA_DIR, "delegated-work.json");
  const receipts = (): OmegaReceipts => cell.omega ?? {};
  const fail = async (reasons: string[]): Promise<RegistrarOutput> => {
    cell = { ...cell, status: "backported", omega: { ...receipts(), gate: { status: "failed", reasons } } };
    await save("register");
    await log("gate", { status: "failed", reasons });
    return { cell, pr, ...(action === undefined ? {} : { action }), receipts: receipts(), gate: { status: "failed", reasons } };
  };
  const record = async (key: ReceiptKey, args: string[]): Promise<string | undefined> => {
    const result = await deps.omega([...args, "--store", store, "--json"]);
    const id = parseOmegaRecord(result.stdout)?.id;
    if (result.exitCode !== 0 || typeof id !== "string") return undefined;
    cell = { ...cell, omega: { ...receipts(), [key]: id } };
    await save();
    await log("receipt", { kind: key, id });
    return id;
  };
  const steps: [ReceiptKey, () => string[]][] = [
    ["patchRecordId", () => ["delegated-work", "patch-capture", "--workspace", input.worktreePath, "--patch-base", cell.baseSha]],
    ["sessionRecordId", () => sessionArgs(cell, input, verifyPath)],
    [
      "reviewRecordId",
      () => ["delegated-work", "review", receipts().sessionRecordId ?? "", "--reviewer-id", "sternway-assayer", "--status", "approved", "--review-command", reviewCommand(cell), "--review-command-status", "passed"],
    ],
    [
      "mergeRecordId",
      () => ["delegated-work", "merge", receipts().sessionRecordId ?? "", "--review-record-id", receipts().reviewRecordId ?? "", "--integrator-id", "sternway-registrar", "--accepted-artifact-ref", pr.url],
    ],
    [
      "restRecordId",
      () => [
        "delegated-work",
        "rest",
        receipts().mergeRecordId ?? "",
        "--session-record-id",
        receipts().sessionRecordId ?? "",
        "--review-record-id",
        receipts().reviewRecordId ?? "",
        "--archived-transcript-ref",
        verifyPath,
        "--discovery-ref",
        exposePath,
      ],
    ],
  ];
  for (const [key, args] of steps) {
    if (receipts()[key] !== undefined) continue;
    const command = args();
    if ((await record(key, command)) === undefined) return fail([`omega delegated-work ${command[1] ?? ""} did not return a record`]);
  }

  // 3. the release gate, once; its result is stored either way and the PR stays a draft
  let gate = receipts().gate;
  if (gate === undefined) {
    const { patchRecordId = "", reviewRecordId = "", mergeRecordId = "", restRecordId = "" } = receipts();
    const result = await deps.omega([
      "delegated-work",
      "patch-release-gate",
      patchRecordId,
      "--review-record-id",
      reviewRecordId,
      "--merge-record-id",
      mergeRecordId,
      "--rest-record-id",
      restRecordId,
      "--store",
      store,
      "--check",
      "--json",
    ]);
    const recordId = parseOmegaRecord(result.stdout)?.id;
    gate = result.exitCode === 0 ? { status: "passed", reasons: [] } : { status: "failed", reasons: gateReasons(result) };
    if (typeof recordId === "string") gate.recordId = recordId;
    cell = { ...cell, omega: { ...receipts(), gate } };
    await log("gate", { status: gate.status, reasons: gate.reasons, recordId: gate.recordId });
  }
  cell = { ...cell, status: "backported" };
  await save("register");
  await log("done", { pr: pr.number, url: pr.url, gate: gate.status });
  return { cell, pr, ...(action === undefined ? {} : { action }), receipts: receipts(), gate };
}

function reviewCommand(cell: Cell): string {
  return `red->green and suite on ${cell.verify?.headSha ?? "unknown"}; SonarQube gate ${cell.verify?.sonar?.status ?? "unknown"}`;
}

/**
 * The delegated-work session the receipts hang on: Tirion's supervised run (from-subagent, Wright's session store)
 * for a resolved conflict; for a clean pick, which had no worker, a supervised run that records the pick's evidence.
 */
function sessionArgs(cell: Cell, input: RegistrarInput, proofRef: string): string[] {
  const common = ["--work-item-id", cell.id, "--proof-ref", proofRef, "--tag", "sternway"];
  const subagent = cell.wright?.subagentSessionId;
  if (cell.pick?.result === "conflict" && subagent !== undefined) {
    return ["delegated-work", "from-subagent", subagent, "--subagent-session-store", join(input.stateRoot, SUBAGENT_STORE_FILE), ...common];
  }
  const evidence = JSON.stringify({ cell: cell.id, pick: cell.pick ?? null, headSha: cell.verify?.headSha ?? null, tirion: "clean pick, no Tirion" });
  return [
    "delegated-work",
    "run",
    "--command",
    process.execPath,
    "--arg",
    "-e",
    "--arg",
    "process.stdout.write(" + JSON.stringify(evidence) + ")",
    "--task",
    `Record the clean pick of ${cell.id}`,
    "--subagent-session-store",
    join(input.stateRoot, OMEGA_DIR, "subagent-sessions.json"),
    ...common,
  ];
}
