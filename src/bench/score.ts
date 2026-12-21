// BackportBench and TraceBench scoring (docs/BENCH.md). Pure: no network, no files, no clock.
import { churn, type DiffStats } from "../policy/budget.js";
import type { Exposure, RefusalCode } from "../types.js";
import type { BenchCase } from "./cases.js";
import { compareVersions, parseRange, parseVersion, satisfies, type Version } from "./semver.js";

// ---------------------------------------------------------------- BackportBench

/** What Sternway did on the replay, read from the cell it left. */
export interface SternwayOutcome {
  exposure?: Exposure;
  /** backported: the result branch passed verify. unfinished: the run stopped before a decision. */
  result: "backported" | "not_affected" | "refused" | "needs_human" | "unfinished";
  refusal?: { code: RefusalCode; detail: string };
  /** The fix's tests on Sternway's branch (the Assayer's green run); undefined when there is no branch to test. */
  testsGreen?: boolean;
}

export type GateObservation = { status: "OK" | "ERROR" } | { status: "not_checked"; reason: string };

/** Everything the replay observed for one case; the input of scoreCase. */
export interface CaseObservation {
  id: string;
  kind: BenchCase["kind"];
  split: BenchCase["split"];
  line: string;
  sourcePr: number;
  humanBackportPr?: number;
  /** not_run: the case could not run (missing SHA, no runnable test); error: the run threw. Both count in N. */
  status: "ran" | "not_run" | "error";
  reason?: string;
  sternway?: SternwayOutcome;
  /**
   * The human backport's own test files on Sternway's branch; undefined when not checked (no branch, none case). A
   * reason instead of `passed`: nothing ran (no test file, or the dependency setup failed).
   */
  behaviour?: { files: string[]; passed: boolean } | { files: string[]; reason: string };
  gate: GateObservation;
  diff?: { sternway: DiffStats; human?: DiffStats };
  costUsd: number;
  minutes: number;
}

export interface CaseScore {
  exposure_agrees: boolean;
  tests_green: boolean | null;
  behaviour_match: boolean | null;
  gate_ok: boolean | "not_checked";
  size_ratio: number | null;
  files_jaccard: number | null;
  cost_usd: number;
  minutes: number;
}

export interface CaseResult extends CaseObservation {
  score: CaseScore;
}

/**
 * affected where a human backported; not_affected where none did. A refusal (with its evidence, the detail) agrees
 * only when the human did not backport either, and only when Sternway did not claim the line affected.
 */
export function exposureAgrees(kind: BenchCase["kind"], sternway: SternwayOutcome | undefined): boolean {
  if (sternway === undefined) return false;
  if (kind !== "none") return sternway.exposure === "affected";
  if (sternway.exposure === "not_affected") return true;
  return sternway.exposure !== "affected" && sternway.refusal !== undefined && sternway.refusal.detail.trim() !== "";
}

/** Sternway's churn over the human's; null when either side has no diff to compare. */
export function sizeRatio(sternway: DiffStats | undefined, human: DiffStats | undefined): number | null {
  if (sternway === undefined || human === undefined || churn(human) === 0) return null;
  return churn(sternway) / churn(human);
}

export function filesJaccard(a: readonly string[] | undefined, b: readonly string[] | undefined): number | null {
  if (a === undefined || b === undefined) return null;
  const left = new Set(a);
  const right = new Set(b);
  const union = new Set([...left, ...right]);
  if (union.size === 0) return null;
  const shared = [...left].filter((file) => right.has(file)).length;
  return shared / union.size;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[mid - 1] ?? 0) + upper) / 2;
}

function behaviourMatch(observation: CaseObservation): boolean | null {
  if (observation.kind === "none" || observation.behaviour === undefined) return null;
  return "passed" in observation.behaviour ? observation.behaviour.passed : null;
}

export function scoreCase(observation: CaseObservation): CaseResult {
  const ran = observation.status === "ran";
  const diff = ran ? observation.diff : undefined;
  const score: CaseScore = {
    exposure_agrees: ran && exposureAgrees(observation.kind, observation.sternway),
    tests_green: ran ? (observation.sternway?.testsGreen ?? null) : null,
    behaviour_match: ran ? behaviourMatch(observation) : null,
    gate_ok: observation.gate.status === "not_checked" ? "not_checked" : observation.gate.status === "OK",
    size_ratio: sizeRatio(diff?.sternway, diff?.human),
    files_jaccard: diff?.human === undefined ? null : filesJaccard(diff.sternway.files, diff.human.files),
    cost_usd: observation.costUsd,
    minutes: observation.minutes,
  };
  return { ...observation, score };
}

export interface Headline {
  /** Report-split cases, every one counted (not run and errors included). */
  cases: number;
  exposureAgreed: number;
  handMade: number;
  behaviourMatched: number;
  medianSizeRatio: number | null;
  medianCostUsd: number | null;
}

/** The headline numbers: report split only; the dev set never counts. */
export function headline(results: readonly CaseResult[]): Headline {
  const report = results.filter((result) => result.split === "report");
  const hand = report.filter((result) => result.kind === "hand");
  return {
    cases: report.length,
    exposureAgreed: report.filter((result) => result.score.exposure_agrees).length,
    handMade: hand.length,
    behaviourMatched: hand.filter((result) => result.score.behaviour_match === true).length,
    medianSizeRatio: median(report.flatMap((result) => (result.score.size_ratio === null ? [] : [result.score.size_ratio]))),
    medianCostUsd: median(report.filter((result) => result.status === "ran").map((result) => result.score.cost_usd)),
  };
}

// ---------------------------------------------------------------- TraceBench

export type ProbeVerdict = "red" | "green" | "skip";
export type RangeVerdict = "range_exact" | "range_tighter_proven" | "range_wider_proven" | "unknown";

export interface LineRangeInput {
  /** Released versions on the line (tag names; a leading "v" is fine). */
  tags: readonly string[];
  advisoryRange: string;
  /** Sternway's range: affected from `introduced` up to, not including, `fixed`. No introduced: not affected. */
  sternway: { introduced?: string; fixed?: string };
  /** The fix's test per version, as probed. */
  probes: Readonly<Record<string, ProbeVerdict>>;
}

export interface LineRangeScore {
  verdict: RangeVerdict;
  /** Versions Sternway calls affected that the advisory leaves out. */
  extra: string[];
  /** Versions the advisory lists that Sternway calls not affected. */
  excluded: string[];
  reason?: string;
}

function probeOf(probes: LineRangeInput["probes"], version: Version): ProbeVerdict | undefined {
  const plain = `${version.major}.${version.minor}.${version.patch}`;
  return probes[plain] ?? probes[`v${plain}`];
}

function inSternway(version: Version, introduced: Version | undefined, fixed: Version | undefined): boolean {
  if (introduced === undefined || compareVersions(version, introduced) < 0) return false;
  return fixed === undefined || compareVersions(version, fixed) < 0;
}

function label(version: Version): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

/**
 * Compares Sternway's range with the advisory's over the line's released versions. Exact: the same versions.
 * Wider proven: Sternway adds versions and every one of them is red. Tighter proven: Sternway drops versions and
 * every one of them is green. Anything not proven by a probe is unknown; a range is never guessed.
 */
export function compareLineRange(input: LineRangeInput): LineRangeScore {
  const range = parseRange(input.advisoryRange);
  if (range === undefined) return { verdict: "unknown", extra: [], excluded: [], reason: `unreadable advisory range "${input.advisoryRange}"` };
  const introduced = input.sternway.introduced === undefined ? undefined : parseVersion(input.sternway.introduced);
  const fixed = input.sternway.fixed === undefined ? undefined : parseVersion(input.sternway.fixed);
  const versions = input.tags.flatMap((tag) => parseVersion(tag) ?? []).sort(compareVersions);
  const extraVersions = versions.filter((version) => inSternway(version, introduced, fixed) && !satisfies(version, range));
  const excludedVersions = versions.filter((version) => !inSternway(version, introduced, fixed) && satisfies(version, range));
  const extra = extraVersions.map(label);
  const excluded = excludedVersions.map(label);
  if (extra.length === 0 && excluded.length === 0) return { verdict: "range_exact", extra, excluded };
  if (extra.length > 0) {
    const unproven = extraVersions.filter((version) => probeOf(input.probes, version) !== "red").map(label);
    if (unproven.length === 0) return { verdict: "range_wider_proven", extra, excluded };
    return { verdict: "unknown", extra, excluded, reason: `wider than the advisory, but not proven red on ${unproven.join(", ")}` };
  }
  const unproven = excludedVersions.filter((version) => probeOf(input.probes, version) !== "green").map(label);
  if (unproven.length === 0) return { verdict: "range_tighter_proven", extra, excluded };
  return { verdict: "unknown", extra, excluded, reason: `tighter than the advisory, but not proven green on ${unproven.join(", ")}` };
}

const VERDICT_RANK: Record<RangeVerdict, number> = { range_wider_proven: 3, unknown: 2, range_tighter_proven: 1, range_exact: 0 };

/** One verdict per case: a proven wider line is the finding; then unknown; then tighter; exact only when all are. */
export function caseVerdict(lines: readonly RangeVerdict[]): RangeVerdict {
  if (lines.length === 0) return "unknown";
  return lines.reduce((worst, verdict) => (VERDICT_RANK[verdict] > VERDICT_RANK[worst] ? verdict : worst), "range_exact");
}

/** A control passes when the origin commit's PR touches at least one of the fix's files. */
export function controlPasses(originFiles: readonly string[], fixFiles: readonly string[]): boolean {
  const fix = new Set(fixFiles);
  return originFiles.some((file) => fix.has(file));
}

export interface TraceHeadline {
  advisories: number;
  exact: number;
  tighter: number;
  wider: number;
  unknown: number;
  controls: number;
  controlsPassed: number;
}

export function traceHeadline(results: readonly { kind: "advisory" | "control"; verdict?: RangeVerdict; controlPassed?: boolean }[]): TraceHeadline {
  const advisories = results.filter((result) => result.kind === "advisory");
  const controls = results.filter((result) => result.kind === "control");
  const count = (verdict: RangeVerdict): number => advisories.filter((result) => (result.verdict ?? "unknown") === verdict).length;
  return {
    advisories: advisories.length,
    exact: count("range_exact"),
    tighter: count("range_tighter_proven"),
    wider: count("range_wider_proven"),
    unknown: count("unknown"),
    controls: controls.length,
    controlsPassed: controls.filter((result) => result.controlPassed === true).length,
  };
}
