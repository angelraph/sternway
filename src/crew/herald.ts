// Herald: turns a fix's trace and cells into an OSV advisory draft (SPEC sections 1 and 4). No model, no network:
// it only writes runs/<night>/advisories/<pr>.osv.json and <pr>.md. It never publishes; a maintainer files the draft.
import { readFile } from "node:fs/promises";
import type { RepoRef } from "../adapters/github.js";
import { buildOsvRecord, formatOsvJson, validateOsvRecord, type LineVerdict, type OsvRecord, type SternwayLineFacts } from "../advisory/osv.js";
import { advisoryPaths } from "../advisory/paths.js";
import type { SternwayConfig } from "../config.js";
import { isMissingFile, writeFileAtomic } from "../durability/fsutil.js";
import type { RunLog } from "../durability/runlog.js";
import type { Cell, Fix, Trace } from "../types.js";
import type { NightCrew } from "../workflow/night.js";
import { bisectLogPath } from "../workflow/trace-fix.js";
import { sourcePrUrl } from "./registrar.js";

export const DRAFT_NOTE = "Draft advisory. Sternway never publishes; a maintainer reviews and files it.";

export interface HeraldInput {
  fix: Fix;
  trace: Trace;
  cells: Cell[];
}

export interface HeraldOutput {
  osvPath: string;
  record: OsvRecord;
  summary: string;
}

export interface HeraldDeps {
  config: Pick<SternwayConfig, "lines" | "package" | "upstream">;
  repo: RepoRef;
  stateRoot: string;
  /** Its folder runs/<night> receives advisories/. */
  runLog: RunLog;
  pass?: number;
  now?: () => Date;
  /** Defaults to the version in Sternway's package.json. */
  version?: string;
}

/** written: a file changed. unchanged: both files already had this content. skipped: nothing to herald. */
export type HeraldRunResult = (HeraldOutput & { result: "written" | "unchanged" }) | { result: "skipped"; reason: string };

// ---------------------------------------------------------------- the five-line summary (pure)

const VERDICT_WORDS: Record<LineVerdict, string> = {
  affected: "affected",
  unconfirmed: "unconfirmed",
  not_affected: "not affected",
  origin_not_on_line: "no release contains the origin",
  unknown: "unknown",
};

/** The line's range as the record states it (bare versions), else its verdict. Also the morning report's wording. */
export function lineRange(line: string, facts: SternwayLineFacts, record: OsvRecord): string {
  const range = record.affected[0]?.ranges?.find((candidate) => candidate.database_specific.line === line);
  if (range === undefined) return line + " " + VERDICT_WORDS[facts.verdict];
  const [introduced, fixed] = range.events;
  return line + " >=" + String(introduced?.introduced) + (fixed?.fixed === undefined ? " (fix unreleased)" : " <" + fixed.fixed);
}

/** Five plain lines: what, origin, affected range per line, backports, the draft note. Pure. */
export function heraldSummary(record: OsvRecord, input: HeraldInput, repo: RepoRef, upstream?: string): string {
  const facts = record.database_specific.sternway;
  const origin = facts.origin;
  const originText =
    "unknown" in origin
      ? "Origin: unknown (" + origin.reason + ")."
      : "Origin: " + origin.sha + (origin.pr === undefined ? "" : " (#" + String(origin.pr) + ")") + (origin.introducedIn === undefined ? "" : ", first released in " + origin.introducedIn) + ".";
  const lines = Object.entries(facts.lines).map(([line, lineFacts]) => lineRange(line, lineFacts, record));
  const affected = (facts.affectedVersions === "unknown" ? "Affected versions unknown: " : "Affected: ") + (lines.length === 0 ? "no supported lines" : lines.join("; ")) + ".";
  const backports = Object.entries(facts.lines).flatMap(([line, lineFacts]) => (lineFacts.backport === undefined ? [] : [line + " " + lineFacts.backport]));
  return [
    "What: " + record.summary + " (#" + String(input.fix.pr) + ", " + sourcePrUrl(repo, input.fix.pr, upstream) + ").",
    originText,
    affected,
    "Backports: " + (backports.length === 0 ? "none yet." : backports.join("; ") + "."),
    DRAFT_NOTE,
    "",
  ].join("\n");
}

// ---------------------------------------------------------------- the step

let packageVersion: string | undefined;

/** Sternway's version from its package.json (two folders up, in src/ and in dist/ alike). */
async function sternwayVersion(): Promise<string> {
  packageVersion ??= (JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;
  return packageVersion;
}

async function readIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

function previousTimes(text: string | undefined): { published?: string; modified?: string } {
  if (text === undefined) return {};
  try {
    const value = JSON.parse(text) as Partial<OsvRecord>;
    return { ...(typeof value.published === "string" ? { published: value.published } : {}), ...(typeof value.modified === "string" ? { modified: value.modified } : {}) };
  } catch {
    return {};
  }
}

async function writeIfChanged(path: string, text: string, previous: string | undefined): Promise<boolean> {
  if (previous === text) return false;
  await writeFileAtomic(path, text);
  return true;
}

/**
 * Builds, validates and writes the advisory draft of a fix with a finished trace. Idempotent: the same input leaves
 * both files untouched (a rewrite keeps `published` and moves `modified`). An invalid record throws before any write.
 */
export async function runHerald(input: HeraldInput, deps: HeraldDeps): Promise<HeraldRunResult> {
  const pass = deps.pass ?? 0;
  const { fix, trace } = input;
  if (trace.pr !== fix.pr) {
    const reason = "the trace is of PR #" + String(trace.pr) + ", not #" + String(fix.pr);
    await deps.runLog.log({ event: "herald.skipped", pass, agent: "Herald", data: { pr: fix.pr, reason } });
    return { result: "skipped", reason };
  }
  const paths = advisoryPaths(deps.runLog.dir, fix.pr);
  const previous = await readIfExists(paths.osv);
  const times = previousTimes(previous);
  const now = (deps.now ?? (() => new Date()))().toISOString();
  const version = deps.version ?? (await sternwayVersion());
  const build = (timestamp: string, published: string): OsvRecord => {
    const record = buildOsvRecord({
      fix,
      trace,
      cells: input.cells,
      config: deps.config,
      repo: deps.repo,
      timestamp,
      published,
      ...(trace.good === undefined ? {} : { bisectLogPath: bisectLogPath(deps.stateRoot, fix.pr) }),
      sternwayVersion: version,
    });
    validateOsvRecord(record);
    return record;
  };

  // Same content as before (old timestamps included) -> nothing to write; otherwise `modified` moves to now.
  let record = build(times.modified ?? now, times.published ?? now);
  if (formatOsvJson(record) !== previous) record = build(now, times.published ?? now);
  const json = formatOsvJson(record);
  const summary = heraldSummary(record, input, deps.repo, deps.config.upstream);
  const wroteOsv = await writeIfChanged(paths.osv, json, previous);
  const wroteMd = await writeIfChanged(paths.md, summary, await readIfExists(paths.md));
  const ranges = record.affected[0]?.ranges?.length ?? 0;
  const output: HeraldOutput = { osvPath: paths.osv, record, summary };
  if (!wroteOsv && !wroteMd) {
    await deps.runLog.log({ event: "herald.skipped", pass, agent: "Herald", data: { pr: fix.pr, reason: "unchanged", path: paths.osv } });
    return { ...output, result: "unchanged" };
  }
  await deps.runLog.log({ event: "herald.written", pass, agent: "Herald", data: { pr: fix.pr, path: paths.osv, ranges } });
  return { ...output, result: "written" };
}

export interface HeraldHookOptions {
  config: HeraldDeps["config"];
  repo: RepoRef;
  stateRoot: string;
  now?: () => Date;
  version?: string;
}

/** The night's herald hook: the real Herald, writing into the run log's night folder. */
export function createHerald(options: HeraldHookOptions): NightCrew["herald"] {
  return async (fix, trace, cells, ctx) => {
    const out = await runHerald({ fix, trace, cells }, { ...options, runLog: ctx.runLog, pass: ctx.pass });
    return out.result;
  };
}
