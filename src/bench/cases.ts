// bench/cases.json (BackportBench) and tracebench/cases.json (TraceBench): schemas, loading and writing.
// Writing is atomic and refuses to replace an existing (possibly hand-edited) file unless forced.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { LINE_NAME_PATTERN } from "../config.js";
import { isMissingFile, writeFileAtomic } from "../durability/fsutil.js";

export const BENCH_CASES_FILE = "bench/cases.json";
export const TRACE_CASES_FILE = "tracebench/cases.json";

/** Case ids become file names and branch names (replay/<line>-<id>, sternway/bench-<id>). No "_" (see benchCellId). */
export const CASE_ID_PATTERN = /^[a-z0-9][a-z0-9.-]*$/;
const SHA_PATTERN = /^[0-9a-f]{7,40}$/;

const caseId = z.string().regex(CASE_ID_PATTERN, "id must be lowercase letters, digits, '.' and '-'");
const sha = z.string().regex(SHA_PATTERN, "must be a hex commit SHA");
const prNumber = z.number().int().positive();
const lineName = z.string().regex(LINE_NAME_PATTERN, "line name must contain only letters, digits, '_' and '.'");

export const benchCaseSchema = z.strictObject({
  id: caseId,
  kind: z.enum(["hand", "bot", "none"]),
  split: z.enum(["dev", "report"]),
  sourcePr: prNumber,
  sourceMergeSha: sha,
  line: lineName,
  humanBackportPr: prNumber.optional(),
  humanBackportMergeSha: sha.optional(),
  preBackportSha: sha.optional(),
});

export type BenchCase = z.infer<typeof benchCaseSchema>;
export type BenchSplit = BenchCase["split"];

const advisoryLineSchema = z.strictObject({
  line: lineName,
  vulnerableRange: z.string().min(1),
  patchedVersions: z.string().min(1).nullable(),
});

export const traceCaseSchema = z.strictObject({
  id: caseId,
  kind: z.enum(["advisory", "control"]),
  advisoryId: z.string().min(1).optional(),
  fixPr: prNumber,
  fixCommit: sha,
  lines: z.array(advisoryLineSchema),
});

export type TraceCase = z.infer<typeof traceCaseSchema>;
export type AdvisoryLine = z.infer<typeof advisoryLineSchema>;

function uniqueIds(cases: readonly { id: string }[], ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  cases.forEach((item, index) => {
    if (seen.has(item.id)) ctx.addIssue({ code: "custom", message: `duplicate id "${item.id}"`, path: [index, "id"] });
    seen.add(item.id);
  });
}

export const benchCasesSchema = z.array(benchCaseSchema).superRefine(uniqueIds);
export const traceCasesSchema = z.array(traceCaseSchema).superRefine(uniqueIds);

export class CasesError extends Error {
  override readonly name = "CasesError";
}

function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `  - ${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`).join("\n");
}

async function loadCases<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) throw new CasesError(`${path} does not exist; build it with sternway bench pick first`);
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new CasesError(`${path} is not valid JSON: ${(error as Error).message}`);
  }
  const result = schema.safeParse(value);
  if (!result.success) throw new CasesError(`invalid ${path}; refusing to run:\n${describeIssues(result.error)}`);
  return result.data;
}

export function loadBenchCases(path = BENCH_CASES_FILE): Promise<BenchCase[]> {
  return loadCases(path, benchCasesSchema);
}

export function loadTraceCases(path = TRACE_CASES_FILE): Promise<TraceCase[]> {
  return loadCases(path, traceCasesSchema);
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

/** Writes the cases atomically; an existing file is never replaced without `force`. */
export async function writeCases(path: string, cases: readonly unknown[], force: boolean): Promise<void> {
  if (!force && (await fileExists(path))) throw new CasesError(`${path} already exists (it may be hand-edited); pass --force to replace it`);
  await writeFileAtomic(path, `${JSON.stringify(cases, null, 2)}\n`);
}

/** A stable hash of a case id: the dev split never changes between runs or machines. */
export function stableHash(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

/** The first `dev` cases by stable hash of the id go to the dev split; the rest are reported. */
export function assignSplits<T extends { id: string }>(cases: readonly T[], dev: number): (T & { split: BenchSplit })[] {
  const devIds = new Set(
    [...cases]
      .sort((a, b) => stableHash(a.id).localeCompare(stableHash(b.id)))
      .slice(0, Math.max(0, dev))
      .map((item) => item.id),
  );
  return cases.map((item) => ({ ...item, split: devIds.has(item.id) ? "dev" : "report" }));
}

/** The cell id of a replay: sw-<sourcePr>-bench_<id with '-' as '_'>, which fits the cell id and checkpoint patterns. */
export function benchCellId(item: Pick<BenchCase, "id" | "sourcePr">): `sw-${number}-${string}` {
  return `sw-${item.sourcePr}-bench_${item.id.replaceAll("-", "_")}`;
}
