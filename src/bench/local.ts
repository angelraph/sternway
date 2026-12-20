// Local-git facts the bench runners share: a fix rebuilt from its commit, diff stats, result-file helpers.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { commitInfo, diffNumstat, resolveCommit } from "../adapters/git.js";
import { isMissingFile, writeFileAtomic } from "../durability/fsutil.js";
import { parseNumstat, type DiffStats } from "../policy/budget.js";
import { matchesAnyGlob } from "../policy/glob.js";
import type { Fix } from "../types.js";

/** Full SHA of `ref`, or undefined when the clone does not have it. */
export async function tryResolve(repo: string, ref: string): Promise<string | undefined> {
  try {
    return await resolveCommit(repo, ref);
  } catch {
    return undefined;
  }
}

/** What a commit changed against its first parent (for a merge: the whole merged branch). */
export async function commitStats(repo: string, sha: string): Promise<DiffStats> {
  return parseNumstat(await diffNumstat(repo, `${sha}^1`, sha));
}

/** The fix as the crew sees it, rebuilt from the local commit: files, test files (by globs), churn, message. */
export async function fixFromCommit(repo: string, pr: number, sha: string, testGlobs: readonly string[]): Promise<Fix> {
  const info = await commitInfo(repo, sha);
  const stats = await commitStats(repo, sha);
  return {
    pr,
    mergeSha: info.sha,
    title: info.subject,
    body: info.body,
    labels: [],
    files: stats.files,
    testFiles: stats.files.filter((file) => matchesAnyGlob(file, testGlobs)),
    additions: stats.additions,
    deletions: stats.deletions,
    mergedAt: info.date,
  };
}

export async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

const DATE_DIR = /^\d{4}-\d{2}-\d{2}$/;

async function listNames(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
}

/**
 * The results date of this run: the newest results/<date>/ folder without its results/<date>.json summary (a run
 * cut off before it finished, so it resumes there), else today (UTC).
 */
export async function resultsDate(resultsDir: string, now: Date): Promise<string> {
  const names = await listNames(resultsDir);
  const summaries = new Set(names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)));
  const open = names.filter((name) => DATE_DIR.test(name) && !summaries.has(name)).sort((a, b) => b.localeCompare(a));
  return open[0] ?? now.toISOString().slice(0, 10);
}

/** The newest results/<date>.json summary, if any. */
export async function latestSummary<T>(resultsDir: string): Promise<T | undefined> {
  const dates = (await listNames(resultsDir))
    .filter((name) => name.endsWith(".json") && DATE_DIR.test(name.slice(0, -".json".length)))
    .sort((a, b) => b.localeCompare(a));
  const [newest] = dates;
  return newest === undefined ? undefined : readJson<T>(join(resultsDir, newest));
}

export function minutesBetween(from: string, to: Date): number {
  return Math.round(Math.max(0, to.getTime() - Date.parse(from)) / 6000) / 10;
}
