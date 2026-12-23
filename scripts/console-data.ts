import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { basename, delimiter, dirname, isAbsolute, join, relative as relativePath } from "node:path";
import { z } from "zod";

const text = z.string().min(1);
/** `owner/name` of a GitHub repository. */
const OWNER_NAME = /^[\w.-]+\/[\w.-]+$/;
const count = z.int().nonnegative();
const pr = z.int().positive();
const cell = text.regex(/^sw-[1-9]\d*-.+$/);
const exposure = z.enum(["affected", "not_affected", "unknown"]);
const event = z.union([z.string().regex(/^step\..+$/), z.enum([
  "night.start", "night.end", "process.started", "process.killed", "process.resumed", "process.stopping", "lock.takeover",
  "pass.started", "pass.heartbeat", "pass.finished", "pass.late", "pass.error", "cell.error", "admission.missing",
  "line.health", "purser.model", "purser.comment", "purser.written", "purser.error", "bench.case", "bench.finished",
  "harbormaster.scan", "tracer.probe", "pilot.pick", "pilot.refuse", "assayer.wait", "herald.written", "herald.skipped",
  "test.setup", "pr.opened",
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
    result: text.optional(), passed: z.boolean().optional(), attempt: count.optional(), lateByMs: count.optional(),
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

const FIX_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/;

/** `runs/upstream-links.json`: a fix number mapped to the link to use instead of its PR, with a one line reason. */
const upstreamLinks = z.record(z.string().regex(/^\d+$/, "a key must be a fix number"), z.strictObject({
  url: z.string().max(300).regex(/^https:\/\/github\.com\/[\w./-]+$/, "url must start with https://github.com/"),
  reason: z.string().min(1).max(200).regex(/^[^\r\n<>`]+$/, "reason must be one line of plain text"),
}));
export type UpstreamLinks = z.infer<typeof upstreamLinks>;
export const UPSTREAM_LINKS_FILE = "runs/upstream-links.json";

/** The committed overrides for fix links. A missing file means none. */
export function readUpstreamLinks(root: string): UpstreamLinks {
  const file = join(root, UPSTREAM_LINKS_FILE);
  return existsSync(file) ? parse(file, upstreamLinks) : {};
}

/**
 * Where the fixes of a night were merged (`upstream` in the config, owner/name), read back from the committed OSV
 * records: the FIX reference to the fix's own PR. Undefined for a night without advisories.
 */
function upstreamOf(advisories: { fix: number; record: z.infer<typeof osv> }[]) {
  for (const { fix, record } of advisories) {
    for (const ref of record.references) {
      const match = ref.type === "FIX" ? FIX_URL.exec(ref.url) : null;
      if (match && Number(match[2]) === fix) return z.string().regex(OWNER_NAME).parse(match[1]);
    }
  }
  return undefined;
}

/** Every evidence file of a night or an audit folder as `evidence/<cell>/<name>`, sorted. */
function evidenceFilesIn(dir: string) {
  return globSync("evidence/*/*", { cwd: dir }).map(name => name.replaceAll("\\", "/")).sort((a, b) => a.localeCompare(b));
}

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
  // test.setup is a setup record (install command, cwd, cache hit). It is validated, then kept off Pages and out of the counts.
  const events = rows.map((raw, index) => parse(file, schema, raw, index + 1)).filter(row => row.event !== "test.setup");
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
  const hours = scheduledHours(rows);
  const found = artifacts(dirname(file));
  const upstream = upstreamOf(found.advisories);
  const evidenceFiles = evidenceFilesIn(dirname(file));
  return { date, fixes: [...fixes], lines: [...lines], events, ...(evidenceFiles.length > 0 && { evidenceFiles }), ...(hours !== undefined && { hours }), ...(upstream !== undefined && { upstream }), ...found };
}

// The P15 `sternway audit` output. Evidence is a path relative to the audit folder; refuse anything else.
const segment = /^[\w.-]+$/;
const relative = text.refine(path => path.split("/").every(part => segment.test(part) && part !== "." && part !== ".."),
  "evidence must be a relative path inside the audit folder");
const audit = z.object({
  generatedAt: z.iso.datetime({ offset: true }), repo: text.regex(OWNER_NAME), since: text, lines: text.array(),
  // Where the fixes were merged (config.upstream). Only builds links to fix PRs; absent when it equals repo.
  upstream: text.regex(OWNER_NAME).optional(),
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
  return { dir: prefix + dirname(newest), evidenceFiles: evidenceFilesIn(join(root, dirname(newest))), ...parse(join(root, newest), audit) };
}

export type Run = NonNullable<ReturnType<typeof readNight>>;

/** A night is full when it was scheduled for at least this many hours. Shorter logs are runs, not nights. */
export const FULL_NIGHT_HOURS = 6;
const scheduled = z.object({ startedAt: z.iso.datetime({ offset: true }), endsAt: z.iso.datetime({ offset: true }) })
  .partial().extend({ nightHours: z.number().positive().optional() });

/** The scheduled length, in hours, from the first night.start row of a log. Unknown when the row carries no times. */
function scheduledHours(rows: string[]) {
  for (const raw of rows) {
    let row: { event?: unknown; data?: unknown };
    try {
      row = JSON.parse(raw) as typeof row;
    } catch {
      continue;
    }
    if (row.event !== "night.start") continue;
    const { startedAt, endsAt, nightHours } = scheduled.catch({}).parse(row.data);
    if (nightHours !== undefined) return nightHours;
    return startedAt && endsAt ? (Date.parse(endsAt) - Date.parse(startedAt)) / 3_600_000 : undefined;
  }
  return undefined;
}

export function nights(root: string) {
  return globSync("runs/*/night.jsonl", { cwd: root }).map(file => readNight(join(root, file)))
    .filter(run => run !== undefined).sort((a, b) => b.date.localeCompare(a.date));
}

/** The audit with its upstream: its own, else the night's, and none when that is the audited repo itself. */
function withUpstream<T extends { repo: string; upstream?: string | undefined }>(audit: T | null, found: string | undefined): T | null {
  const upstream = audit?.upstream ?? found;
  return audit && upstream && upstream !== audit.repo ? { ...audit, upstream } : audit;
}

export function buildData(root: string, fixtures = false) {
  const real = nights(root);
  const sample = fixtures && !real.length;
  const source = sample ? join(import.meta.dirname, "../console/fixtures") : root;
  const runs = sample ? nights(source) : real;
  const results = readBench(root);
  const audited = readAudit(root, "");
  const index = {
    // `hours` is the scheduled length; `short` marks a run under a full night, which the console never features.
    nights: runs.map(({ date, fixes, lines, events, hours, upstream }) => ({ date, fixes, lines, ...(sample && { sample }), ...(upstream && { upstream }), events: events.length,
      resumes: events.filter(row => row.event === "process.resumed").length,
      ...(hours !== undefined && { hours: Math.round(hours * 10) / 10 }),
      ...(hours !== undefined && hours < FULL_NIGHT_HOURS && { short: true as const }) })),
    fixes: [...new Set(runs.flatMap(run => run.fixes))].sort((a, b) => b - a),
    lines: [...new Set(runs.flatMap(run => run.lines))].sort((a, b) => a.localeCompare(b)),
    bench: sample && !results.length ? readBench(source) : results,
    // The audit's own `upstream`, else the one the night's OSV records link their fixes to.
    audit: withUpstream(sample && !audited ? readAudit(source, "console/fixtures/") : audited, runs.find(run => run.upstream)?.upstream),
    // Where a fix's PR is not served, the link to use instead. Always read from the real runs/, never from the fixtures.
    links: readUpstreamLinks(root),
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

// The site pages that never drift from the repository: the trust rules, the build log and the latest verify result.

/** Splits a Markdown table cell into `file`: rest parts. Plain string work, no backtracking regex. */
function places(cell: string) {
  return cell.split("; ").map(part => {
    const text = part.trim();
    if (!text.startsWith("`")) return { file: "", detail: text };
    const end = text.indexOf("`", 1);
    const rest = text.slice(end + 1).trim();
    return { file: text.slice(1, end), detail: rest.startsWith(":") ? rest.slice(1).trim() : rest };
  });
}

export function readTrust(root: string) {
  let text: string;
  try {
    text = readFileSync(join(root, "docs/TRUST.md"), "utf8");
  } catch {
    return [];
  }
  const rows = text.split(/\r?\n/).filter(line => line.startsWith("| ") && !line.startsWith("| Rule "));
  return rows.map(line => line.slice(2, line.lastIndexOf(" |")).split(" | ")).filter(cells => cells.length === 3)
    .map(([rule = "", code = "", test = ""]) => ({ rule, code: places(code), tests: places(test) }));
}

/** git's absolute path from the absolute PATH entries, so it is never started by its bare name (Sonar S4036). */
function gitPath() {
  const name = process.platform === "win32" ? "git.exe" : "git";
  return (process.env.PATH ?? "").split(delimiter).filter(dir => isAbsolute(dir))
    .map(dir => join(dir, name)).find(file => existsSync(file));
}

function commits(root: string) {
  const git = gitPath();
  if (!git) return [];
  try {
    const log = execFileSync(git, ["log", "--format=%h%x09%ad%x09%s", "--date=short"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return log.split("\n").filter(Boolean).map(line => {
      const [sha = "", date = "", ...subject] = line.split("\t");
      return { sha, date, subject: subject.join("\t") };
    });
  } catch {
    return [];
  }
}

/** "feat(x): the night loop (Tirion P9)" becomes "The night loop." */
function sentence(subject: string) {
  const colon = subject.indexOf(": ");
  let text = colon < 0 ? subject : subject.slice(colon + 2);
  const tag = text.lastIndexOf(" (Tirion ");
  if (tag > 0) text = text.slice(0, tag);
  text = text.charAt(0).toUpperCase() + text.slice(1);
  return text.endsWith(".") ? text : text + ".";
}

/** The prompt's own title ("# P14: Night Console, screens") or its first sentence. */
function promptSentence(file: string) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const title = lines.find(line => line.startsWith("# "));
  if (title) return sentence(title.slice(2));
  const first = lines[0] ?? "";
  const stop = first.indexOf(". ");
  return stop < 0 ? first : first.slice(0, stop + 1);
}

function promptOrder(id: string) {
  const digits = id.slice(1).split("").filter(char => char >= "0" && char <= "9").join("");
  return { number: Number(digits), suffix: id.slice(1 + digits.length) };
}

/** One entry per build prompt (P1, P2, P2b, ...), each with the commits whose subject names it. */
export function readChangelog(root: string) {
  const history = commits(root);
  const files = globSync("prompts/P*.md", { cwd: root }).map(name => name.replaceAll("\\", "/"));
  const ids = new Map<string, string[]>();
  for (const file of files) {
    const id = basename(file).split("-", 1)[0] ?? "";
    ids.set(id, [...(ids.get(id) ?? []), file].sort((a, b) => a.localeCompare(b)));
  }
  return [...ids].map(([id, prompts]) => {
    const tagged = history.filter(commit => commit.subject.includes(`Tirion ${id})`) || commit.subject.includes(`Tirion ${id},`));
    const first = tagged.at(-1);
    return { id, prompts, date: first?.date ?? null, commit: first?.sha ?? null,
      commits: tagged.map(commit => commit.sha).reverse(),
      summary: first ? sentence(first.subject) : promptSentence(join(root, prompts[0] ?? "")) };
  }).sort((a, b) => {
    const left = promptOrder(a.id);
    const right = promptOrder(b.id);
    return right.number - left.number || right.suffix.localeCompare(left.suffix);
  });
}

interface Verified {
  ok: boolean;
  night?: string;
  checks: { id: string; title: string; required: boolean; status: "pass" | "fail" | "info"; detail: string; problems: string[] }[];
}
/** `sternway verify` (src/verify/verify.ts). The build loads it through Vite; tests pass it in directly. */
export type Verifier = (dir: string) => Promise<Verified>;

/**
 * The newest full night under runs/ (never the fixtures): the first log scheduled for 6 hours or more. A log whose
 * start carries no times counts as full. When there is no full night, the newest one.
 */
export function latestNight(root: string) {
  const names = globSync("runs/*/night.jsonl", { cwd: root }).map(file => basename(dirname(file)))
    .filter(name => z.iso.date().safeParse(name).success).sort((a, b) => b.localeCompare(a));
  const full = names.find(name => {
    const hours = scheduledHours(readFileSync(join(root, "runs", name, "night.jsonl"), "utf8").split(/\r?\n/));
    return hours === undefined || hours >= FULL_NIGHT_HOURS;
  });
  return full ?? names[0];
}

export async function verifyLatest(root: string, verify: Verifier) {
  const night = latestNight(root);
  if (!night) return null;
  // A relative folder, so no local absolute path reaches the published page.
  const report = await verify(relativePath(process.cwd(), join(root, "runs", night)) || ".");
  return { night, ok: report.ok, checks: report.checks.map(({ id, title, required, status, detail, problems }) =>
    ({ id, title, required, status, detail, problems: problems.length })) };
}

export function readSite(root: string, verify: Awaited<ReturnType<typeof verifyLatest>> = null) {
  return { trust: readTrust(root), changelog: readChangelog(root), verify };
}
export type Site = ReturnType<typeof readSite>;

export function writeSite(root: string, site: Site) {
  const out = join(root, "console/public/data");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "site.json"), JSON.stringify(site) + "\n");
}

interface Chunk { type: "chunk" | "asset"; fileName: string; isEntry?: boolean; imports?: string[]; facadeModuleId?: string | null }

/** The gzipped size of every script, and the landing page's first load: the entry, its imports and the landing chunk. */
export function chunkSizes(dist: string, bundle: Chunk[]) {
  const chunks = bundle.filter(item => item.type === "chunk");
  const size = (name: string) => gzipSync(readFileSync(join(dist, name))).length;
  const sizes = new Map(chunks.map(item => [item.fileName, size(item.fileName)]));
  const first = new Set<string>();
  const visit = (name: string) => {
    if (first.has(name)) return;
    first.add(name);
    for (const next of chunks.find(item => item.fileName === name)?.imports ?? []) visit(next);
  };
  for (const item of chunks) {
    if (item.isEntry || item.facadeModuleId?.endsWith("Landing.tsx")) visit(item.fileName);
  }
  const landing = [...first].reduce((sum, name) => sum + (sizes.get(name) ?? 0), 0);
  return { chunks: [...sizes].sort((a, b) => b[1] - a[1]), landing };
}

export const LANDING_BUDGET = 70 * 1024;

interface ManifestItem { file: string; src?: string; isEntry?: boolean; imports?: string[] }

/** The scripts of a Vite manifest, in the shape chunkSizes reads. Manifest imports are keys, chunks name files. */
export function manifestChunks(manifest: Record<string, ManifestItem>): Chunk[] {
  return Object.values(manifest).filter(item => item.file.endsWith(".js")).map(item => ({
    type: "chunk" as const, fileName: item.file, isEntry: item.isEntry === true, facadeModuleId: item.src ?? null,
    imports: (item.imports ?? []).flatMap(key => manifest[key]?.file ?? []),
  }));
}

/**
 * Builds the console in a fresh node process, after the data is written. The data script's own process has loaded
 * src/verify through Vite, which leaves NODE_ENV=development behind. The node binary is started by its absolute path
 * (Sonar S4036).
 */
export function buildConsole(root: string) {
  const vite = join(import.meta.dirname, "../node_modules/vite/bin/vite.js");
  execFileSync(process.execPath, [vite, "build", "--config", join(import.meta.dirname, "../console/vite.config.ts"), "--manifest"],
    // Loading src/verify through Vite sets NODE_ENV=development here, and a child would inherit it and bundle React's dev build.
    { cwd: root, stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } });
  const dist = join(root, "console/dist");
  const manifest = JSON.parse(readFileSync(join(dist, ".vite/manifest.json"), "utf8")) as Record<string, ManifestItem>;
  return chunkSizes(dist, manifestChunks(manifest));
}

if (import.meta.main) {
  const root = process.cwd();
  buildData(root, process.argv.includes("--fixtures"));
  let verified = null;
  if (latestNight(root)) {
    const { runnerImport } = await import("vite");
    const { module } = await runnerImport<{ verifyNight: Verifier }>(join(import.meta.dirname, "../src/verify/verify.ts"));
    verified = await verifyLatest(root, dir => module.verifyNight(dir));
  }
  writeSite(root, readSite(root, verified));
  if (process.argv.includes("--build")) {
    const { chunks, landing } = buildConsole(root);
    const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} kB`;
    console.log("\nGzipped JavaScript per chunk:");
    for (const [name, bytes] of chunks) console.log(`  ${kb(bytes).padStart(9)}  ${name}`);
    console.log(`Landing page first load: ${kb(landing)} gzipped (budget ${kb(LANDING_BUDGET)})`);
    if (landing > LANDING_BUDGET) {
      console.error("The landing page's first load is over budget.");
      process.exitCode = 1;
    }
  }
}
