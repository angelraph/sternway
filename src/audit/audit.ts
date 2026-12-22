// `sternway audit`: which merged fixes still ship broken on the supported lines (backport debt). Execution only: no
// model, no push, no PR, no comment. Each (fix x line) pair is either already backported (the fix commit itself, a
// `cherry-pick -x` of it, a commit whose subject carries "(#N)", or a merged PR into the line that names the fix) or
// proven by the Surveyor's own exposure run (survey: tests.setup with its install cache, the fix's tests, the evidence).
//
// Resumable: the plan (fixes, line heads) is stored in state/audit/plan.json and every finished pair in
// state/audit/journal.jsonl (intent before, done with the row after), so a killed audit restarts at the next undone
// pair and never runs a finished one again. The audit owns its own clone (state/audit/clone), so its local worktree
// branches never meet the night's.
import { join, relative, sep } from "node:path";
import { commitInfo, commitsSince, commitsWithText, cherryPickLine, countCommits, ensureWorktree, resolveCommit, restoreWorktree } from "../adapters/git.js";
import { isSelected, prNumberFromSubject, type MergedPull, type RepoRef } from "../adapters/github.js";
import { fixFromCommit, readJson, writeJson } from "../bench/local.js";
import { withLineTests, type SternwayConfig } from "../config.js";
import { appendToQueue, cellIdFor } from "../crew/harbormaster.js";
import { sourcePrUrl } from "../crew/registrar.js";
import { runLogSetupLogger } from "../crew/setup.js";
import { evidencePathFor, survey, type CommandRunner, type SurveyorOutput } from "../crew/surveyor.js";
import { lineRef } from "../crew/tracer.js";
import { writeFileAtomic } from "../durability/fsutil.js";
import { Journal, type JournalEntry } from "../durability/journal.js";
import { RunLog } from "../durability/runlog.js";
import type { Cell, CellId, Exposure, Fix, LineName } from "../types.js";
import { auditMarkdown } from "./report.js";

export type AuditStatus = "backported" | "affected-not-backported" | "not-affected" | "unknown";
/** How a backport was found: the fix commit is on the line, a cherry-pick of it, a "(#N)" subject, or a merged PR. */
export type BackportVia = "fix-commit" | "cherry-pick" | "subject" | "pr";

/** One (fix x line) decision, as audit.json lists it. */
export interface AuditRow {
  pr: number;
  title: string;
  mergedAt: string;
  line: LineName;
  status: AuditStatus;
  /** The evidence file, relative to runs/audit-<date>/ (forward slashes). */
  evidence: string;
  /** The backport commit SHA or PR URL (status backported only). */
  backportRef?: string;
  backportVia?: BackportVia;
  /** The Surveyor's rule and matched line, or why the pair is unknown. */
  reason?: string;
}

/** runs/audit-<date>/audit.json: the format the console's Backport-debt screen reads. */
export interface AuditFile {
  generatedAt: string;
  repo: string;
  /** config.upstream (owner/name), when set: where the fixes were merged. Only builds links. */
  upstream?: string;
  since: string;
  /** `since` as the ISO timestamp the fixes were selected from. */
  sinceIso: string;
  lines: LineName[];
  /** Where the fix list came from: the GitHub API (labels and titles) or the clone's history ("(#N)" subjects). */
  fixesFrom: "api" | "git";
  notes: string[];
  fixes: AuditRow[];
}

export interface AuditOptions {
  /** A ref or an ISO date; default: config.since. */
  since?: string | undefined;
  /** Default: config.lines. */
  lines?: LineName[] | undefined;
  /** Only the newest N fixes. */
  limit?: number | undefined;
  /** Only this fix PR. */
  only?: number | undefined;
  /** Hand affected-not-backported pairs to the night queue as normal cells. */
  queue?: boolean | undefined;
}

export interface FixList {
  fixes: Fix[];
  from: "api" | "git";
  notes?: string[];
}

/** Lists the fixes merged into the source line at or after `sinceIso` and selected by config.select. */
export type FixLister = (sinceIso: string) => Promise<FixList>;
/** Merged PRs into a line, updated at or after `notBefore` (the GitHub lookup for a backport PR). */
export type LinePullsReader = (line: LineName, notBefore: string) => Promise<MergedPull[]>;

export interface AuditDeps {
  config: SternwayConfig;
  /** The audit's clone of the patient repo; release lines are origin/<line>. */
  clone: string;
  repoRef: RepoRef;
  /** state/: the audit keeps its plan, journal and worktrees in state/audit; --queue appends to state/queue.json. */
  stateRoot: string;
  runsRoot: string;
  /** Default: the clone's history (localFixLister). */
  listFixes?: FixLister | undefined;
  /** Without one, merged backport PRs are not looked up (git evidence only). */
  pullsInto?: LinePullsReader | undefined;
  runner?: CommandRunner | undefined;
  now?: (() => Date) | undefined;
  progress?: ((text: string) => void) | undefined;
}

export interface AuditResult {
  file: AuditFile;
  dir: string;
  jsonPath: string;
  mdPath: string;
  /** The audit continued a plan a killed run left unfinished. */
  resumed: boolean;
  /** Pairs decided by this run (the rest came from the journal). */
  ran: number;
  reused: number;
  /** Cells handed to the night queue (--queue). */
  queued: CellId[];
}

export const AUDIT_DIR = "audit";
export const PLAN_FILE = "plan.json";
export const BACKPORT_FILE = "backport.json";
export const NO_TEST_FILE = "no-test.json";

const STATUS_OF: Record<Exposure, AuditStatus> = { affected: "affected-not-backported", not_affected: "not-affected", unknown: "unknown" };

// ---------------------------------------------------------------- the plan

interface AuditPlan {
  id: string;
  /** The options the plan was made for; a run with other options starts a new plan. */
  key: string;
  date: string;
  since: string;
  sinceIso: string;
  lines: LineName[];
  /** The line heads every pair of this plan is proven at. */
  bases: Record<LineName, string>;
  fixes: Fix[];
  fixesFrom: "api" | "git";
  notes: string[];
  startedAt: string;
  finishedAt?: string;
}

export function auditStateRoot(stateRoot: string): string {
  return join(stateRoot, AUDIT_DIR);
}

/** A ref's commit date or an ISO date, as an ISO timestamp. */
export async function resolveSince(clone: string, since: string): Promise<string> {
  if (/^\d{4}-\d{2}-\d{2}/.test(since) && !Number.isNaN(Date.parse(since))) return new Date(Date.parse(since)).toISOString();
  for (const ref of [since, lineRef(since)]) {
    try {
      return new Date(Date.parse((await commitInfo(clone, ref)).date)).toISOString();
    } catch {
      // not this ref; try the next
    }
  }
  throw new Error(`--since ${since} is neither an ISO date nor a ref in the clone`);
}

/** Fixes from the clone's history: first-parent commits on the source line whose subject ends in "(#N)" and is selected by title. */
export function localFixLister(clone: string, config: Pick<SternwayConfig, "source" | "select" | "tests">): FixLister {
  return async (sinceIso) => {
    const fixes: Fix[] = [];
    for (const commit of await commitsSince(clone, lineRef(config.source), sinceIso)) {
      const pr = prNumberFromSubject(commit.subject);
      if (pr === undefined || !isSelected({ title: commit.subject, labels: [] }, config.select)) continue;
      fixes.push(await fixFromCommit(clone, pr, commit.sha, config.tests.testGlobs));
    }
    return { fixes, from: "git", notes: ['fixes come from the clone\'s history: squash-merge subjects ending in "(#N)", selected by title prefix (labels are not visible there)'] };
  };
}

function byMergeOrder(a: Fix, b: Fix): number {
  return a.mergedAt.localeCompare(b.mergedAt) || a.pr - b.pr;
}

export function selectFixes(fixes: readonly Fix[], options: Pick<AuditOptions, "only" | "limit">): Fix[] {
  let selected = [...fixes].sort(byMergeOrder);
  if (options.only !== undefined) selected = selected.filter((fix) => fix.pr === options.only);
  if (options.limit !== undefined) selected = selected.slice(-options.limit);
  return selected;
}

function planKey(options: AuditOptions, config: SternwayConfig): string {
  return JSON.stringify({ since: options.since ?? config.since, lines: options.lines ?? config.lines, limit: options.limit ?? null, only: options.only ?? null });
}

async function lineBases(clone: string, lines: readonly LineName[]): Promise<Record<LineName, string>> {
  const bases: Record<LineName, string> = {};
  for (const line of lines) {
    try {
      bases[line] = await resolveCommit(clone, lineRef(line));
    } catch {
      throw new Error(`line ${line} has no branch ${lineRef(line)} in the clone`);
    }
  }
  return bases;
}

/** The unfinished plan for the same options, or a new one (fixes listed, line heads fixed). */
async function openPlan(options: AuditOptions, deps: AuditDeps, now: () => Date): Promise<{ plan: AuditPlan; resumed: boolean }> {
  const path = join(auditStateRoot(deps.stateRoot), PLAN_FILE);
  const key = planKey(options, deps.config);
  const stored = await readJson<AuditPlan>(path);
  if (stored?.finishedAt === undefined && stored?.key === key) return { plan: stored, resumed: true };

  const since = options.since ?? deps.config.since;
  const sinceIso = await resolveSince(deps.clone, since);
  const lines = options.lines ?? deps.config.lines;
  const bases = await lineBases(deps.clone, lines);
  const listed = await (deps.listFixes ?? localFixLister(deps.clone, deps.config))(sinceIso);
  const fixes = selectFixes(listed.fixes, options);
  if (options.only !== undefined && fixes.length === 0) {
    throw new Error(`PR #${options.only} is not a selected fix merged into ${deps.config.source} since ${since}`);
  }
  const at = now().toISOString();
  const plan: AuditPlan = { id: at, key, date: at.slice(0, 10), since, sinceIso, lines, bases, fixes, fixesFrom: listed.from, notes: listed.notes ?? [], startedAt: at };
  await writeJson(path, plan);
  return { plan, resumed: false };
}

// ---------------------------------------------------------------- one pair

export interface Backport {
  via: BackportVia;
  /** Commit SHA, or the PR URL for via "pr". */
  ref: string;
  subject?: string;
}

function isDigit(char: string): boolean {
  return char !== "" && char >= "0" && char <= "9";
}

/** True when `text` names PR `pr` as "#N" or ".../pull/N" (not "#N0"). Pure. */
export function namesPr(text: string, pr: number): boolean {
  for (const needle of [`#${pr}`, `/pull/${pr}`]) {
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
      if (!isDigit(text.charAt(at + needle.length))) return true;
    }
  }
  return false;
}

/** How `fix` already reached `line`, or undefined. Git first (fix commit, cherry-pick, subject), then merged PRs into the line. */
export async function findBackport(clone: string, line: LineName, fix: Fix, pulls: readonly MergedPull[], repoRef: RepoRef): Promise<Backport | undefined> {
  const ref = lineRef(line);
  if ((await countCommits(clone, ref, fix.mergeSha)) === 0) return { via: "fix-commit", ref: fix.mergeSha };
  const [picked] = await commitsWithText(clone, ref, cherryPickLine(fix.mergeSha));
  if (picked !== undefined) return { via: "cherry-pick", ref: picked.sha, subject: picked.subject };
  const tag = `(#${fix.pr})`;
  const bySubject = (await commitsWithText(clone, ref, tag)).find((commit) => commit.subject.includes(tag));
  if (bySubject !== undefined) return { via: "subject", ref: bySubject.sha, subject: bySubject.subject };
  const pull = pulls.find((candidate) => namesPr(candidate.title + "\n" + candidate.body, fix.pr));
  if (pull !== undefined) return { via: "pr", ref: sourcePrUrl(repoRef, pull.number), subject: pull.title };
  return undefined;
}

export interface PairInput {
  fix: Fix;
  line: LineName;
  /** The line head this plan proves at. */
  baseSha: string;
  clone: string;
  /** state/audit: the worktrees live under it. */
  auditRoot: string;
  runLog: RunLog;
  config: SternwayConfig;
  repoRef: RepoRef;
  /** Merged PRs into the line (empty without GitHub). */
  pulls: readonly MergedPull[];
  runner?: CommandRunner | undefined;
  now: () => Date;
}

/** Relative path of an evidence file under the run folder, with forward slashes. */
function relativeEvidence(runDir: string, path: string): string {
  return relative(runDir, path).split(sep).join("/");
}

/** The Surveyor's run on the line head; a worktree an earlier audit left on an older head is put back at this base first. */
async function surveyPair(input: PairInput, id: CellId): Promise<SurveyorOutput> {
  const { fix, line, baseSha, runLog } = input;
  const worktree = await ensureWorktree(input.clone, id, line, baseSha, input.auditRoot);
  await restoreWorktree(worktree.path, worktree.baseSha);
  const cell: Cell = { id, fix, line, baseSha, status: "running", evidenceDir: join(runLog.dir, "evidence", id), updatedAt: input.now().toISOString() };
  return survey({
    cell,
    repo: input.clone,
    stateRoot: input.auditRoot,
    runDir: runLog.dir,
    config: withLineTests(input.config, line),
    setupLog: runLogSetupLogger(runLog, { pass: 0, cell: id, agent: "Surveyor", step: "audit" }),
    ...(input.runner === undefined ? {} : { runner: input.runner }),
    now: input.now,
  });
}

/** Decides one (fix x line) pair and writes its evidence. Never guesses: no proof either way is "unknown". */
export async function auditPair(input: PairInput): Promise<AuditRow> {
  const { fix, line, runLog } = input;
  const id = cellIdFor(fix.pr, line);
  const head = { pr: fix.pr, title: fix.title, mergedAt: fix.mergedAt, line };
  const at = input.now().toISOString();
  const facts = { cellId: id, line, pr: fix.pr, fixMergeSha: fix.mergeSha, lineSha: input.baseSha };

  const backport = await findBackport(input.clone, line, fix, input.pulls, input.repoRef);
  if (backport !== undefined) {
    const path = evidencePathFor(runLog.dir, id, BACKPORT_FILE);
    await writeJson(path, { ...facts, ...backport, at });
    return { ...head, status: "backported", evidence: relativeEvidence(runLog.dir, path), backportRef: backport.ref, backportVia: backport.via };
  }
  if (fix.testFiles.length === 0) {
    const reason = `NO_TEST_IN_FIX: PR #${fix.pr} changes no file matching ${input.config.tests.testGlobs.join(", ")}`;
    const path = evidencePathFor(runLog.dir, id, NO_TEST_FILE);
    await writeJson(path, { ...facts, reason, at });
    return { ...head, status: "unknown", evidence: relativeEvidence(runLog.dir, path), reason };
  }
  const out = await surveyPair(input, id);
  return { ...head, status: STATUS_OF[out.exposure], evidence: relativeEvidence(runLog.dir, out.evidencePath), reason: `${out.reason.rule}: ${out.reason.match}` };
}

// ---------------------------------------------------------------- the run

function pairPrefix(planId: string): string {
  return "audit:" + planId + ":";
}

function pairKey(planId: string, id: CellId): string {
  return pairPrefix(planId) + id;
}

function isRow(value: unknown): value is AuditRow {
  return typeof value === "object" && value !== null && typeof (value as Partial<AuditRow>).status === "string";
}

/** The rows of pairs this plan already finished, by journal key. */
function finishedPairs(entries: readonly JournalEntry[], planId: string): Map<string, AuditRow> {
  const prefix = pairPrefix(planId);
  const rows = new Map<string, AuditRow>();
  for (const entry of entries) {
    const row = entry.data?.row;
    if (entry.phase === "done" && entry.key.startsWith(prefix) && isRow(row)) rows.set(entry.key, row);
  }
  return rows;
}

/** Merged PRs into each line, read once per line; a failed read is a note and no PR evidence, never an error. */
function linePulls(reader: LinePullsReader | undefined, notBefore: string, notes: string[]): (line: LineName) => Promise<MergedPull[]> {
  const cache = new Map<LineName, Promise<MergedPull[]>>();
  return (line) => {
    if (reader === undefined) return Promise.resolve([]);
    let pulls = cache.get(line);
    if (pulls === undefined) {
      pulls = reader(line, notBefore).catch((error: unknown) => {
        notes.push(`merged PRs into ${line} could not be read (${(error as Error).message}); only git evidence counts there`);
        return [];
      });
      cache.set(line, pulls);
    }
    return pulls;
  };
}

/** Hands affected-not-backported pairs to the night queue as normal cells (ids already queued are skipped). */
async function queueAffected(plan: AuditPlan, rows: readonly AuditRow[], deps: AuditDeps, runLog: RunLog, now: () => Date): Promise<CellId[]> {
  const fixes = new Map(plan.fixes.map((fix) => [fix.pr, fix] as const));
  const cells = rows.flatMap((row): Cell[] => {
    const fix = fixes.get(row.pr);
    const baseSha = plan.bases[row.line];
    if (row.status !== "affected-not-backported" || fix === undefined || baseSha === undefined) return [];
    const id = cellIdFor(row.pr, row.line);
    return [{ id, fix, line: row.line, baseSha, status: "queued", evidenceDir: join(runLog.dir, "evidence", id), updatedAt: now().toISOString() }];
  });
  const added = (await appendToQueue(deps.stateRoot, cells)).map((cell) => cell.id);
  await runLog.log({ event: "audit.queued", pass: 0, data: { cells: added, alreadyQueued: cells.length - added.length } });
  return added;
}

/**
 * Runs the audit: every selected fix against every line, resuming an unfinished plan. Writes runs/audit-<date>/audit.json
 * and audit.md; with options.queue, also queues the affected-not-backported pairs for the night.
 */
export async function runAudit(options: AuditOptions, deps: AuditDeps): Promise<AuditResult> {
  const now = deps.now ?? (() => new Date());
  const say = deps.progress ?? (() => undefined);
  const auditRoot = auditStateRoot(deps.stateRoot);
  const { plan, resumed } = await openPlan(options, deps, now);
  const runLog = new RunLog(deps.runsRoot, { night: `audit-${plan.date}`, stem: "audit", now });
  const journal = new Journal(auditRoot, now);
  const finished = finishedPairs(await journal.entries(), plan.id);

  await runLog.processStarted(0, { pid: process.pid, command: "audit" });
  if (resumed) await runLog.log({ event: "process.resumed", pass: 0, data: { audit: plan.id, finishedPairs: finished.size } });
  else await runLog.log({ event: "audit.start", pass: 0, data: { audit: plan.id, since: plan.since, sinceIso: plan.sinceIso, lines: plan.lines, fixes: plan.fixes.map((fix) => fix.pr), from: plan.fixesFrom } });

  const notes = [...plan.notes];
  const oldest = plan.fixes[0]?.mergedAt ?? plan.sinceIso;
  const pullsFor = linePulls(deps.pullsInto, oldest, notes);
  const rows: AuditRow[] = [];
  let ran = 0;
  for (const { fix, line } of plan.fixes.flatMap((fix) => plan.lines.map((line) => ({ fix, line })))) {
    const id = cellIdFor(fix.pr, line);
    const key = pairKey(plan.id, id);
    const stored = finished.get(key);
    if (stored !== undefined) {
      rows.push(stored);
      continue;
    }
    say(`audit: PR #${fix.pr} on ${line}\n`);
    await journal.recordIntent(key, "audit.pair", { cell: id });
    const row = await auditPair({ fix, line, baseSha: plan.bases[line] ?? "", clone: deps.clone, auditRoot, runLog, config: deps.config, repoRef: deps.repoRef, pulls: await pullsFor(line), runner: deps.runner, now });
    await journal.recordDone(key, { row });
    await runLog.log({ event: "audit.pair", pass: 0, cell: id, step: "audit", ...(row.status === "backported" ? {} : { agent: "Surveyor" as const }), data: { ...row } });
    rows.push(row);
    ran++;
  }

  const file: AuditFile = {
    generatedAt: now().toISOString(),
    repo: `${deps.repoRef.owner}/${deps.repoRef.repo}`,
    ...(deps.config.upstream === undefined ? {} : { upstream: deps.config.upstream }),
    since: plan.since,
    sinceIso: plan.sinceIso,
    lines: plan.lines,
    fixesFrom: plan.fixesFrom,
    notes,
    fixes: rows,
  };
  const jsonPath = join(runLog.dir, "audit.json");
  const mdPath = join(runLog.dir, "audit.md");
  await writeJson(jsonPath, file);
  await writeFileAtomic(mdPath, auditMarkdown(file));
  const queued = options.queue === true ? await queueAffected(plan, rows, deps, runLog, now) : [];
  await writeJson(join(auditRoot, PLAN_FILE), { ...plan, finishedAt: now().toISOString() });
  await runLog.log({ event: "audit.end", pass: 0, data: { audit: plan.id, pairs: rows.length, ran, reused: rows.length - ran, queued: queued.length } });
  return { file, dir: runLog.dir, jsonPath, mdPath, resumed, ran, reused: rows.length - ran, queued };
}
