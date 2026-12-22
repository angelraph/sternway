// The morning report's facts, built only from runs/<night>/night.jsonl, the cell checkpoints in state/cells, the
// Herald's runs/<night>/advisories and the line.health events. No model, no network: every number is counted here.
import { readFile, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { RepoRef } from "../adapters/github.js";
import type { OsvRecord } from "../advisory/osv.js";
import { ADVISORIES_DIR, advisoryRelativePath } from "../advisory/paths.js";
import { lineRange } from "../crew/herald.js";
import { sourcePrUrl } from "../crew/registrar.js";
import { CheckpointStore } from "../durability/checkpoint.js";
import { isMissingFile, parseJsonLines } from "../durability/fsutil.js";
import { formatIst } from "../durability/runlog.js";
import type { Cell, CellStatus, LineName, NightLogLine } from "../types.js";

export const SYMBOLS = {
  not_affected: "✅",
  backported: "🔴→🟢",
  refused: "⛔",
  unknown: "❓",
  waiting: "⏳",
} as const;
export type CellSymbol = (typeof SYMBOLS)[keyof typeof SYMBOLS];

export interface Link {
  text: string;
  url: string;
}

export interface MatrixCell {
  symbol: CellSymbol;
  status: CellStatus;
  /** The draft PR, or the evidence when there is none. */
  link: Link;
}

export interface MatrixRow {
  pr: number;
  title: string;
  prUrl: string;
  cells: Partial<Record<LineName, MatrixCell>>;
}

export interface ReportCounts {
  fixes: number;
  lines: number;
  affected: number;
  backported: number;
  refused: number;
  notAffected: number;
  unknown: number;
  waiting: number;
  passes: number;
  heartbeats: number;
}

export interface OriginFact {
  pr: number;
  title: string;
  /** Known origin (PR and release when found), or unknown with the Tracer's reason. */
  origin: { sha: string; pr?: number; url?: string; introducedIn?: string } | { unknown: string };
  probes: number;
  /** Per line, as the advisory states it, e.g. "5.x >=5.1.0 (fix unreleased); 4.x not affected". */
  ranges: string;
  osvPath: string;
}

export interface IncidentFact {
  /** HH:MM in Asia/Kolkata. */
  time: string;
  text: string;
}

export type GateState = "passed" | "failed" | "unknown" | "not checked";

export interface LineHealthFact {
  line: LineName;
  gate: GateState;
  /** Failed conditions, or why the gate is unknown. */
  detail?: string;
  /** Fixes affected on the line and not backported yet. */
  behind: number;
  /** Draft PRs waiting for review. */
  open: number;
}

export interface ReportFacts {
  night: string;
  lines: LineName[];
  counts: ReportCounts;
  matrix: MatrixRow[];
  origins: OriginFact[];
  incidents: IncidentFact[];
  health: LineHealthFact[];
  /** Sum of the Wright attempts' Tirion costs tonight, in USD, rounded to cents. */
  costUsd: number;
  bench: { exposure: string; match: string } | "not run tonight";
}

export interface FactsInput {
  /** runs/<night>. */
  runDir: string;
  stateRoot: string;
  /** Config line order. */
  lines: readonly LineName[];
  repo: RepoRef;
  /** config.upstream: where the fixes were merged; builds the fix and origin links. */
  upstream?: string | undefined;
  /** BackportBench results, first found wins; defaults to runs/<night>/bench.json, then bench/results.json. */
  benchPaths?: readonly string[];
}

// ---------------------------------------------------------------- reading

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

export async function readNightEvents(runDir: string): Promise<NightLogLine[]> {
  const text = await readText(join(runDir, "night.jsonl"));
  return text === undefined ? [] : (parseJsonLines(text) as NightLogLine[]);
}

const isOpen = (cell: Cell): boolean => cell.status === "queued" || cell.status === "running";
const isUnknown = (cell: Cell): boolean => cell.exposure === "unknown" || cell.refusal?.code === "EXPOSURE_UNKNOWN";
const isRefused = (cell: Cell): boolean => (cell.status === "refused" || cell.status === "needs_human") && !isUnknown(cell);

/** The cells of tonight: every cell with an event in the log, and every cell still open. */
async function nightCells(stateRoot: string, events: readonly NightLogLine[]): Promise<Cell[]> {
  const seen = new Set(events.flatMap((line) => (line.cell === undefined ? [] : [line.cell])));
  const checkpoints = await new CheckpointStore(stateRoot).list();
  return checkpoints.map((checkpoint) => checkpoint.cell).filter((cell) => seen.has(cell.id) || isOpen(cell));
}

// ---------------------------------------------------------------- the matrix (pure)

export function symbolOf(cell: Cell): CellSymbol {
  if (cell.status === "backported") return SYMBOLS.backported;
  if (cell.status === "not_affected") return SYMBOLS.not_affected;
  if (isUnknown(cell)) return SYMBOLS.unknown;
  if (isRefused(cell)) return SYMBOLS.refused;
  return SYMBOLS.waiting;
}

function slashes(path: string): string {
  return path.replaceAll("\\", "/");
}

function linkOf(cell: Cell): Link {
  if (cell.pr !== undefined) return { text: `#${cell.pr.number}`, url: cell.pr.url };
  return { text: "evidence", url: slashes(cell.verify?.evidencePath ?? cell.evidenceDir) };
}

/** Fix rows in PR order; each row has the fix's cells by line. */
export function buildMatrix(cells: readonly Cell[], repo: RepoRef, upstream?: string): MatrixRow[] {
  const rows = new Map<number, MatrixRow>();
  for (const cell of cells) {
    const row = rows.get(cell.fix.pr) ?? { pr: cell.fix.pr, title: cell.fix.title, prUrl: sourcePrUrl(repo, cell.fix.pr, upstream), cells: {} };
    row.cells[cell.line] = { symbol: symbolOf(cell), status: cell.status, link: linkOf(cell) };
    rows.set(cell.fix.pr, row);
  }
  return [...rows.values()].sort((a, b) => a.pr - b.pr);
}

export function countCells(cells: readonly Cell[], lines: readonly LineName[], events: readonly NightLogLine[]): ReportCounts {
  const count = (test: (cell: Cell) => boolean): number => cells.filter(test).length;
  return {
    fixes: new Set(cells.map((cell) => cell.fix.pr)).size,
    lines: lines.length,
    affected: count((cell) => cell.exposure === "affected"),
    backported: count((cell) => cell.status === "backported"),
    refused: count(isRefused),
    notAffected: count((cell) => cell.status === "not_affected"),
    unknown: count(isUnknown),
    waiting: count(isOpen),
    passes: events.filter((line) => line.event === "pass.started").length,
    heartbeats: events.filter((line) => line.event === "pass.heartbeat").length,
  };
}

// ---------------------------------------------------------------- incidents (pure)

export function istTime(ts: string): string {
  return formatIst(new Date(ts)).slice(11, 16);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function retryReason(data: Record<string, unknown>, gate: Record<string, unknown> | undefined): string {
  if (data.gate === "ERROR") {
    const conditions = Number(gate?.failedConditions ?? 0);
    const issues = Number(gate?.issues ?? 0);
    return `SonarQube gate failed (${plural(conditions, "failed condition", "failed conditions")}, ${plural(issues, "open issue", "open issues")})`;
  }
  return `tests ${text(data.tests) ?? "failed"}`;
}

/** The incident text of one log line, or undefined when the line is not an incident. */
function incidentText(line: NightLogLine, gates: Map<string, Record<string, unknown>>): string | undefined {
  const data = line.data ?? {};
  switch (line.event) {
    case "process.resumed":
      return line.cell === undefined
        ? `process restarted; the night resumed at pass ${line.pass}.`
        : `process restarted; ${line.cell} resumed at step ${text(data.fromStep) ?? "unknown"}, finished steps were not run again.`;
    case "step.retry":
      return `${line.cell ?? "a cell"}: ${retryReason(data, gates.get(line.cell ?? ""))}. Sent back to Tirion once.`;
    case "cell.error":
    case "pass.error":
      return `${line.cell ?? "pass " + String(line.pass)} failed: ${text(data.message) ?? "unknown error"}.`;
    case "pass.late":
      return `pass ${line.pass} started ${Math.round(Number(data.lateByMs ?? 0) / 60_000)} min late.`;
    case "night.end":
      return data.reason === undefined ? undefined : `night ended: ${text(data.reason)} (it was not running when its hours ran out).`;
    default:
      return undefined;
  }
}

/** Incidents in time order: resumes, retries, errors, late passes, the night's end reason, and tonight's refusals. */
export function buildIncidents(events: readonly NightLogLine[], cells: readonly Cell[]): IncidentFact[] {
  const gates = new Map<string, Record<string, unknown>>();
  const lastSeen = new Map<string, string>();
  const found: { ts: string; text: string }[] = [];
  for (const line of events) {
    if (line.cell !== undefined) lastSeen.set(line.cell, line.ts);
    if (line.event === "step.gate" && line.agent === "Assayer" && line.cell !== undefined) gates.set(line.cell, line.data ?? {});
    const incident = incidentText(line, gates);
    if (incident !== undefined) found.push({ ts: line.ts, text: incident });
  }
  for (const cell of cells) {
    if (cell.refusal === undefined || cell.status === "not_affected" || isOpen(cell)) continue;
    const detail = cell.refusal.detail.trim();
    const end = detail.endsWith(".") ? "" : ".";
    found.push({ ts: lastSeen.get(cell.id) ?? cell.updatedAt, text: `${cell.id} refused: ${cell.refusal.code}. ${detail}${end}` });
  }
  return found.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)).map((incident) => ({ time: istTime(incident.ts), text: incident.text }));
}

// ---------------------------------------------------------------- line health (pure)

function gateOf(line: LineName, events: readonly NightLogLine[]): Pick<LineHealthFact, "gate" | "detail"> {
  const last = events.findLast((event) => event.event === "line.health" && event.data?.line === line)?.data;
  if (last === undefined) return { gate: "not checked" };
  if (last.status === "OK") return { gate: "passed" };
  if (last.status === "ERROR") return { gate: "failed", detail: plural(Number(last.failedConditions ?? 0), "condition", "conditions") };
  return { gate: "unknown", detail: text(last.reason) ?? "no reason given" };
}

export function buildHealth(lines: readonly LineName[], cells: readonly Cell[], events: readonly NightLogLine[]): LineHealthFact[] {
  return lines.map((line) => {
    const onLine = cells.filter((cell) => cell.line === line);
    return {
      line,
      ...gateOf(line, events),
      behind: new Set(onLine.filter((cell) => cell.exposure === "affected" && cell.status !== "backported").map((cell) => cell.fix.pr)).size,
      open: onLine.filter((cell) => cell.pr !== undefined).length,
    };
  });
}

/** Tirion's cost tonight: the costUsd of every Wright attempt in the log, rounded to cents. */
export function nightCost(events: readonly NightLogLine[]): number {
  const total = events
    .filter((line) => line.agent === "Wright" && line.event === "step.attempt")
    .reduce((sum, line) => sum + (typeof line.data?.costUsd === "number" ? line.data.costUsd : 0), 0);
  return Math.round(total * 100) / 100;
}

// ---------------------------------------------------------------- origins and bench

function originOf(facts: OsvRecord["database_specific"]["sternway"], repo: RepoRef, upstream: string | undefined): OriginFact["origin"] {
  const origin = facts.origin;
  if ("unknown" in origin) return { unknown: origin.reason };
  return {
    sha: origin.sha,
    ...(origin.pr === undefined ? {} : { pr: origin.pr, url: sourcePrUrl(repo, origin.pr, upstream) }),
    ...(origin.introducedIn === undefined ? {} : { introducedIn: origin.introducedIn }),
  };
}

/** One origin per advisory the Herald wrote tonight, in PR order. */
export async function readOrigins(runDir: string, repo: RepoRef, titles: ReadonlyMap<number, string>, upstream?: string): Promise<OriginFact[]> {
  let names: string[];
  try {
    names = await readdir(join(runDir, ADVISORIES_DIR));
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
  const prs = names
    .filter((name) => name.endsWith(".osv.json"))
    .map((name) => Number(name.slice(0, -".osv.json".length)))
    .filter((pr) => Number.isInteger(pr) && pr > 0)
    .sort((a, b) => a - b);
  const origins: OriginFact[] = [];
  for (const pr of prs) {
    const record = JSON.parse((await readText(join(runDir, ADVISORIES_DIR, `${pr}.osv.json`))) ?? "{}") as OsvRecord;
    const facts = record.database_specific.sternway;
    origins.push({
      pr,
      title: titles.get(pr) ?? record.summary,
      origin: originOf(facts, repo, upstream),
      probes: facts.bisect.probes,
      ranges: Object.entries(facts.lines).map(([line, lineFacts]) => lineRange(line, lineFacts, record)).join("; "),
      osvPath: advisoryRelativePath(runDir, pr),
    });
  }
  return origins;
}

function isBenchScore(value: unknown): value is { cases: number; exposureCorrect: number; backportsAccepted: number } {
  if (typeof value !== "object" || value === null) return false;
  const { cases, exposureCorrect, backportsAccepted } = value as Record<string, unknown>;
  return typeof cases === "number" && cases > 0 && typeof exposureCorrect === "number" && typeof backportsAccepted === "number";
}

export async function readBench(paths: readonly string[]): Promise<ReportFacts["bench"]> {
  for (const path of paths) {
    const raw = await readText(path);
    if (raw === undefined) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      continue;
    }
    if (isBenchScore(value)) {
      // BackportBench writes handMade: the behavioural match is over the hand-made backports, not every case.
      const handMade = (value as { handMade?: unknown }).handMade;
      const matchOf = typeof handMade === "number" ? handMade : value.cases;
      return { exposure: `${value.exposureCorrect}/${value.cases}`, match: `${value.backportsAccepted}/${matchOf}` };
    }
  }
  return "not run tonight";
}

// ---------------------------------------------------------------- all facts

export async function buildReportFacts(input: FactsInput): Promise<ReportFacts> {
  const events = await readNightEvents(input.runDir);
  const cells = await nightCells(input.stateRoot, events);
  const matrix = buildMatrix(cells, input.repo, input.upstream);
  return {
    night: basename(input.runDir),
    lines: [...input.lines],
    counts: countCells(cells, input.lines, events),
    matrix,
    origins: await readOrigins(input.runDir, input.repo, new Map(matrix.map((row) => [row.pr, row.title])), input.upstream),
    incidents: buildIncidents(events, cells),
    health: buildHealth(input.lines, cells, events),
    costUsd: nightCost(events),
    bench: await readBench(input.benchPaths ?? [join(input.runDir, "bench.json"), join("bench", "results.json")]),
  };
}
