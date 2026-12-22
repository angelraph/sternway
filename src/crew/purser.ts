// Purser: writes the morning report from the night's facts (SPEC section 4). A tool-less Omega agent writes only the
// two-sentence opening and the one-line decision; a guard keeps its text to the facts, and deterministic sentences
// stand in whenever it cannot be used. The report goes to runs/<night>/morning-report.md and, when configured, to one
// comment per night on the report issue (idempotent by night id).
import { join } from "node:path";
import { agent, jsonObjectOutput, type OmegaAgent } from "@future-agi/omega-core";
import type { GitHubAdapter, RepoRef } from "../adapters/github.js";
import type { SonarClient } from "../adapters/sonarcloud.js";
import type { SternwayConfig } from "../config.js";
import { writeFileAtomic } from "../durability/fsutil.js";
import type { RunLog } from "../durability/runlog.js";
import { SYMBOLS, buildReportFacts, readNightEvents, type ReportFacts } from "../report/matrix.js";
import { renderMorningReport, type ReportText } from "../report/morning-report.js";
import type { LineName } from "../types.js";
import type { PassContext } from "../workflow/night.js";
import { runOmegaJson, withTimeout, type OmegaClassifierOptions } from "./pilot.js";

export const REPORT_FILE = "morning-report.md";
export const OPENING_MAX_CHARS = 320;
export const DECISION_MAX_CHARS = 200;
const OPENING_MAX_SENTENCES = 2;
const DECISION_MAX_SENTENCES = 1;

// ---------------------------------------------------------------- the guard (pure)

/**
 * The numbers in a text: runs of digits, with one decimal part when a digit follows the point ("0.14", "5" of "5.x").
 * A character loop rather than a regex, so nothing can backtrack (Sonar typescript:S5852).
 */
export function numbersIn(value: string): string[] {
  const found: string[] = [];
  let current = "";
  const flush = (): void => {
    const token = current.endsWith(".") ? current.slice(0, -1) : current;
    if (token !== "") found.push(String(Number(token)));
    current = "";
  };
  for (const char of value) {
    if (char >= "0" && char <= "9") current += char;
    else if (char === "." && current !== "" && !current.includes(".")) current += char;
    else flush();
  }
  flush();
  return found;
}

/** Sentence ends: '.', '!' or '?' followed by whitespace or the end ("5.x" and "$0.14" are not ends). */
export function sentenceCount(value: string): number {
  const text = value.trim();
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    const next = text[index + 1];
    if (".!?".includes(text[index] ?? "") && (next === undefined || next.trim() === "")) count++;
  }
  return text !== "" && !".!?".includes(text.at(-1) ?? "") ? count + 1 : count;
}

export interface TextLimits {
  maxChars: number;
  maxSentences: number;
}

/** Why the model's text cannot be used, or undefined when it can. */
export function rejectText(value: unknown, facts: ReportFacts, limits: TextLimits): string | undefined {
  if (typeof value !== "string" || value.trim() === "") return "empty";
  const text = value.trim();
  if (text.includes("\n")) return "more than one line";
  if (text.length > limits.maxChars) return `longer than ${limits.maxChars} characters`;
  if (sentenceCount(text) > limits.maxSentences) return `more than ${limits.maxSentences} ${limits.maxSentences === 1 ? "sentence" : "sentences"}`;
  const known = new Set(numbersIn(JSON.stringify(facts)));
  const invented = numbersIn(text).filter((number) => !known.has(number));
  return invented.length > 0 ? `numbers not in the facts: ${invented.join(", ")}` : undefined;
}

// ---------------------------------------------------------------- the deterministic sentences (pure)

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function lineList(lines: readonly LineName[]): string {
  if (lines.length <= 1) return lines.join("");
  return `${lines.slice(0, -1).join(", ")} and ${lines.at(-1) ?? ""}`;
}

export function fallbackOpening(facts: ReportFacts): string {
  const c = facts.counts;
  if (c.fixes === 0) return `Good morning. No fixes merged since the last night; ${plural(c.passes, "pass", "passes")} ran and ${c.heartbeats} were heartbeats.`;
  return (
    `Good morning. ${plural(c.fixes, "fix was", "fixes were")} checked against ${lineList(facts.lines)}: ` +
    `${c.affected} affected, ${c.backported} backported as draft PRs, ${c.refused} refused, ${c.notAffected} not affected, ${c.unknown} unknown and ${c.waiting} still waiting.`
  );
}

interface CellRef {
  pr: number;
  line: LineName;
  /** "#101" for a draft PR, "evidence" otherwise. */
  link: string;
}

function firstCell(facts: ReportFacts, test: (status: string, symbol: string) => boolean): CellRef | undefined {
  for (const row of facts.matrix) {
    for (const line of facts.lines) {
      const cell = row.cells[line];
      if (cell !== undefined && test(cell.status, cell.symbol)) return { pr: row.pr, line, link: cell.link.text };
    }
  }
  return undefined;
}

export function fallbackDecision(facts: ReportFacts): string {
  const human = firstCell(facts, (status) => status === "needs_human");
  if (human !== undefined) return `Decide by hand how #${human.pr} should reach ${human.line}, which Sternway could not prove on its own.`;
  const open = facts.health.reduce((sum, line) => sum + line.open, 0);
  const review = firstCell(facts, (status) => status === "backported");
  if (review !== undefined) return `Review the ${plural(open, "draft PR", "draft PRs")} waiting for you, starting with ${review.link} (the backport of #${review.pr} to ${review.line}).`;
  const refused = firstCell(facts, (_status, symbol) => symbol === SYMBOLS.refused);
  if (refused !== undefined) return `Decide whether #${refused.pr} should be backported to ${refused.line} by hand.`;
  return "No decision is needed this morning.";
}

// ---------------------------------------------------------------- the model

/** Gets the facts and an abort signal; resolves with whatever the model answered (checked by the guard). */
export type PurserWriter = (facts: ReportFacts, signal: AbortSignal) => Promise<unknown>;

const PURSER_INSTRUCTIONS = `You write two parts of a maintainer's morning report from the facts you are given as JSON.
"opening": at most 2 sentences that say what happened tonight. "decision": exactly 1 sentence naming the one decision
the maintainer should make. Be plain and factual: no hype, no emoji, no greeting beyond "Good morning.".
Use only numbers that appear in the facts. You have no tools.`;

export const PURSER_OUTPUT = jsonObjectOutput<ReportText>(
  {
    opening: { type: "string", minLength: 1, maxLength: OPENING_MAX_CHARS },
    decision: { type: "string", minLength: 1, maxLength: DECISION_MAX_CHARS },
  },
  { description: "The opening (at most two sentences) and the one decision (one sentence)." },
);

/** The Purser as an Omega agent that can call nothing (tools: []) and keeps no memory. */
export function purserAgent(model: string): OmegaAgent {
  return agent({ id: "sternway-purser", name: "Sternway Purser", instructions: PURSER_INSTRUCTIONS, model, tools: [], output: PURSER_OUTPUT, memory: false, learning: false });
}

export function purserPrompt(facts: ReportFacts): string {
  return `Facts of the night ${facts.night}:\n${JSON.stringify(facts, null, 2)}`;
}

/** The writer through Omega; a missing provider key fails before any network call. */
export function createOmegaPurserWriter(options: OmegaClassifierOptions): PurserWriter {
  return (facts, signal) => runOmegaJson<ReportText>(options, purserAgent(options.model), purserPrompt(facts), signal);
}

export interface ModelText {
  text: ReportText;
  result: "used" | "fallback";
  reason?: string;
}

/** The model's text where the guard accepts it, the deterministic sentence where it does not. */
export async function writeReportText(facts: ReportFacts, writer: PurserWriter | undefined, timeoutMs: number): Promise<ModelText> {
  const fallback = { opening: fallbackOpening(facts), decision: fallbackDecision(facts) };
  if (writer === undefined) return { text: fallback, result: "fallback", reason: "no model configured" };
  let answer: Record<string, unknown>;
  try {
    const value = await withTimeout((signal) => writer(facts, signal), timeoutMs);
    answer = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch (error) {
    return { text: fallback, result: "fallback", reason: error instanceof Error ? error.message : String(error) };
  }
  const openingWhy = rejectText(answer.opening, facts, { maxChars: OPENING_MAX_CHARS, maxSentences: OPENING_MAX_SENTENCES });
  const decisionWhy = rejectText(answer.decision, facts, { maxChars: DECISION_MAX_CHARS, maxSentences: DECISION_MAX_SENTENCES });
  const text: ReportText = {
    opening: openingWhy === undefined ? String(answer.opening).trim() : fallback.opening,
    decision: decisionWhy === undefined ? String(answer.decision).trim() : fallback.decision,
  };
  const reasons = [openingWhy === undefined ? "" : `opening: ${openingWhy}`, decisionWhy === undefined ? "" : `decision: ${decisionWhy}`].filter((why) => why !== "");
  return reasons.length === 0 ? { text, result: "used" } : { text, result: "fallback", reason: reasons.join("; ") };
}

// ---------------------------------------------------------------- line health

export type LineHealthReader = Pick<SonarClient, "projectStatus">;

function failedConditions(conditions: readonly unknown[]): number {
  return conditions.filter((condition) => typeof condition === "object" && condition !== null && (condition as { status?: unknown }).status === "ERROR").length;
}

/** Reads the gate of each line branch (read-only) and logs one line.health event per line. */
export async function checkLineHealth(input: { lines: readonly LineName[]; projectKey: string; sonar?: LineHealthReader; runLog: RunLog; pass: number }): Promise<void> {
  for (const line of input.lines) {
    let data: Record<string, unknown>;
    try {
      if (input.sonar === undefined) throw new Error("no SonarQube client configured");
      const gate = await input.sonar.projectStatus(input.projectKey, { branch: line });
      data =
        gate.status === "OK" || gate.status === "ERROR"
          ? { line, status: gate.status, failedConditions: failedConditions(gate.conditions) }
          : { line, status: "unknown", reason: `SonarQube reports ${gate.status}` };
    } catch (error) {
      data = { line, status: "unknown", reason: error instanceof Error ? error.message : String(error) };
    }
    await input.runLog.log({ event: "line.health", pass: input.pass, agent: "Purser", data });
  }
}

// ---------------------------------------------------------------- the step

export interface PurserDeps {
  config: Pick<SternwayConfig, "lines" | "pilot" | "report" | "upstream">;
  repo: RepoRef;
  stateRoot: string;
  /** The night's run log; its folder runs/<night> holds the facts and receives the report. */
  runLog: RunLog;
  pass?: number;
  /** Without a writer the deterministic sentences are used. */
  writer?: PurserWriter;
  github?: Pick<GitHubAdapter, "postComment">;
  benchPaths?: readonly string[];
}

export interface PurserOutput {
  reportPath: string;
  markdown: string;
  facts: ReportFacts;
  model: ModelText["result"];
  commentUrl?: string;
}

/** The idempotency key of a night's morning comment. */
export function commentKey(night: string): string {
  return `purser:${night}`;
}

/** Builds the facts, writes morning-report.md (atomic) and posts the one comment of the night when configured. */
export async function runPurser(deps: PurserDeps): Promise<PurserOutput> {
  const pass = deps.pass ?? 0;
  const { runLog } = deps;
  const facts = await buildReportFacts({
    runDir: runLog.dir,
    stateRoot: deps.stateRoot,
    lines: deps.config.lines,
    repo: deps.repo,
    upstream: deps.config.upstream,
    ...(deps.benchPaths === undefined ? {} : { benchPaths: deps.benchPaths }),
  });
  const model = await writeReportText(facts, deps.writer, deps.config.pilot.classifierTimeoutSec * 1000);
  await runLog.log({ event: "purser.model", pass, agent: "Purser", data: { result: model.result, ...(model.reason === undefined ? {} : { reason: model.reason }) } });

  const markdown = renderMorningReport(facts, model.text);
  const reportPath = join(runLog.dir, REPORT_FILE);
  await writeFileAtomic(reportPath, markdown);
  await runLog.log({ event: "purser.written", pass, agent: "Purser", data: { path: reportPath } });

  const output: PurserOutput = { reportPath, markdown, facts, model: model.result };
  const issue = deps.config.report.issueNumber;
  if (issue === undefined || deps.github === undefined) {
    const reason = issue === undefined ? "no report.issueNumber in the config" : "no GitHub client";
    await runLog.log({ event: "purser.comment", pass, agent: "Purser", data: { result: "skipped", reason } });
    return output;
  }
  const comment = await deps.github.postComment(deps.repo, issue, markdown, commentKey(facts.night));
  await runLog.log({ event: "purser.comment", pass, agent: "Purser", data: { result: "posted", issue, url: comment.url } });
  return { ...output, commentUrl: comment.url };
}

export interface PurserHookOptions {
  config: Pick<SternwayConfig, "lines" | "pilot" | "report" | "sonar" | "upstream">;
  repo: RepoRef;
  stateRoot: string;
  sonar?: LineHealthReader;
  writer?: PurserWriter;
  github?: Pick<GitHubAdapter, "postComment">;
  benchPaths?: readonly string[];
}

/** When to read the line gates: always (end of night), or only when the night has no line.health yet (a rerun). */
export interface PurserRunOptions {
  lineHealth?: "always" | "if-missing";
}

export type PurserHook = (ctx: PassContext, options?: PurserRunOptions) => Promise<PurserOutput>;

/** The night's end-of-night hook: line health, then the Purser, into the run log's night folder. */
export function createPurser(options: PurserHookOptions): PurserHook {
  return async (ctx, runOptions = {}) => {
    const known = runOptions.lineHealth === "if-missing" && (await readNightEvents(ctx.runLog.dir)).some((line) => line.event === "line.health");
    if (!known) {
      await checkLineHealth({ lines: options.config.lines, projectKey: options.config.sonar.projectKey, runLog: ctx.runLog, pass: ctx.pass, ...(options.sonar === undefined ? {} : { sonar: options.sonar }) });
    }
    return runPurser({
      config: options.config,
      repo: options.repo,
      stateRoot: options.stateRoot,
      runLog: ctx.runLog,
      pass: ctx.pass,
      ...(options.writer === undefined ? {} : { writer: options.writer }),
      ...(options.github === undefined ? {} : { github: options.github }),
      ...(options.benchPaths === undefined ? {} : { benchPaths: options.benchPaths }),
    });
  };
}
