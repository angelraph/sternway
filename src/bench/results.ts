// bench/RESULTS.md and the summary files of both tracks. Rendering is pure; every case is listed, failures included.
import { join } from "node:path";
import type { TraceOrigin } from "../types.js";
import { headline, traceHeadline, type CaseResult, type Headline, type LineRangeScore, type ProbeVerdict, type RangeVerdict, type TraceHeadline } from "./score.js";

export const RESULTS_MD = "RESULTS.md";

export interface BenchSummary {
  date: string;
  headline: Headline;
  cases: CaseResult[];
}

export interface TraceLineResult extends LineRangeScore {
  line: string;
  advisoryRange: string;
  patchedVersions: string | null;
  sternway: { introduced?: string; fixed?: string };
  probes: Record<string, ProbeVerdict>;
}

export interface TraceCaseResult {
  id: string;
  kind: "advisory" | "control";
  advisoryId?: string;
  fixPr: number;
  fixCommit: string;
  status: "ran" | "not_run" | "error";
  reason?: string;
  origin?: TraceOrigin | "unknown";
  lines: TraceLineResult[];
  verdict?: RangeVerdict;
  controlPassed?: boolean;
  originFiles?: string[];
}

export interface TraceSummary {
  date: string;
  headline: TraceHeadline;
  cases: TraceCaseResult[];
}

export function benchSummary(date: string, cases: CaseResult[]): BenchSummary {
  return { date, headline: headline(cases), cases };
}

export function traceSummary(date: string, cases: TraceCaseResult[]): TraceSummary {
  return { date, headline: traceHeadline(cases), cases };
}

/** runs/<night>/bench.json: the fields the Purser reads (report split only). */
export function purserBench(summary: BenchSummary, resultsPath: string): Record<string, unknown> {
  const h = summary.headline;
  return {
    cases: h.cases,
    exposureCorrect: h.exposureAgreed,
    backportsAccepted: h.behaviourMatched,
    handMade: h.handMade,
    medianSizeRatio: h.medianSizeRatio,
    medianCostUsd: h.medianCostUsd,
    results: resultsPath.replaceAll("\\", "/"),
  };
}

// ---------------------------------------------------------------- formatting

function cell(text: string): string {
  const flat = text.replaceAll("|", "\\|").replaceAll("\r", " ").replaceAll("\n", " ").trim();
  return flat.length > 140 ? `${flat.slice(0, 137)}...` : flat;
}

function yesNo(value: boolean | null): string {
  if (value === null) return "n/a";
  return value ? "yes" : "no";
}

function ratio(value: number | null): string {
  return value === null ? "n/a" : value.toFixed(2);
}

function usd(value: number | null): string {
  return value === null ? "n/a" : `$${value.toFixed(2)}`;
}

function gate(result: CaseResult): string {
  if (result.score.gate_ok === "not_checked") return "not checked";
  return result.score.gate_ok ? "OK" : "failed";
}

function sternwayColumn(result: CaseResult): string {
  if (result.status !== "ran") return result.status === "error" ? "error" : "not run";
  const s = result.sternway;
  if (s === undefined) return "n/a";
  const exposure = s.exposure === undefined || s.exposure === s.result ? "" : ` (${s.exposure})`;
  return s.refusal === undefined ? `${s.result}${exposure}` : `${s.result} ${s.refusal.code}${exposure}`;
}

function noteColumn(result: CaseResult): string {
  if (result.reason !== undefined) return result.reason;
  return result.sternway?.refusal?.detail ?? "";
}

const CASE_HEADER = [
  "| Case | Kind | Source PR | Human PR | Status | Sternway | Exposure agrees | Tests green | Behaviour match | Gate | Size ratio | Files Jaccard | Cost | Minutes | Note |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
];

function caseRow(result: CaseResult): string {
  const human = result.humanBackportPr === undefined ? "none" : `#${result.humanBackportPr}`;
  const status = result.status === "ran" ? "ran" : result.status.replace("_", " ");
  const columns = [
    result.id,
    result.kind,
    `#${result.sourcePr}`,
    human,
    status,
    sternwayColumn(result),
    yesNo(result.score.exposure_agrees),
    yesNo(result.score.tests_green),
    yesNo(result.score.behaviour_match),
    gate(result),
    ratio(result.score.size_ratio),
    ratio(result.score.files_jaccard),
    usd(result.score.cost_usd),
    result.score.minutes.toFixed(1),
    noteColumn(result),
  ];
  return `| ${columns.map(cell).join(" | ")} |`;
}

function caseTable(results: readonly CaseResult[]): string[] {
  return [...CASE_HEADER, ...results.map(caseRow)];
}

function headlineLine(h: Headline): string {
  return (
    `**Headline (report split, N = ${h.cases}):** exposure agreement **${h.exposureAgreed}/${h.cases}**, ` +
    `behavioural match on hand-made backports **${h.behaviourMatched}/${h.handMade}**, ` +
    `median size ratio **${ratio(h.medianSizeRatio)}**, median cost **${usd(h.medianCostUsd)}**.`
  );
}

function benchSection(summary: BenchSummary | undefined): string[] {
  if (summary === undefined) return ["## BackportBench", "", "Not run yet.", ""];
  const report = summary.cases.filter((result) => result.split === "report");
  const dev = summary.cases.filter((result) => result.split === "dev");
  const lines = [
    `## BackportBench (${summary.date})`,
    "",
    headlineLine(summary.headline),
    "",
    'Every report case is listed and counted, failures and cases that could not run included. A gate that was "not checked" is never counted as a pass.',
    "",
    ...caseTable(report),
    "",
  ];
  if (dev.length > 0) lines.push("### Dev set", "", "_dev set, used for tuning, not in the headline_", "", ...caseTable(dev), "");
  return lines;
}

const VERDICT_TEXT: Record<RangeVerdict, string> = {
  range_exact: "exact",
  range_tighter_proven: "tighter (proven)",
  range_wider_proven: "wider (proven): possible advisory correction",
  unknown: "unknown",
};

function originText(origin: TraceCaseResult["origin"]): string {
  if (origin === undefined || origin === "unknown") return "unknown";
  const pr = origin.pr === undefined ? "" : ` (#${origin.pr})`;
  return `${origin.sha.slice(0, 12)}${pr}`;
}

function advisoryRows(result: TraceCaseResult): string[] {
  const name = result.advisoryId ?? result.id;
  if (result.status !== "ran" || result.lines.length === 0) {
    const status = result.status === "ran" ? "unknown" : result.status.replace("_", " ");
    return [`| ${[name, "", "", "", "", "", status, result.reason ?? ""].map(cell).join(" | ")} |`];
  }
  return result.lines.map((line) => {
    const columns = [name, line.line, line.advisoryRange, line.patchedVersions ?? "n/a", line.sternway.introduced ?? "not affected", line.sternway.fixed ?? "n/a", VERDICT_TEXT[line.verdict], line.reason ?? ""];
    return `| ${columns.map(cell).join(" | ")} |`;
  });
}

function controlRow(result: TraceCaseResult): string {
  const passed = result.status === "ran" ? yesNo(result.controlPassed ?? false) : result.status.replace("_", " ");
  const columns = [result.id, "#" + String(result.fixPr), originText(result.origin), passed, result.reason ?? ""];
  return `| ${columns.map(cell).join(" | ")} |`;
}

function traceSection(summary: TraceSummary | undefined): string[] {
  if (summary === undefined) return ["## TraceBench", "", "Not run yet.", ""];
  const h = summary.headline;
  const advisories = summary.cases.filter((result) => result.kind === "advisory");
  const controls = summary.cases.filter((result) => result.kind === "control");
  return [
    `## TraceBench (${summary.date})`,
    "",
    `On ${h.advisories} published advisories, Sternway reproduced the affected range exactly in ${h.exact}, proved a tighter range in ${h.tighter}, ` +
      `and found ${h.wider} where versions are affected but not listed (possible advisory corrections). Unknown: ${h.unknown}. ` +
      `Controls: ${h.controlsPassed}/${h.controls} found an origin whose PR touches the fix's files.`,
    "",
    "Wider-proven ranges are possible advisory corrections, reported responsibly to the maintainers; they are never presented as attacks.",
    "",
    "| Advisory | Line | Advisory range | Patched | Sternway introduced | Sternway fixed | Verdict | Note |",
    "|---|---|---|---|---|---|---|---|",
    ...advisories.flatMap(advisoryRows),
    "",
    "### Controls (non-security fixes)",
    "",
    "| Control | Fix PR | Origin | Origin PR touches the fix's files | Note |",
    "|---|---|---|---|---|",
    ...controls.map(controlRow),
    "",
  ];
}

/** bench/RESULTS.md from the newest summary of each track. */
export function renderResults(bench: BenchSummary | undefined, trace: TraceSummary | undefined): string {
  return ["# Sternway bench results", "", ...benchSection(bench), ...traceSection(trace)].join("\n");
}

export function resultsMdPath(benchDir: string): string {
  return join(benchDir, RESULTS_MD);
}
