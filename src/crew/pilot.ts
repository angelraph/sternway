// Pilot: cherry-picks the fix onto sternway/<cellId> and classifies a conflict (SPEC section 4,
// "Pilot conflict classification"): rules first, a small model second. Only rules refuse.
import { rm } from "node:fs/promises";
import { join, posix } from "node:path";
import {
  agent,
  createOmega,
  createProviderFromModel,
  describeModelRoute,
  jsonObjectOutput,
  type ModelProvider,
  type OmegaAgent,
} from "@future-agi/omega-core";
import {
  abortCherryPick,
  cherryPick,
  ensureWorktree,
  excludeLocally,
  filesAt,
  findCherryPick,
  readFileAt,
  resolveCommit,
  restoreWorktree,
  type ConflictHunk,
} from "../adapters/git.js";
import { resolveGitIdentity } from "../adapters/git-identity.js";
import type { SternwayConfig } from "../config.js";
import { writeFileAtomic } from "../durability/fsutil.js";
import type { Journal } from "../durability/journal.js";
import type { RunLog } from "../durability/runlog.js";
import { cellBranch } from "../policy/branch-guard.js";
import { matchesAnyGlob } from "../policy/glob.js";
import type { Cell, ConflictClass, Fix, RefusalCode } from "../types.js";

// ---------------------------------------------------------------- context-only hunks (pure)

/** A run of base lines `[start, end)` that one side replaced; `start === end` is a pure insertion. */
interface Edit {
  start: number;
  end: number;
}

/** Hunks larger than this many base × side lines are never called context-only (bounds the LCS table). */
const MAX_LCS_CELLS = 250_000;

function splitLines(text: string): string[] {
  return text === "" ? [] : text.split("\n");
}

/** The base ranges `side` changed, from a longest common subsequence of lines; undefined when too large. */
export function lineEdits(base: readonly string[], side: readonly string[]): Edit[] | undefined {
  const n = base.length;
  const m = side.length;
  if ((n + 1) * (m + 1) > MAX_LCS_CELLS) return undefined;
  const table = new Int32Array((n + 1) * (m + 1)); // LCS length of base[i..] and side[j..]
  const at = (i: number, j: number): number => table[i * (m + 1) + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * (m + 1) + j] = base[i] === side[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }

  const edits: Edit[] = [];
  let i = 0;
  let j = 0;
  let start = -1;
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === side[j]) {
      if (start !== -1) edits.push({ start, end: i });
      start = -1;
      i++;
      j++;
      continue;
    }
    if (start === -1) start = i;
    if (j >= m || (i < n && at(i + 1, j) >= at(i, j + 1))) i++;
    else j++;
  }
  if (start !== -1) edits.push({ start, end: i });
  return edits;
}

function overlaps(a: Edit, b: Edit): boolean {
  if (a.start === a.end && b.start === b.end) return a.start === b.start; // two insertions at one place
  return a.start < b.end && b.start < a.end;
}

/**
 * True when the two sides of a diff3 hunk changed different base lines: each side's change only
 * touches lines the other side kept as context (git also stops on changes that are merely adjacent).
 * A hunk without its base (no diff3 markers) cannot be judged and is not context-only.
 */
export function isContextOnlyHunk(hunk: ConflictHunk): boolean {
  if (hunk.base === undefined) return false;
  if (hunk.ours === hunk.theirs) return true;
  const base = splitLines(hunk.base);
  const ours = lineEdits(base, splitLines(hunk.ours));
  const theirs = lineEdits(base, splitLines(hunk.theirs));
  if (ours === undefined || theirs === undefined) return false;
  return !ours.some((a) => theirs.some((b) => overlaps(a, b)));
}

// ---------------------------------------------------------------- rules (pure)

export interface PilotVerdict {
  conflictClass: ConflictClass;
  reason: string;
  /** "rule1".."rule3", "model", or "fallback" when the model gave no usable answer. */
  decidedBy: "rule1" | "rule2" | "rule3" | "model" | "fallback";
  /** Set exactly when conflictClass is "refuse". */
  refusal?: RefusalCode;
}

export interface RuleInput {
  fix: Fix;
  conflictedFiles: readonly string[];
  hunks: Readonly<Record<string, readonly ConflictHunk[]>>;
  /** Files (of the fix and the conflict) present on the target line at its base SHA. */
  onTarget: ReadonlySet<string>;
  /** Files of the fix present just before it (the merge's first parent). */
  beforeFix: ReadonlySet<string>;
  config: Pick<SternwayConfig, "sensitivePaths"> & { tests: Pick<SternwayConfig["tests"], "testGlobs"> };
}

function isSecurityPolicyFile(path: string): boolean {
  return posix.basename(path.replaceAll("\\", "/")).toUpperCase() === "SECURITY.MD";
}

function sensitiveReason(input: RuleInput): string | undefined {
  if (input.fix.labels.some((label) => label.trim().toLowerCase() === "security")) return `PR #${input.fix.pr} has the "security" label`;
  const file = input.fix.files.find((path) => isSecurityPolicyFile(path) || matchesAnyGlob(path, input.config.sensitivePaths));
  return file === undefined ? undefined : `PR #${input.fix.pr} touches ${file}, a sensitive path`;
}

function isTestFile(fix: Fix, path: string, testGlobs: readonly string[]): boolean {
  return fix.testFiles.includes(path) || matchesAnyGlob(path, testGlobs);
}

/**
 * Rules 1-3 of the SPEC. Returns undefined when none decides, which leaves the conflict to the model.
 *
 * Rule 3 (security) is checked FIRST, before rule 1: a sensitive file must never be auto-classified
 * as mechanical. Rules 2 and 3 both refuse, so checking 3 first only changes which refusal a fix
 * that is both sensitive and feature-absent gets; SECURITY_SENSITIVE is the one a human must see.
 */
export function classifyByRules(input: RuleInput): PilotVerdict | undefined {
  const sensitive = sensitiveReason(input);
  if (sensitive !== undefined) return { conflictClass: "refuse", refusal: "SECURITY_SENSITIVE", decidedBy: "rule3", reason: sensitive };

  const mechanical =
    input.conflictedFiles.length > 0 &&
    input.conflictedFiles.every((file) => {
      const hunks = input.hunks[file] ?? [];
      return input.onTarget.has(file) && hunks.length > 0 && hunks.every(isContextOnlyHunk);
    });
  if (mechanical) {
    return { conflictClass: "mechanical", decidedBy: "rule1", reason: "every conflicted file exists on the line and its hunks differ only by context lines" };
  }

  // A file the fix creates is absent from the target too; only files that existed before the fix count.
  const absent = input.fix.files.filter(
    (file) => !isTestFile(input.fix, file, input.config.tests.testGlobs) && input.beforeFix.has(file) && !input.onTarget.has(file),
  );
  if (absent.length > 0) {
    return { conflictClass: "refuse", refusal: "FEATURE_ABSENT", decidedBy: "rule2", reason: `the line has no ${absent.join(", ")}, which the fix changes` };
  }
  return undefined;
}

// ---------------------------------------------------------------- the model (rule 4)

export interface ClassifierRequest {
  pr: number;
  title: string;
  line: string;
  files: string[];
  conflicts: { path: string; hunks: ConflictHunk[] }[];
}

/** Gets the request and an abort signal; resolves with whatever the model answered (validated by the Pilot). */
export type ConflictClassifier = (request: ClassifierRequest, signal: AbortSignal) => Promise<unknown>;

export interface ClassifierVerdict {
  classification: "mechanical" | "semantic";
  reason: string;
}

const MAX_REASON_CHARS = 300;

/** The model's answer if it is exactly `{ classification: "mechanical" | "semantic", reason }`, else why not. */
export function parseClassifierVerdict(value: unknown): ClassifierVerdict | string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "the answer is not an object";
  const { classification, reason, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return `unexpected fields: ${Object.keys(rest).join(", ")}`;
  if (classification !== "mechanical" && classification !== "semantic") return `classification ${JSON.stringify(classification) ?? "undefined"} is not "mechanical" or "semantic"`;
  if (typeof reason !== "string" || reason.trim() === "") return "the reason is missing";
  const oneLine = reason.trim().split(/\r?\n/)[0] ?? "";
  return { classification, reason: oneLine.slice(0, MAX_REASON_CHARS) };
}

function fallback(why: string): PilotVerdict {
  return { conflictClass: "semantic", decidedBy: "fallback", reason: `classifier gave no usable answer (${why}); treated as semantic` };
}

/** Runs `work` with an abort signal; rejects with "timed out after N ms" (and aborts it) once `timeoutMs` passes. */
export async function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      // Reject before aborting: abort listeners run synchronously, and work that answers on
      // abort must not win the race with a late answer.
      reject(new Error(`timed out after ${timeoutMs} ms`));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Asks the classifier, bounded by `timeoutMs`. Anything but a valid answer becomes "semantic". */
export async function askClassifier(classifier: ConflictClassifier, request: ClassifierRequest, timeoutMs: number): Promise<PilotVerdict> {
  let answer: unknown;
  try {
    answer = await withTimeout((signal) => classifier(request, signal), timeoutMs);
  } catch (error) {
    return fallback(error instanceof Error ? error.message : String(error));
  }
  const verdict = parseClassifierVerdict(answer);
  if (typeof verdict === "string") return fallback(verdict);
  return { conflictClass: verdict.classification, decidedBy: "model", reason: verdict.reason };
}

const CLASSIFIER_INSTRUCTIONS = `You classify one cherry-pick conflict of a backport onto an older release line.
Answer "mechanical" when the conflict can be resolved without deciding anything about behaviour
(moved, renamed or reformatted context, neighbouring edits, the same change written slightly differently).
Answer "semantic" when resolving it needs a decision about what the code does on that line.
Give a one-line reason. You have no tools and cannot refuse; when unsure, answer "semantic".`;

/** The structured output: only "mechanical" | "semantic" plus a one-line reason; any other key is refused. */
export const CLASSIFIER_OUTPUT = jsonObjectOutput<ClassifierVerdict>(
  {
    classification: { type: "string", enum: ["mechanical", "semantic"] },
    reason: { type: "string", minLength: 1, maxLength: MAX_REASON_CHARS },
  },
  { description: "How the conflict must be resolved, with a one-line reason." },
);

/** The classifier as an Omega agent that can call nothing (tools: []) and keeps no memory. */
export function classifierAgent(model: string): OmegaAgent {
  return agent({
    id: "sternway-pilot-classifier",
    name: "Sternway Pilot classifier",
    instructions: CLASSIFIER_INSTRUCTIONS,
    model,
    tools: [],
    output: CLASSIFIER_OUTPUT,
    memory: false,
    learning: false,
  });
}

/** Most characters of conflict text sent to the model; the classification needs a sample, not everything. */
const MAX_PROMPT_CONFLICT_CHARS = 20_000;

export function classifierPrompt(request: ClassifierRequest): string {
  const conflicts = request.conflicts
    .flatMap(({ path, hunks }) =>
      hunks.map((hunk, index) =>
        [`--- ${path} (hunk ${index + 1})`, "<<< target line", hunk.ours, ...(hunk.base === undefined ? [] : ["||| common base", hunk.base]), "=== the fix", hunk.theirs, ">>>"].join("\n"),
      ),
    )
    .join("\n")
    .slice(0, MAX_PROMPT_CONFLICT_CHARS);
  return [`Fix: PR #${request.pr} "${request.title}"`, `Target line: ${request.line}`, `Files the fix touches: ${request.files.join(", ")}`, "", conflicts].join("\n");
}

export interface OmegaClassifierOptions {
  /** `vendor:model`, e.g. config.pilot.classifierModel. */
  model: string;
  /** A ready provider (tests). Otherwise one is built from `model`, with the key read from `env`. */
  provider?: ModelProvider;
  env?: Record<string, string | undefined>;
}

/**
 * Builds the provider for `model` with its key read only from `env`. Throws, without any network call,
 * when a variable the route needs is not set (the one-key gateway is off, so nothing else stands in).
 */
export function providerFromEnvironment(model: string, env: Record<string, string | undefined>): ModelProvider {
  const route = describeModelRoute(model, { env, oneKey: false });
  const missing = route.requiredEnv.filter((group) => !group.some((name) => (env[name] ?? "") !== ""));
  if (missing.length > 0) {
    throw new Error(`missing provider configuration for ${model}: set ${missing.map((group) => group.join(" or ")).join(" and ")}`);
  }
  return createProviderFromModel(model, { env, oneKey: false });
}

/**
 * One run of a tool-less Omega agent whose reply is parsed as its structured output. The provider is built (and a
 * missing key detected, before any network call) on each run, so a key set later is picked up.
 */
export async function runOmegaJson<T>(options: OmegaClassifierOptions, omegaAgent: OmegaAgent, prompt: string, signal: AbortSignal): Promise<T | null> {
  const provider = options.provider ?? providerFromEnvironment(options.model, options.env ?? process.env);
  const app = createOmega({ agents: [omegaAgent], providers: [provider], askAgents: false });
  const result = await app.runJson<T>(prompt, { includeRaw: true, signal });
  if (result.parsingError !== null) throw new Error(`malformed answer: ${result.parsingError.message}`);
  return result.parsed;
}

/** Rule 4 through Omega: one tool-less agent run whose reply must match CLASSIFIER_OUTPUT. */
export function createOmegaClassifier(options: OmegaClassifierOptions): ConflictClassifier {
  return (request, signal) => runOmegaJson<ClassifierVerdict>(options, classifierAgent(options.model), classifierPrompt(request), signal);
}

// ---------------------------------------------------------------- the pick

/** Sternway's folder inside a worktree; kept out of `git status` and `git clean` through info/exclude. */
export const STERNWAY_DIR = ".sternway";
export const CONFLICT_FILE = `${STERNWAY_DIR}/conflict.json`;

export interface ConflictReport {
  cellId: string;
  line: string;
  baseSha: string;
  fix: { pr: number; mergeSha: string; title: string; files: string[] };
  conflictedFiles: string[];
  hunks: Record<string, ConflictHunk[]>;
  /** The target line's version of each file the fix touches, at the base SHA. */
  targetFiles: Record<string, { content: string } | "absent">;
  at: string;
}

export type PilotNext = "Assayer" | "Wright" | "none";

export interface PilotInput {
  /** A cell whose exposure is "affected". */
  cell: Cell;
  /** The local clone of the patient repo that owns the worktrees. */
  repo: string;
  stateRoot: string;
  /** `git.identity` is the pick's committer (see resolveGitIdentity). */
  config: Pick<SternwayConfig, "sensitivePaths" | "pilot"> & { tests: Pick<SternwayConfig["tests"], "testGlobs"> } & Partial<Pick<SternwayConfig, "git">>;
  runLog: RunLog;
  pass?: number;
  journal?: Journal;
  /** Rule 4; defaults to the Omega classifier on config.pilot.classifierModel. */
  classifier?: ConflictClassifier;
  now?: () => Date;
}

export interface PilotOutput {
  /** The cell with `pick` (and, for a refusal, `status` and `refusal`) recorded. */
  cell: Cell;
  /** "empty": the fix's change is already on the line; the cell is refused PICK_EMPTY and nothing was picked. */
  pick: "clean" | "conflict" | "empty";
  /** Set for a conflict. */
  verdict?: PilotVerdict;
  /** Conflicted files (empty for a clean pick). */
  files: string[];
  /** Who works on the cell next: Assayer for a clean pick, Wright for a mechanical or semantic conflict. */
  next: PilotNext;
  worktreePath: string;
  /** The conflict report, for a conflict. */
  conflictPath?: string;
  /** True when the branch already had the pick and nothing was picked again. */
  reused: boolean;
}

async function targetVersions(worktree: string, baseSha: string, files: readonly string[]): Promise<ConflictReport["targetFiles"]> {
  const versions: ConflictReport["targetFiles"] = {};
  for (const file of files) {
    const content = await readFileAt(worktree, baseSha, file);
    versions[file] = content === undefined ? "absent" : { content };
  }
  return versions;
}

/**
 * Picks the fix onto the cell's branch (created from the line's base SHA) and records the result on
 * the cell. A conflict is written to .sternway/conflict.json, the pick is aborted so the worktree is
 * clean, and the conflict is classified. Running again on a branch that has the pick reuses it.
 */
export async function runPilot(input: PilotInput): Promise<PilotOutput> {
  const { cell, config, runLog } = input;
  const now = input.now ?? (() => new Date());
  const pass = input.pass ?? 0;
  if (cell.exposure !== "affected") throw new Error(`cell ${cell.id} has exposure "${cell.exposure ?? "unset"}"; the Pilot only picks affected cells`);

  const branch = cellBranch(cell);
  const worktree = await ensureWorktree(input.repo, cell.id, cell.line, cell.baseSha, input.stateRoot, cell.branch);
  const wt = worktree.path;
  await abortCherryPick(wt); // a pick left stopped by an interrupted run
  await excludeLocally(wt, `/${STERNWAY_DIR}/`);

  const recordClean = async (sha: string, reused: boolean): Promise<PilotOutput> => {
    const updated: Cell = { ...cell, pick: { result: "clean", sha }, updatedAt: now().toISOString() };
    await runLog.log({ event: "pilot.pick", pass, cell: cell.id, agent: "Pilot", step: "pick", data: { result: "clean", sha, reused } });
    return { cell: updated, pick: "clean", files: [], next: "Assayer", worktreePath: wt, reused };
  };

  const existing = await findCherryPick(wt, cell.fix.mergeSha, worktree.baseSha);
  if (existing !== undefined) return recordClean(existing, true);

  const head = await resolveCommit(wt, "HEAD");
  if (head !== worktree.baseSha) {
    throw new Error(`${branch} is at ${head}, past the base ${worktree.baseSha}, without a pick of ${cell.fix.mergeSha}`);
  }
  await restoreWorktree(wt, worktree.baseSha);
  const conflictPath = join(wt, CONFLICT_FILE);
  await rm(conflictPath, { force: true });

  const key = `pilot.pick:${cell.id}`;
  await input.journal?.recordIntent(key, "cherry-pick", { cell: cell.id, sha: cell.fix.mergeSha });
  const result = await cherryPick(wt, cell.fix.mergeSha, { conflictStyle: "diff3", committer: resolveGitIdentity(config.git?.identity) });
  if (result.clean) {
    const sha = result.headSha ?? (await resolveCommit(wt, "HEAD"));
    await input.journal?.recordDone(key, { result: "clean", sha });
    return recordClean(sha, false);
  }

  if (result.empty === true) {
    await input.journal?.recordDone(key, { result: "empty" });
    const detail = `the fix's change is already on ${cell.line}, but its test fails there; needs a person`;
    const refused: Cell = { ...cell, status: "needs_human", refusal: { code: "PICK_EMPTY", detail }, updatedAt: now().toISOString() };
    await runLog.log({ event: "pilot.refuse", pass, cell: cell.id, agent: "Pilot", step: "pick", data: { code: "PICK_EMPTY", detail, files: [] } });
    return { cell: refused, pick: "empty", files: [], next: "none", worktreePath: wt, reused: false };
  }

  const files = result.conflictedFiles;
  try {
    const report: ConflictReport = {
      cellId: cell.id,
      line: cell.line,
      baseSha: worktree.baseSha,
      fix: { pr: cell.fix.pr, mergeSha: cell.fix.mergeSha, title: cell.fix.title, files: cell.fix.files },
      conflictedFiles: files,
      hunks: result.hunks,
      targetFiles: await targetVersions(wt, worktree.baseSha, cell.fix.files),
      at: now().toISOString(),
    };
    await writeFileAtomic(conflictPath, `${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await abortCherryPick(wt);
  }
  await input.journal?.recordDone(key, { result: "conflict", files });

  const verdict =
    classifyByRules({
      fix: cell.fix,
      conflictedFiles: files,
      hunks: result.hunks,
      onTarget: await filesAt(wt, worktree.baseSha, [...new Set([...cell.fix.files, ...files])]),
      beforeFix: await filesAt(wt, `${cell.fix.mergeSha}^1`, cell.fix.files),
      config,
    }) ??
    (await askClassifier(
      input.classifier ?? createOmegaClassifier({ model: config.pilot.classifierModel }),
      { pr: cell.fix.pr, title: cell.fix.title, line: cell.line, files: cell.fix.files, conflicts: files.map((path) => ({ path, hunks: result.hunks[path] ?? [] })) },
      config.pilot.classifierTimeoutSec * 1000,
    ));

  const updated: Cell = {
    ...cell,
    pick: { result: "conflict", conflictClass: verdict.conflictClass, reason: verdict.reason, files },
    updatedAt: now().toISOString(),
  };
  const base = { pass, cell: cell.id, agent: "Pilot" as const, step: "pick" };
  if (verdict.refusal !== undefined) {
    updated.status = "refused";
    updated.refusal = { code: verdict.refusal, detail: verdict.reason };
    await runLog.log({ ...base, event: "pilot.refuse", data: { code: verdict.refusal, detail: verdict.reason, decidedBy: verdict.decidedBy, files } });
    return { cell: updated, pick: "conflict", verdict, files, next: "none", worktreePath: wt, conflictPath, reused: false };
  }
  await runLog.log({ ...base, event: "pilot.pick", data: { result: "conflict", conflictClass: verdict.conflictClass, reason: verdict.reason, decidedBy: verdict.decidedBy, files } });
  return { cell: updated, pick: "conflict", verdict, files, next: "Wright", worktreePath: wt, conflictPath, reused: false };
}
