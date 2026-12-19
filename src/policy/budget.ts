// Diff budget: backport churn <= maxDiffRatio x original churn, files within fix.files + allowedExtraPaths.
// Pure functions (SPEC section 8, "Diff budget").
import { matchesAnyGlob } from "./glob.js";

export interface DiffStats {
  additions: number;
  deletions: number;
  files: string[];
}

export interface BudgetVerdict {
  ok: boolean;
  /** Backport churn divided by the original churn (Infinity when the original changed nothing). */
  ratio: number;
  /** Changed files outside the allowed paths. */
  extraFiles: string[];
  /** Why the budget was exceeded; undefined when ok. */
  reason?: string;
}

/** Which paths a backport may change: exact files plus repo-relative globs. */
export interface AllowedPaths {
  files: string[];
  globs: string[];
}

export interface BudgetInput {
  original: Pick<DiffStats, "additions" | "deletions">;
  backport: DiffStats;
  maxDiffRatio: number;
  allowed: AllowedPaths;
}

function normalize(path: string): string {
  return path.replaceAll("\\", "/");
}

/** The files the fix touched plus its tests, and the configured extra globs. */
export function allowedPathsFor(fix: { files: readonly string[]; testFiles: readonly string[] }, allowedExtraPaths: readonly string[]): AllowedPaths {
  return { files: [...new Set([...fix.files, ...fix.testFiles].map(normalize))].sort((a, b) => a.localeCompare(b)), globs: [...allowedExtraPaths] };
}

export function isAllowedPath(path: string, allowed: AllowedPaths): boolean {
  const normalized = normalize(path);
  return allowed.files.includes(normalized) || matchesAnyGlob(normalized, allowed.globs);
}

export function churn(stats: Pick<DiffStats, "additions" | "deletions">): number {
  return stats.additions + stats.deletions;
}

/** The largest backport churn the budget admits. */
export function maxChurn(original: Pick<DiffStats, "additions" | "deletions">, maxDiffRatio: number): number {
  return Math.floor(maxDiffRatio * churn(original));
}

export function checkBudget(input: BudgetInput): BudgetVerdict {
  const originalChurn = churn(input.original);
  const backportChurn = churn(input.backport);
  let ratio = 0;
  if (backportChurn > 0) ratio = originalChurn === 0 ? Number.POSITIVE_INFINITY : backportChurn / originalChurn;
  const extraFiles = input.backport.files.filter((file) => !isAllowedPath(file, input.allowed));
  const problems: string[] = [];
  if (extraFiles.length > 0) problems.push(`changes paths outside the allowed set: ${extraFiles.join(", ")}`);
  if (backportChurn > maxChurn(input.original, input.maxDiffRatio)) {
    problems.push(`changes ${backportChurn} lines, more than ${input.maxDiffRatio}x the fix's ${originalChurn}`);
  }
  if (problems.length === 0) return { ok: true, ratio, extraFiles };
  return { ok: false, ratio, extraFiles, reason: problems.join("; ") };
}

/**
 * Parses `git diff --numstat --no-renames` output. A binary file ("-\t-\tpath") counts as one changed
 * line so it can never slip through the budget for free.
 */
export function parseNumstat(text: string): DiffStats {
  const stats: DiffStats = { additions: 0, deletions: 0, files: [] };
  for (const line of text.split("\n")) {
    const fields = line.replace("\r", "").split("\t");
    if (fields.length < 3) continue;
    const [added = "", deleted = "", ...rest] = fields;
    const path = rest.join("\t");
    if (path === "") continue;
    if (added === "-" || deleted === "-") {
      stats.additions += 1;
    } else {
      stats.additions += Number(added) || 0;
      stats.deletions += Number(deleted) || 0;
    }
    stats.files.push(normalize(path));
  }
  return stats;
}
