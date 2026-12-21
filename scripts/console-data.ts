import { globSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";

const text = z.string().min(1);
const count = z.int().nonnegative();
const pr = z.int().positive();
const cell = text.regex(/^sw-[1-9]\d*-.+$/);
const exposure = z.enum(["affected", "not_affected", "unknown"]);
const event = z.union([z.string().regex(/^step\..+$/), z.enum([
  "night.start", "night.end", "process.started", "process.killed", "process.resumed", "process.stopping", "lock.takeover",
  "pass.started", "pass.heartbeat", "pass.finished", "pass.late", "pass.error", "cell.error", "admission.missing",
  "line.health", "purser.model", "purser.comment", "purser.written", "purser.error", "bench.case", "bench.finished",
  "harbormaster.scan", "tracer.probe", "pilot.pick", "pilot.refuse", "assayer.wait", "herald.written", "herald.skipped",
])]);

// Project only public facts. Never copy arbitrary payloads (stderr, local paths, error details) to Pages.
const github = z.url({ protocol: /^https$/, hostname: /^github\.com$/ });
const condition = z.object({ metric: text, status: text });
const entry = z.object({
  night: text, ts: z.iso.datetime({ offset: true }), pass: count, event,
  cell: cell.optional(), step: text.optional(),
  agent: z.enum(["Harbormaster", "Tracer", "Surveyor", "Pilot", "Wright", "Assayer", "Registrar", "Herald", "Purser"]).optional(),
  data: z.object({
    pr: pr.optional(), number: pr.optional(), line: text.optional(), cell: cell.optional(), fromStep: text.optional(),
    newCells: z.union([cell.array(), count]).optional(), refused: pr.array().optional(), exposure: exposure.optional(),
    status: text.optional(), code: text.optional(), failedConditions: count.optional(), costUsd: z.number().optional(),
    sha: text.optional(), origin: text.optional(), introducedIn: text.optional(), probes: count.optional(),
    verdict: text.optional(), author: text.optional(), commits: pr.optional(), position: count.optional(),
    exit: z.int().nullable().optional(), sessionId: text.nullish(), durationMs: count.optional(),
    tests: text.optional(), greenExit: z.int().nullish(), headSha: text.optional(), conflictClass: text.optional(),
    draft: z.boolean().optional(), url: github.optional().catch(undefined), conditions: condition.array().optional(),
    reason: z.string().transform(value => value.split(":", 1)[0]).optional(),
  }).optional(),
}).transform(({ data, ...line }) => {
  const { reason, ...facts } = data ?? {};
  const code = facts.code ?? (line.event === "step.done" && reason?.match(/^[A-Z_]+$/) ? reason : undefined);
  const inferred = code === "NOT_AFFECTED" ? "not_affected" : facts.exposure;
  return { ...line, data: { ...facts, code, exposure: code === "EXPOSURE_UNKNOWN" ? "unknown" : inferred } };
});

const common = { id: text, status: z.enum(["ran", "not_run", "error"]) };
const backport = z.object({
  ...common, kind: z.enum(["hand", "bot", "none"]), split: z.enum(["report", "dev"]), line: text, sourcePr: pr,
  humanBackportPr: pr.optional(), costUsd: z.number(), minutes: z.number(),
  gate: z.object({ status: z.enum(["OK", "ERROR", "not_checked"]) }),
  sternway: z.object({ exposure: exposure.optional(), result: z.enum(["backported", "not_affected", "refused", "needs_human", "unfinished"]) }).optional(),
  score: z.object({
    exposure_agrees: z.boolean(), tests_green: z.boolean().nullable(), behaviour_match: z.boolean().nullable(),
    gate_ok: z.union([z.boolean(), z.literal("not_checked")]), size_ratio: z.number().nullable(),
    files_jaccard: z.number().nullable(), cost_usd: z.number(), minutes: z.number(),
  }),
});
const verdict = z.enum(["range_exact", "range_tighter_proven", "range_wider_proven", "unknown"]);
const trace = z.object({
  ...common, kind: z.enum(["advisory", "control"]), fixPr: pr, fixCommit: text, advisoryId: text.optional(),
  verdict: verdict.optional(), controlPassed: z.boolean().optional(),
  lines: z.array(z.object({ line: text, advisoryRange: text, patchedVersions: z.string().nullable(), verdict })),
});
const tracks = [
  { dir: "bench", row: backport, headline: z.object({
    cases: count, exposureAgreed: count, handMade: count, behaviourMatched: count,
    medianSizeRatio: z.number().nullable(), medianCostUsd: z.number().nullable(),
  }) },
  { dir: "tracebench", row: trace, headline: z.object({
    advisories: count, exact: count, tighter: count, wider: count, unknown: count, controls: count, controlsPassed: count,
  }) },
];

function parse<T>(file: string, schema: z.ZodType<T>, raw = readFileSync(file, "utf8"), line = 1): T {
  try {
    return schema.parse(JSON.parse(raw));
  } catch (error) {
    throw new Error(`${file}:${line}: ${String(error)}`, { cause: error });
  }
}

type Track = typeof tracks[number];
interface Summary {
  track: string;
  date: string;
  headline: z.infer<Track["headline"]> | null;
  cases: z.infer<Track["row"]>[];
}

function readBench(root: string) {
  return tracks.flatMap(({ dir, row, headline }) => {
    const cwd = join(root, dir, "results");
    const summaries: Summary[] = globSync("*.json", { cwd }).map(name => {
      const date = basename(name, ".json");
      const schema = z.object({ date: z.iso.date().refine(value => value === date), headline, cases: z.array(row) });
      return { track: dir, ...parse(join(cwd, name), schema) };
    });
    // Per-case files survive interrupted runs. Completed summaries include even unattempted cases.
    for (const name of globSync("*/*.json", { cwd })) {
      const file = join(cwd, name);
      const date = z.iso.date().parse(dirname(name), { error: () => file });
      const result = parse<Summary["cases"][number]>(file, row);
      let summary = summaries.find(item => item.date === date);
      if (!summary) {
        summary = { date, track: dir, cases: [], headline: null };
        summaries.push(summary);
      }
      if (!summary.cases.some(item => item.id === result.id)) summary.cases.push(result);
    }
    return summaries;
  }).sort((a, b) => b.date.localeCompare(a.date));
}

function indexCell(id: string, fixes: Set<number>, lines: Set<string>) {
  const [, number, ...branch] = id.split("-");
  const line = branch.join("-");
  if (line.startsWith("bench_")) return; // Replay IDs are not release branches.
  fixes.add(Number(number));
  lines.add(line);
}

const evidence = z.object({ cellId: cell, baseSha: text, classification: exposure, exitCode: z.int().nullable(),
  // Do not publish arbitrary shell fragments, environment assignments or absolute paths.
  command: z.string().regex(/^(?:npm (?:test|run \w+)|npx tap|node --test)(?: [\w.-][\w./-]*)*$/).optional().catch(undefined),
});
const lineFacts = z.object({ verdict: text, exposure: exposure.optional(), evidence: text.array(),
  range: z.object({ introduced: text, fixed: text, confirmed: z.boolean() }).optional(),
  unreleased: z.boolean().optional(), backport: text.optional(), note: text.optional() });
const osv = z.object({ schema_version: text, id: text, summary: text, details: text, modified: text, published: text,
  affected: z.array(z.object({ package: z.object({ ecosystem: text, name: text }), ranges: z.array(z.object({
    type: text, events: z.array(z.object({ introduced: text.optional(), fixed: text.optional() })),
    database_specific: z.object({ line: text, confirmed: z.boolean(), unreleased: z.boolean() }),
  })).optional() })), references: z.array(z.object({ type: text, url: text })),
  database_specific: z.object({ sternway: z.object({ version: text, affectedVersions: text,
    origin: z.object({ sha: text.optional(), pr: pr.optional(), title: text.optional(), introducedIn: text.optional(),
      unknown: z.boolean().optional(), reason: text.optional() }),
    bisect: z.object({ good: text.optional(), bad: text.optional(), probes: count, skips: count, log: text.optional() }),
    lines: z.record(text, lineFacts), unreleased: text.array(), evidence: text.array(), confirmed: z.boolean(),
  }) }).optional(),
});

function artifacts(dir: string) {
  const proofs = globSync("evidence/*/expose.json", { cwd: dir }).map(name => parse(join(dir, name), evidence));
  const advisories = globSync("advisories/*.osv.json", { cwd: dir }).map(name => ({
    fix: Number(basename(name, ".osv.json")), record: parse(join(dir, name), osv),
  }));
  return { proofs, advisories };
}

function readNight(file: string) {
  const date = basename(dirname(file));
  const schema = entry.refine(value => value.night === date, "night does not match folder");
  const rows = readFileSync(file, "utf8").split(/\r?\n/);
  if (rows.at(-1) === "") rows.pop();
  const standalone = date.startsWith("bench-");
  z.iso.date().parse(standalone ? date.slice(6) : date, { error: () => `${file}:1` });
  const events = rows.map((raw, index) => parse(file, schema, raw, index + 1));
  // Bench commands outside a night still write a log, but do not create a morning report.
  if (standalone) return undefined;
  const fixes = new Set<number>();
  const lines = new Set<string>();
  for (const { cell, data, step } of events) {
    const scanned = Array.isArray(data.newCells) ? data.newCells : [];
    for (const id of [cell, data.cell, ...scanned]) {
      if (id) indexCell(id, fixes, lines);
    }
    // Registrar logs the draft number; Tracer's attribute step can refer to the origin PR.
    if (!cell && data.pr && step !== "attribute") fixes.add(data.pr);
    for (const number of data.refused ?? []) fixes.add(number);
    if (data.line) lines.add(data.line);
  }
  return { date, fixes: [...fixes], lines: [...lines], events, ...artifacts(dirname(file)) };
}

// The P15 `sternway audit` output. Evidence is a path relative to the audit folder; refuse anything else.
const segment = /^[\w.-]+$/;
const relative = text.refine(path => path.split("/").every(part => segment.test(part) && part !== "." && part !== ".."),
  "evidence must be a relative path inside the audit folder");
const audit = z.object({
  generatedAt: z.iso.datetime({ offset: true }), repo: text.regex(/^[\w.-]+\/[\w.-]+$/), since: text, lines: text.array(),
  sinceIso: z.iso.datetime({ offset: true }).optional(), fixesFrom: z.enum(["api", "git"]).optional(),
  notes: z.string().array().optional(),
  fixes: z.array(z.object({
    pr, title: text, mergedAt: z.iso.datetime({ offset: true }), line: text,
    status: z.enum(["backported", "affected-not-backported", "not-affected", "unknown"]),
    evidence: relative, backportRef: text.optional(),
    backportVia: z.enum(["fix-commit", "cherry-pick", "subject", "pr"]).optional(),
  })),
});

function readAudit(root: string, prefix: string) {
  const [newest] = globSync("runs/audit-*/audit.json", { cwd: root }).map(name => name.replaceAll("\\", "/"))
    .sort((a, b) => b.localeCompare(a));
  if (!newest) return null;
  return { dir: prefix + dirname(newest), ...parse(join(root, newest), audit) };
}

export type Run = NonNullable<ReturnType<typeof readNight>>;
function nights(root: string) {
  return globSync("runs/*/night.jsonl", { cwd: root }).map(file => readNight(join(root, file)))
    .filter(run => run !== undefined).sort((a, b) => b.date.localeCompare(a.date));
}

export function buildData(root: string, fixtures = false) {
  const real = nights(root);
  const sample = fixtures && !real.length;
  const source = sample ? join(import.meta.dirname, "../console/fixtures") : root;
  const runs = sample ? nights(source) : real;
  const results = readBench(root);
  const audited = readAudit(root, "");
  const index = {
    nights: runs.map(({ date, fixes, lines, events }) => ({ date, fixes, lines, ...(sample && { sample }), events: events.length,
      resumes: events.filter(row => row.event === "process.resumed").length })),
    fixes: [...new Set(runs.flatMap(run => run.fixes))].sort((a, b) => b - a),
    lines: [...new Set(runs.flatMap(run => run.lines))].sort((a, b) => a.localeCompare(b)),
    bench: sample && !results.length ? readBench(source) : results,
    audit: sample && !audited ? readAudit(source, "console/fixtures/") : audited,
    // Every screen shows a banner when any figure comes from console/fixtures.
    meta: { sample },
  };
  const out = join(root, "console/public/data");
  mkdirSync(out, { recursive: true });
  for (const stale of globSync("night-*.json", { cwd: out })) unlinkSync(join(out, stale));
  function write(name: string, value: unknown) {
    writeFileSync(join(out, `${name}.json`), JSON.stringify(value) + "\n");
  }
  for (const [name, value] of Object.entries(index)) write(name, value);
  for (const run of runs) write(`night-${run.date}`, run);
  return index;
}

export type ConsoleData = ReturnType<typeof buildData>;
if (import.meta.main) {
  buildData(process.cwd(), process.argv.includes("--fixtures"));
  if (process.argv.includes("--build")) {
    const { build } = await import("vite");
    await build({ root: "console", base: "./" });
  }
}
