// `sternway verify`: offline proof that a night happened as claimed. It reads only committed files (runs/<night>/
// night.jsonl, the snapshot runs/<night>/state/{journal.jsonl,night.json} when committed, the bench results) and, when
// it can, reads GitHub. Six required checks; the command exits 0 only when every one passes. Pure checks, one loader.
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HeadPull } from "../adapters/github.js";
import { readJson } from "../bench/local.js";
import { Journal, type JournalEntry } from "../durability/journal.js";
import type { NightLogLine } from "../types.js";
import { WORKFLOW_ID } from "../workflow/backport-cell.js";
import type { NightState } from "../workflow/night.js";

export type CheckId = "duration" | "unattended" | "resume" | "idempotence" | "gates" | "integrity" | "bench";

export interface VerifyCheck {
  id: CheckId;
  title: string;
  /** Required checks decide the exit code; the others are information. */
  required: boolean;
  status: "pass" | "fail" | "info";
  detail: string;
  problems: string[];
}

/** GitHub's view of the cells' PRs, or why it was not read. */
export type OnlineResult = { kind: "checked"; pulls: Map<string, HeadPull[]> } | { kind: "not_checked"; reason: string };
/** Reads every PR whose head is sternway/<cellId>, per cell. */
export type OnlineChecker = (cellIds: readonly string[]) => Promise<OnlineResult>;

export interface VerifyReport {
  dir: string;
  night?: string;
  ok: boolean;
  checks: VerifyCheck[];
  online: OnlineResult;
}

export const MIN_NIGHT_HOURS = 6;
/** A gap between two events longer than this many pass intervals means the night was not running. */
export const MAX_GAP_INTERVALS = 3;
export const SNAPSHOT_DIR = "state";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** `data.source` values that mark an event a person started by hand. */
const MANUAL_SOURCES: ReadonlySet<string> = new Set(["manual", "interactive", "tty", "human", "user"]);

export class VerifyError extends Error {
  override readonly name = "VerifyError";
}

// ---------------------------------------------------------------- the log

export interface ParsedLog {
  events: NightLogLine[];
  /** The file line of each event (1-based). */
  lineNumbers: number[];
  /** Lines that are not valid JSON or not a log line. */
  problems: string[];
}

function isLogLine(value: unknown): value is NightLogLine {
  if (typeof value !== "object" || value === null) return false;
  const line = value as Partial<NightLogLine>;
  return typeof line.ts === "string" && !Number.isNaN(Date.parse(line.ts)) && typeof line.night === "string" && typeof line.pass === "number" && typeof line.event === "string";
}

/** Parses night.jsonl strictly: a torn or foreign line is a problem, not skipped silently. */
export function parseNightLog(text: string): ParsedLog {
  const parsed: ParsedLog = { events: [], lineNumbers: [], problems: [] };
  text.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (line === "") return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      parsed.problems.push(`line ${index + 1}: not valid JSON (a torn write?)`);
      return;
    }
    if (!isLogLine(value)) {
      parsed.problems.push(`line ${index + 1}: not a night log line (needs ts, night, pass and event)`);
      return;
    }
    parsed.events.push(value);
    parsed.lineNumbers.push(index + 1);
  });
  return parsed;
}

function check(id: CheckId, title: string, problems: string[], detail: string, required = true): VerifyCheck {
  const status = problems.length === 0 ? "pass" : "fail";
  return { id, title, required, status, detail: problems.length === 0 ? detail : problems.join("; "), problems };
}

export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / MINUTE_MS);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} m`;
}

function times(events: readonly NightLogLine[]): number[] {
  return events.map((event) => Date.parse(event.ts));
}

// ---------------------------------------------------------------- 1. duration

/** The pass interval in minutes: the snapshot's night.json, else night.start's data. */
export function passInterval(events: readonly NightLogLine[], state?: Pick<NightState, "passEveryMin">): number | undefined {
  if (typeof state?.passEveryMin === "number") return state.passEveryMin;
  const value = events.find((event) => event.event === "night.start")?.data?.passEveryMin;
  return typeof value === "number" && value > 0 ? value : undefined;
}

function longestGap(stamps: readonly number[]): { ms: number; after: number } {
  let gap = { ms: 0, after: 0 };
  for (let i = 1; i < stamps.length; i++) {
    const ms = (stamps[i] ?? 0) - (stamps[i - 1] ?? 0);
    if (ms > gap.ms) gap = { ms, after: i - 1 };
  }
  return gap;
}

export function checkDuration(events: readonly NightLogLine[], intervalMin: number | undefined): VerifyCheck {
  const title = "Duration: 6 h or more, no gap over 3 pass intervals";
  const [first] = events;
  const last = events.at(-1);
  if (first === undefined || last === undefined || events.length < 2) return check("duration", title, ["the log has fewer than two events"], "");
  const span = Date.parse(last.ts) - Date.parse(first.ts);
  const gap = longestGap(times(events));
  const problems: string[] = [];
  if (span < MIN_NIGHT_HOURS * HOUR_MS) problems.push(`first and last event are ${formatDuration(span)} apart (${first.ts} to ${last.ts}), under ${MIN_NIGHT_HOURS} h`);
  let limit = "no limit";
  if (intervalMin === undefined) {
    problems.push("no pass interval: night.start carries no passEveryMin and the snapshot has no night.json");
  } else {
    const limitMs = MAX_GAP_INTERVALS * intervalMin * MINUTE_MS;
    limit = `limit ${formatDuration(limitMs)} = ${MAX_GAP_INTERVALS} x ${intervalMin} min`;
    if (gap.ms > limitMs) problems.push(`no event for ${formatDuration(gap.ms)} after ${events[gap.after]?.ts ?? "?"} (${limit})`);
  }
  return check("duration", title, problems, `${formatDuration(span)} from ${first.ts} to ${last.ts}; longest gap ${formatDuration(gap.ms)} (${limit})`);
}

// ---------------------------------------------------------------- 2. unattended

function manualMark(event: NightLogLine): string | undefined {
  const data = event.data ?? {};
  if (event.event === "process.started" && data.command !== "night") return `process.started by "${String(data.command)}", not "night"`;
  if (typeof data.source === "string" && MANUAL_SOURCES.has(data.source.toLowerCase())) return `${event.event} from a ${data.source} source`;
  if (data.interactive === true) return `${event.event} marked interactive`;
  return undefined;
}

export function checkUnattended(events: readonly NightLogLine[]): VerifyCheck {
  const title = "Unattended: no manual or interactive event";
  const starts = events.filter((event) => event.event === "process.started").length;
  const problems = events.flatMap((event) => {
    const mark = manualMark(event);
    return mark === undefined ? [] : [`${event.ts}: ${mark}`];
  });
  if (starts === 0) problems.push("no process.started event");
  return check("unattended", title, problems, `${starts} process start(s), each by "night"; no manual or interactive source`);
}

// ---------------------------------------------------------------- 3. crash -> resume

interface Crash {
  /** Index of the marker: the process.crashed event, or the process.started after a process that never ended. */
  index: number;
  label: string;
  /** Cell -> the backport-cell step it was in. */
  open: Map<string, string>;
  /** Cell -> the last Tirion session id the Wright logged. */
  sessions: Map<string, string>;
}

function isWorkflowStep(event: NightLogLine, phase: "start" | "done" | "skip"): boolean {
  return event.event === `step.${phase}` && event.data?.workflow === WORKFLOW_ID && typeof event.step === "string" && event.cell !== undefined;
}

const REFUSAL_EVENTS: ReadonlySet<string> = new Set(["cell.error", "pilot.refuse", "step.refused"]);

/** An event that ends the cell's run: an error that ended it, a refusal, or a step that said the workflow ends. */
function isRunEnd(event: NightLogLine): boolean {
  if (REFUSAL_EVENTS.has(event.event)) return true;
  return isWorkflowStep(event, "done") && event.data?.next === "end";
}

function trackStep(event: NightLogLine, open: Map<string, string>, sessions: Map<string, string>): void {
  const cell = event.cell;
  if (cell === undefined) return;
  if (isWorkflowStep(event, "start") && event.step !== undefined) open.set(cell, event.step);
  else if ((isWorkflowStep(event, "done") || isWorkflowStep(event, "skip")) && open.get(cell) === event.step) open.delete(cell);
  else if (isRunEnd(event)) open.delete(cell); // that run is over: a later start is a new attempt, not a resume
  const session = event.data?.sessionId;
  if (event.agent === "Wright" && typeof session === "string") sessions.set(cell, session);
}

/** Every crash marker: process.crashed, or a process.started while the previous process never logged night.end or process.stopping. */
export function findCrashes(events: readonly NightLogLine[]): Crash[] {
  const crashes: Crash[] = [];
  const open = new Map<string, string>();
  const sessions = new Map<string, string>();
  let running = false;
  const mark = (index: number, label: string): void => {
    crashes.push({ index, label, open: new Map(open), sessions: new Map(sessions) });
    open.clear();
  };
  events.forEach((event, index) => {
    if (event.event === "process.started") {
      if (running) mark(index, `kill before ${event.ts}`);
      running = true;
      open.clear();
    } else if (event.event === "process.crashed") {
      mark(index, `crash at ${event.ts}`);
      running = false;
    } else if (event.event === "night.end" || event.event === "process.stopping") {
      running = false;
    } else {
      trackStep(event, open, sessions);
    }
  });
  return crashes;
}

function sessionProblem(label: string, cell: string, before: string | undefined, after: readonly NightLogLine[]): string[] {
  if (before === undefined) return [];
  const attempt = after.find((event) => event.cell === cell && event.agent === "Wright" && typeof event.data?.sessionId === "string");
  const resumed = attempt?.data?.sessionId;
  if (resumed === undefined || resumed === before) return [];
  return [`${label}: ${cell} went on in Tirion session ${String(resumed)}, not ${before}, the session it was killed in`];
}

function cellResumeProblems(crash: Crash, cell: string, step: string, after: readonly NightLogLine[]): string[] {
  const first = after.find((event) => event.cell === cell && (event.event === "process.resumed" || isWorkflowStep(event, "start")));
  if (first === undefined) return [`${crash.label}: ${cell} was in ${step} and was never resumed`];
  if (first.event !== "process.resumed") return [`${crash.label}: ${cell} started ${first.step ?? "a step"} again without process.resumed`];
  const from = first.data?.fromStep;
  if (from !== step) return [`${crash.label}: ${cell} resumed at ${String(from)}, but the step in flight was ${step}`];
  return step === "resolve" ? sessionProblem(crash.label, cell, crash.sessions.get(cell), after) : [];
}

function crashProblems(crash: Crash, events: readonly NightLogLine[]): string[] {
  const after = events.slice(crash.index + 1);
  const problems = after.some((event) => event.event === "process.resumed") ? [] : [`${crash.label}: no process.resumed after it`];
  for (const [cell, step] of crash.open) problems.push(...cellResumeProblems(crash, cell, step, after));
  return problems;
}

/** A step that finished (said "continue", or registered) and later started again; a Sonar retry re-opens resolve and verify. */
export function rerunProblems(events: readonly NightLogLine[]): string[] {
  const finished = new Map<string, Set<string>>();
  const problems: string[] = [];
  for (const event of events) {
    if (event.cell === undefined || event.step === undefined) continue;
    const steps = finished.get(event.cell) ?? new Set<string>();
    finished.set(event.cell, steps);
    if (isWorkflowStep(event, "start") && steps.has(event.step)) problems.push(`${event.ts}: ${event.cell} ran ${event.step} again after it had finished`);
    else if (isWorkflowStep(event, "done")) markFinished(steps, event);
  }
  return problems;
}

function markFinished(steps: Set<string>, event: NightLogLine): void {
  const next = event.data?.next;
  if (next === "retry") {
    steps.delete("resolve");
    steps.delete("verify");
  } else if ((next === "continue" || event.data?.outcome === "registered") && event.step !== undefined) {
    steps.add(event.step);
  }
}

/** A side effect started again (an intent of the same kind) after its key was already done. */
export function journalProblems(entries: readonly JournalEntry[]): string[] {
  const intentKind = new Map<string, string>();
  const doneKinds = new Map<string, Set<string>>();
  const problems: string[] = [];
  for (const entry of entries) {
    if (entry.phase === "intent") {
      if (doneKinds.get(entry.key)?.has(entry.kind) === true) problems.push(`journal: ${entry.key} (${entry.kind}) started again at ${entry.ts} after it was done`);
      intentKind.set(entry.key, entry.kind);
      continue;
    }
    const kinds = doneKinds.get(entry.key) ?? new Set<string>();
    kinds.add(intentKind.get(entry.key) ?? entry.kind);
    doneKinds.set(entry.key, kinds);
  }
  return problems;
}

export function checkResume(events: readonly NightLogLine[], journal: readonly JournalEntry[] | undefined): VerifyCheck {
  const title = "Crash -> resume: same step, same cell, same Tirion session, nothing re-run";
  const crashes = findCrashes(events);
  const problems = [...crashes.flatMap((crash) => crashProblems(crash, events)), ...rerunProblems(events), ...(journal === undefined ? [] : journalProblems(journal))];
  const inFlight = crashes.reduce((sum, crash) => sum + crash.open.size, 0);
  const journalText = journal === undefined ? "journal not in the snapshot (runs/<night>/state/journal.jsonl): checked the log only" : `journal: ${journal.length} entries, no side effect repeated`;
  const crashText = crashes.length === 0 ? "no crash or kill marker in the log" : `${crashes.length} crash or kill marker(s), ${inFlight} step(s) in flight, each resumed at the same step and cell`;
  return check("resume", title, problems, `${crashText}; no finished step re-run; ${journalText}`);
}

// ---------------------------------------------------------------- 4. idempotence

/** The PR numbers the Registrar logged per cell (step.pr). */
export function prsByCell(events: readonly NightLogLine[]): Map<string, Set<number>> {
  const prs = new Map<string, Set<number>>();
  for (const event of events) {
    const number = event.data?.number;
    if (event.event !== "step.pr" || event.agent !== "Registrar" || event.cell === undefined || typeof number !== "number") continue;
    const set = prs.get(event.cell) ?? new Set<number>();
    set.add(number);
    prs.set(event.cell, set);
  }
  return prs;
}

function onlineIdempotence(prs: Map<string, Set<number>>, online: OnlineResult): string[] {
  if (online.kind !== "checked") return [];
  return [...prs].flatMap(([cell, numbers]) => {
    const pulls = online.pulls.get(cell) ?? [];
    if (pulls.length !== 1) return [`GitHub has ${pulls.length} PRs with head sternway/${cell}`];
    const [pull] = pulls;
    return pull !== undefined && !numbers.has(pull.number) ? [`GitHub's PR for ${cell} is #${pull.number}, the log says #${[...numbers].join(", #")}`] : [];
  });
}

function onlineText(online: OnlineResult): string {
  return online.kind === "checked" ? "checked online on GitHub" : `not checked online (${online.reason})`;
}

export function checkIdempotence(events: readonly NightLogLine[], online: OnlineResult): VerifyCheck {
  const title = "Idempotence: exactly one PR per cell id";
  const prs = prsByCell(events);
  const owners = new Map<number, string[]>();
  const problems: string[] = [];
  for (const [cell, numbers] of prs) {
    if (numbers.size > 1) problems.push(`${cell} has ${numbers.size} PRs in the log: #${[...numbers].join(", #")}`);
    for (const number of numbers) owners.set(number, [...(owners.get(number) ?? []), cell]);
  }
  for (const [number, cells] of owners) if (cells.length > 1) problems.push(`PR #${number} is logged for ${cells.join(" and ")}`);
  problems.push(...onlineIdempotence(prs, online));
  return check("idempotence", title, problems, `${prs.size} cell(s) with a PR in the log, one PR each; ${onlineText(online)}`);
}

// ---------------------------------------------------------------- 5. gates

function isGateOk(event: NightLogLine): boolean {
  return event.event === "step.gate" && event.agent === "Assayer" && event.data?.status === "OK";
}

/** An event that takes a PR out of draft. Sternway itself never logs one (it never marks a PR ready). */
function isReadyMark(event: NightLogLine): boolean {
  return event.event.endsWith(".ready") || event.data?.draft === false;
}

/** A GitHub or git merge; Omega's delegated-work merge receipt is a step.receipt, not a merge. */
function isMergeMark(event: NightLogLine): boolean {
  return /(?:^|\.)merged?$/.test(event.event) || event.data?.merged === true;
}

function onlineGates(online: OnlineResult, gateOk: ReadonlySet<string>): string[] {
  if (online.kind !== "checked") return [];
  return [...online.pulls].flatMap(([cell, pulls]) =>
    pulls.flatMap((pull) => {
      if (pull.merged) return [`GitHub: PR #${pull.number} (${cell}) was merged`];
      return !pull.draft && !gateOk.has(cell) ? [`GitHub: PR #${pull.number} (${cell}) is out of draft without a SonarQube gate OK in the log`] : [];
    }),
  );
}

export function checkGates(events: readonly NightLogLine[], online: OnlineResult): VerifyCheck {
  const title = "Gates: ready only after SonarQube OK; no merge";
  const gateOk = new Set<string>();
  const problems: string[] = [];
  let ready = 0;
  for (const event of events) {
    if (isGateOk(event) && event.cell !== undefined) gateOk.add(event.cell);
    if (isReadyMark(event)) {
      ready++;
      if (event.cell === undefined || !gateOk.has(event.cell)) problems.push(`${event.ts}: ${event.cell ?? "a PR"} was marked ready before a SonarQube gate OK was recorded`);
    }
    if (isMergeMark(event)) problems.push(`${event.ts}: a merge (${event.event})`);
  }
  problems.push(...onlineGates(online, gateOk));
  return check("gates", title, problems, `${gateOk.size} cell(s) with a SonarQube gate OK; ${ready} PR(s) marked ready, each after its gate; no merge; ${onlineText(online)}`);
}

// ---------------------------------------------------------------- 6. integrity

export function checkIntegrity(parsed: ParsedLog): VerifyCheck {
  const title = "Integrity: the log parses fully, events in time order";
  const problems = [...parsed.problems];
  if (parsed.events.length === 0 && problems.length === 0) problems.push("night.jsonl has no events");
  const stamps = times(parsed.events);
  for (let i = 1; i < stamps.length; i++) {
    if ((stamps[i] ?? 0) < (stamps[i - 1] ?? 0)) problems.push(`line ${parsed.lineNumbers[i] ?? "?"}: ${parsed.events[i]?.ts ?? "?"} is earlier than the line before it`);
  }
  return check("integrity", title, problems, `${parsed.events.length} lines parse; every event is in time order`);
}

// ---------------------------------------------------------------- bench (information)

async function fileSize(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size;
  } catch {
    return undefined;
  }
}

export async function checkBench(benchDir: string): Promise<VerifyCheck> {
  const path = join(benchDir, "RESULTS.md");
  const size = await fileSize(path);
  const detail = size === undefined ? `no bench results at ${path} yet` : `bench results: ${path} (${size} bytes)`;
  return { id: "bench", title: "Bench results (information)", required: false, status: "info", detail, problems: [] };
}

// ---------------------------------------------------------------- loading

/** The newest runs/<YYYY-MM-DD>/ that holds a night.jsonl. */
export async function latestNightDir(runsRoot: string): Promise<string> {
  let names: string[];
  try {
    names = await readdir(runsRoot);
  } catch {
    throw new VerifyError(`no ${runsRoot} folder; pass the night's folder, e.g. runs/2026-12-21`);
  }
  for (const name of names.filter((entry) => /^\d{4}-\d{2}-\d{2}$/.test(entry)).sort((a, b) => b.localeCompare(a))) {
    if ((await fileSize(join(runsRoot, name, "night.jsonl"))) !== undefined) return join(runsRoot, name);
  }
  throw new VerifyError(`no night with a night.jsonl under ${runsRoot}`);
}

async function snapshotJournal(dir: string): Promise<JournalEntry[] | undefined> {
  const snapshot = join(dir, SNAPSHOT_DIR);
  if ((await fileSize(join(snapshot, "journal.jsonl"))) === undefined) return undefined;
  return new Journal(snapshot).entries();
}

export interface VerifyOptions {
  online?: OnlineChecker | undefined;
  /** Default: bench/ beside the runs folder. */
  benchDir?: string | undefined;
}

async function readOnline(cells: readonly string[], checker: OnlineChecker | undefined): Promise<OnlineResult> {
  if (cells.length === 0) return { kind: "not_checked", reason: "no PR in the log" };
  if (checker === undefined) return { kind: "not_checked", reason: "no GitHub access configured (set PATIENT_REPO)" };
  try {
    return await checker(cells);
  } catch (error) {
    return { kind: "not_checked", reason: (error as Error).message };
  }
}

/** Reads runs/<night>/ and runs every check. Throws VerifyError only when there is no log to read. */
export async function verifyNight(dir: string, options: VerifyOptions = {}): Promise<VerifyReport> {
  let text: string;
  try {
    text = await readFile(join(dir, "night.jsonl"), "utf8");
  } catch {
    throw new VerifyError(`no night.jsonl in ${dir}`);
  }
  const parsed = parseNightLog(text);
  const { events } = parsed;
  const state = await readJson<NightState>(join(dir, SNAPSHOT_DIR, "night.json")).catch(() => undefined);
  const journal = await snapshotJournal(dir);
  const online = await readOnline([...prsByCell(events).keys()], options.online);
  const checks = [
    checkDuration(events, passInterval(events, state)),
    checkUnattended(events),
    checkResume(events, journal),
    checkIdempotence(events, online),
    checkGates(events, online),
    checkIntegrity(parsed),
    await checkBench(options.benchDir ?? join(dirname(dirname(dir)), "bench")),
  ];
  const night = events[0]?.night;
  return { dir, ...(night === undefined ? {} : { night }), ok: checks.every((item) => !item.required || item.status === "pass"), checks, online };
}

// ---------------------------------------------------------------- output

const STATUS_TEXT: Record<VerifyCheck["status"], string> = { pass: "PASS", fail: "FAIL", info: "info" };

export function verifyTable(report: VerifyReport): string {
  const required = report.checks.filter((item) => item.required);
  const passed = required.filter((item) => item.status === "pass").length;
  const rows = report.checks.map((item, index) => `| ${index + 1} | ${item.title} | ${STATUS_TEXT[item.status]} | ${item.detail.replaceAll("|", "/")} |`);
  const night = report.night === undefined ? "" : ` (night ${report.night})`;
  return [
    `sternway verify ${report.dir}${night}`,
    "",
    "| # | Check | Result | Detail |",
    "|---|---|---|---|",
    ...rows,
    "",
    `${report.ok ? "PASS" : "FAIL"}: ${passed} of ${required.length} required checks passed`,
    "",
  ].join("\n");
}
