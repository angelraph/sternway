// OSV 1.6 advisory record (https://ossf.github.io/osv-schema/): a pure builder from a fix's trace and cells, and a
// validator against the official schema vendored in ./schema (see ./schema/SOURCE.md for its origin).
import { join } from "node:path";
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { RepoRef } from "../adapters/github.js";
import type { SternwayConfig } from "../config.js";
import { EXPOSE_FILE } from "../crew/surveyor.js";
import { sourcePrUrl } from "../crew/registrar.js";
import type { Cell, Exposure, Fix, LineName, Trace, TraceRange } from "../types.js";
import osvSchema from "./schema/osv-schema-1.6.json" with { type: "json" };

export const OSV_SCHEMA_VERSION = "1.6.0";
export const SUMMARY_MAX_CHARS = 120;
/** Sternway's own id prefix: a draft is not in a home database yet; the database that files it assigns its own id. */
export const OSV_ID_PREFIX = "STERNWAY";

export interface OsvEvent {
  introduced?: string;
  fixed?: string;
}

export interface OsvRange {
  type: "SEMVER";
  events: OsvEvent[];
  database_specific: { line: LineName; confirmed: boolean; unreleased: boolean };
}

export interface OsvAffected {
  package: { ecosystem: "npm"; name: string };
  /** Left out (never empty) when no line has a confirmed introduced version. */
  ranges?: OsvRange[];
}

export interface OsvReference {
  type: "FIX" | "WEB";
  url: string;
}

/**
 * What Sternway knows about one supported line. affected: a confirmed range is in `affected`. unconfirmed: the line's
 * newest tag did not fail the test. not_affected: the line's exposure run was green. origin_not_on_line: no tag of
 * the line contains the origin. unknown: no origin, or a tag that is not a semver version.
 */
export type LineVerdict = "affected" | "unconfirmed" | "not_affected" | "origin_not_on_line" | "unknown";

export interface SternwayLineFacts {
  verdict: LineVerdict;
  /** The exposure run of the line's cell; absent before it ran. */
  exposure?: Exposure;
  evidence: string[];
  /** The Tracer's range for the line, tags as found. */
  range?: { introduced: string; fixed: string; confirmed: boolean };
  unreleased?: boolean;
  backport?: string;
  note?: string;
}

export interface SternwayFacts {
  version: string;
  origin: { sha: string; pr?: number; title?: string; introducedIn?: string } | { unknown: true; reason: string };
  bisect: { good?: string; bad?: string; probes: number; skips: number; log?: string };
  /** "known" when at least one line has a confirmed range in `affected`. */
  affectedVersions: "known" | "unknown";
  lines: Record<LineName, SternwayLineFacts>;
  unreleased: LineName[];
  evidence: string[];
  confirmed: boolean;
}

export interface OsvRecord {
  schema_version: typeof OSV_SCHEMA_VERSION;
  id: `${typeof OSV_ID_PREFIX}-${string}-${number}`;
  modified: string;
  published: string;
  summary: string;
  details: string;
  affected: OsvAffected[];
  references: OsvReference[];
  database_specific: { sternway: SternwayFacts };
}

export interface OsvInput {
  fix: Fix;
  trace: Trace;
  cells: readonly Cell[];
  config: Pick<SternwayConfig, "lines" | "package" | "upstream">;
  repo: RepoRef;
  /** ISO timestamp for `modified`, and for `published` unless that is given. */
  timestamp: string;
  published?: string;
  /** state/fixes/<pr>/bisect.log, when a bisection ran. */
  bisectLogPath?: string;
  sternwayVersion: string;
}

// ---------------------------------------------------------------- per-line facts (pure)

const SEMVER = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;

/** A tag as a bare semver version ("v1.2.3" -> "1.2.3"); undefined when it is not one. Never guesses. */
export function bareVersion(tag: string): string | undefined {
  const version = tag.startsWith("v") ? tag.slice(1) : tag;
  return SEMVER.test(version) ? version : undefined;
}

function cellEvidence(cell: Cell | undefined): string[] {
  if (cell === undefined) return [];
  const paths = cell.exposure === undefined ? [] : [join(cell.evidenceDir, EXPOSE_FILE)];
  if (cell.verify?.evidencePath !== undefined) paths.push(cell.verify.evidencePath);
  return paths;
}

function isProvenNotAffected(cell: Cell | undefined): boolean {
  return cell?.exposure === "not_affected" || cell?.status === "not_affected";
}

interface LinePlan {
  facts: SternwayLineFacts;
  range?: OsvRange;
}

function rangeVerdict(range: TraceRange): { verdict: LineVerdict; note?: string; events?: OsvEvent[] } {
  const introduced = bareVersion(range.introduced);
  const unreleased = range.fixed === "unreleased";
  const fixed = unreleased ? undefined : bareVersion(range.fixed);
  if (introduced === undefined) return { verdict: "unknown", note: "tag " + range.introduced + " is not a semver version" };
  if (!unreleased && fixed === undefined) return { verdict: "unknown", note: "tag " + range.fixed + " is not a semver version" };
  if (!range.confirmed) return { verdict: "unconfirmed", note: "the line's newest tag did not fail the test" };
  return { verdict: "affected", events: fixed === undefined ? [{ introduced }] : [{ introduced }, { fixed }] };
}

function planLine(line: LineName, input: OsvInput): LinePlan {
  const cell = input.cells.find((candidate) => candidate.line === line);
  const range = input.trace.ranges.find((candidate) => candidate.line === line);
  const facts: SternwayLineFacts = { verdict: "unknown", evidence: cellEvidence(cell) };
  if (cell?.exposure !== undefined) facts.exposure = cell.exposure;
  if (cell?.pr !== undefined) facts.backport = cell.pr.url;
  if (range !== undefined) facts.range = { introduced: range.introduced, fixed: range.fixed, confirmed: range.confirmed };

  if (isProvenNotAffected(cell)) return { facts: { ...facts, verdict: "not_affected" } };
  if (range === undefined) {
    if (input.trace.origin === "unknown") return { facts: { ...facts, note: "the origin is unknown" } };
    return { facts: { ...facts, verdict: "origin_not_on_line", note: "no release tag of the line contains the origin" } };
  }
  const unreleased = range.fixed === "unreleased";
  const decided = rangeVerdict(range);
  const planned: SternwayLineFacts = { ...facts, verdict: decided.verdict, ...(unreleased ? { unreleased } : {}), ...(decided.note === undefined ? {} : { note: decided.note }) };
  if (decided.events === undefined) return { facts: planned };
  return { facts: planned, range: { type: "SEMVER", events: decided.events, database_specific: { line, confirmed: true, unreleased } } };
}

// ---------------------------------------------------------------- details (pure)

const EXPOSURE_WORDS: Record<Exposure, string> = { affected: "red (affected)", not_affected: "green (not affected)", unknown: "unknown (the test could not run)" };

function code(text: string): string {
  return "`" + text + "`";
}

function originParagraph(input: OsvInput): string[] {
  const { trace } = input;
  if (trace.origin === "unknown") {
    return ["The commit that introduced the bug is unknown" + (trace.reason === undefined ? "." : ": " + trace.reason + "."), "Affected versions unknown."];
  }
  const origin = trace.origin;
  const pr = origin.pr === undefined ? "" : " (#" + String(origin.pr) + (origin.title === undefined ? "" : ", " + origin.title) + ", " + sourcePrUrl(input.repo, origin.pr, input.config.upstream) + ")";
  const released = origin.introducedIn === undefined ? ", in no release yet" : ", first released in " + origin.introducedIn;
  const bounds = trace.good === undefined || trace.bad === undefined ? "" : " between " + code(trace.good) + " (good) and " + code(trace.bad) + " (bad)";
  const probes = String(trace.probes) + (trace.probes === 1 ? " probe" : " probes") + ", " + String(trace.skips) + " skipped";
  return ["Introduced by " + code(origin.sha) + pr + released + ".", "Found by git bisect with the fix's test" + bounds + " in " + probes + "."];
}

function lineBullet(line: LineName, facts: SternwayLineFacts): string {
  const parts = ["- " + code(line) + ": " + (facts.exposure === undefined ? "exposure not measured yet" : EXPOSURE_WORDS[facts.exposure]) + "."];
  const range = facts.range;
  if (facts.verdict === "affected" && range !== undefined) {
    parts.push("Introduced in " + range.introduced + (facts.unreleased === true ? ", fix not yet released." : ", fixed in " + range.fixed + "."), "Range confirmed: the line's newest tag fails the test.");
  } else if (facts.verdict === "unconfirmed" && range !== undefined) {
    parts.push("Range unconfirmed (introduced " + range.introduced + " per tags, but " + (facts.note ?? "not checked") + "); not listed as affected.");
  } else if (facts.verdict === "not_affected") {
    parts.push("Not affected: the fix's test passes on the line.");
  } else if (facts.note !== undefined) {
    parts.push("Affected versions unknown: " + facts.note + ".");
  }
  if (facts.evidence.length > 0) parts.push("Evidence: " + facts.evidence.map(code).join(", ") + ".");
  return parts.join(" ");
}

function buildDetails(input: OsvInput, lines: Map<LineName, LinePlan>, known: boolean): string {
  const { fix } = input;
  const out = ["Fixed by #" + String(fix.pr) + " (" + sourcePrUrl(input.repo, fix.pr, input.config.upstream) + "): " + fix.title.trim(), "", "## Origin", "", ...originParagraph(input), ""];
  if (input.trace.origin !== "unknown" && !known) out.push("Affected versions unknown: no supported line has a confirmed introduced version.", "");
  out.push("## Exposure per line", "");
  for (const [line, plan] of lines) out.push(lineBullet(line, plan.facts));
  out.push("", "Draft advisory generated by Sternway. Sternway never publishes; a maintainer reviews and files it.", "");
  return out.join("\n");
}

// ---------------------------------------------------------------- the record (pure)

export function osvId(repo: RepoRef, pr: number): OsvRecord["id"] {
  return `${OSV_ID_PREFIX}-${repo.repo}-${pr}`;
}

export function osvSummary(title: string): string {
  const trimmed = title.trim();
  return trimmed.length <= SUMMARY_MAX_CHARS ? trimmed : trimmed.slice(0, SUMMARY_MAX_CHARS - 1).trimEnd() + "…";
}

function references(input: OsvInput): OsvReference[] {
  const refs: OsvReference[] = [{ type: "FIX", url: sourcePrUrl(input.repo, input.fix.pr, input.config.upstream) }];
  const origin = input.trace.origin;
  if (origin !== "unknown" && origin.pr !== undefined) refs.push({ type: "WEB", url: sourcePrUrl(input.repo, origin.pr, input.config.upstream) });
  const seen = new Set(refs.map((ref) => ref.url));
  for (const line of input.config.lines) {
    const url = input.cells.find((cell) => cell.line === line)?.pr?.url;
    if (url !== undefined && !seen.has(url)) {
      seen.add(url);
      refs.push({ type: "FIX", url });
    }
  }
  return refs;
}

function originFacts(trace: Trace): SternwayFacts["origin"] {
  if (trace.origin === "unknown") return { unknown: true, reason: trace.reason ?? "not given" };
  return { ...trace.origin };
}

/** The OSV record of one fix. Pure: the same input gives the same record. Never invents a version. */
export function buildOsvRecord(input: OsvInput): OsvRecord {
  const { trace } = input;
  const lines = new Map(input.config.lines.map((line) => [line, planLine(line, input)] as const));
  const ranges = [...lines.values()].flatMap((plan) => (plan.range === undefined ? [] : [plan.range]));
  const known = ranges.length > 0;
  const facts: SternwayFacts = {
    version: input.sternwayVersion,
    origin: originFacts(trace),
    bisect: {
      ...(trace.good === undefined ? {} : { good: trace.good }),
      ...(trace.bad === undefined ? {} : { bad: trace.bad }),
      probes: trace.probes,
      skips: trace.skips,
      ...(input.bisectLogPath === undefined ? {} : { log: input.bisectLogPath }),
    },
    affectedVersions: known ? "known" : "unknown",
    lines: Object.fromEntries([...lines].map(([line, plan]) => [line, plan.facts])),
    unreleased: [...lines].filter(([, plan]) => plan.range?.database_specific.unreleased === true).map(([line]) => line),
    evidence: [...lines.values()].flatMap((plan) => plan.facts.evidence),
    confirmed: known && [...lines.values()].every((plan) => plan.facts.verdict !== "unconfirmed"),
  };
  const pkg = { ecosystem: input.config.package.ecosystem, name: input.config.package.name };
  return {
    schema_version: OSV_SCHEMA_VERSION,
    id: osvId(input.repo, input.fix.pr),
    modified: input.timestamp,
    published: input.published ?? input.timestamp,
    summary: osvSummary(input.fix.title),
    details: buildDetails(input, lines, known),
    affected: [known ? { package: pkg, ranges } : { package: pkg }],
    references: references(input),
    database_specific: { sternway: facts },
  };
}

// ---------------------------------------------------------------- JSON text

function compareKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value).sort(([a], [b]) => compareKeys(a, b));
  return Object.fromEntries(entries.map(([key, item]) => [key, sortKeys(item)]));
}

/** The record as written: keys sorted at every level, 2-space indent, a final newline. */
export function formatOsvJson(record: OsvRecord): string {
  return JSON.stringify(sortKeys(record), null, 2) + "\n";
}

// ---------------------------------------------------------------- validation

export class OsvValidationError extends Error {
  override readonly name = "OsvValidationError";
  readonly errors: ErrorObject[];

  constructor(errors: ErrorObject[]) {
    super("invalid OSV record: " + errors.map((error) => (error.instancePath === "" ? "(root)" : error.instancePath) + " " + (error.message ?? error.keyword)).join("; "));
    this.errors = errors;
  }
}

/**
 * The vendored schema, with one documented widening: its `prefix` lists the home databases that may assign ids, and a
 * draft is not in one yet, so STERNWAY- ids are accepted next to them. Every other rule is the official one.
 */
function sternwaySchema(): object {
  const defs = osvSchema.$defs;
  return { ...osvSchema, $defs: { ...defs, prefix: { anyOf: [defs.prefix, { type: "string", pattern: "^" + OSV_ID_PREFIX + "-" }] } } };
}

let compiled: ValidateFunction | undefined;

function validator(): ValidateFunction {
  if (compiled === undefined) {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats.default(ajv);
    compiled = ajv.compile(sternwaySchema());
  }
  return compiled;
}

/** Throws OsvValidationError with ajv's errors unless `record` validates against the OSV 1.6 schema. */
export function validateOsvRecord(record: unknown): asserts record is OsvRecord {
  const validate = validator();
  if (!validate(record)) throw new OsvValidationError(validate.errors ?? []);
}
