// A patient repo for the Tracer: 40 commits on main, tags v1.0.0 … v1.4.0, and two release lines.
//   commit 1   adds src/parse.mjs (correct)       commit 17  introduces the bug (trimStart)
//   commit 35  fixes it and adds TEST_FILE        commit 36  a later commit (its parent already has the fix)
//   tags: v1.0.0@8, v1.1.0@20, v1.2.0@26, v1.3.0@30, v1.4.0@33
//   1.x: branched from v1.1.0, tags v1.1.1 and v1.1.2 (carries the bug)
//   0.x: branched from v1.0.0, tag v1.0.1 (older than the bug)
// With `skipStretch`, src/parse.mjs is moved away for commits 10-33, so the test cannot import there.
import { join } from "node:path";
import type { Fix } from "../../src/types.js";
import type { TracerInput } from "../../src/crew/tracer.js";
import { commitFiles, git, initRepo } from "../helpers/git-repo.js";

export const TEST_FILE = "test/parse.test.mjs";
export const PROBE_LOG_ENV = "STERNWAY_PROBE_LOG";
export const COMMITS = 40;
export const BUG_COMMIT = 17;
export const FIX_COMMIT = 35;
export const MAIN_TAGS: Record<number, string> = { 8: "v1.0.0", 20: "v1.1.0", 26: "v1.2.0", 30: "v1.3.0", 33: "v1.4.0" };

const LIB = "src/parse.mjs";
const MOVED_LIB = "src/parse-moved.mjs";
const CORRECT = "export const parse = (s) => s.trim();\n";
const BUGGY = "export const parse = (s) => s.trimStart();\n";

// The test records the commit it runs on (HEAD is detached during probes) when the env var names a
// file, and imports the module lazily so a missing module is reported as ERR_MODULE_NOT_FOUND.
const TEST_SOURCE = `import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const probeLog = process.env.${PROBE_LOG_ENV};
if (probeLog) appendFileSync(probeLog, readFileSync(join(process.cwd(), ".git", "HEAD"), "utf8").trim() + "\\n");

test("parse trims both ends", async () => {
  const { parse } = await import("../src/parse.mjs");
  assert.equal(parse("  a  "), "a");
});
`;

export interface TraceRepo {
  dir: string;
  /** commits[i] is the SHA of commit i (1-based; commits[0] is unused). */
  commits: string[];
  tags: Record<string, string>;
}

function libAt(commit: number, skipStretch: boolean): string {
  return skipStretch && commit >= 10 && commit <= 33 ? MOVED_LIB : LIB;
}

async function mainCommit(dir: string, i: number, skipStretch: boolean): Promise<string> {
  const notes = { "notes.txt": `commit ${i}\n` };
  if (skipStretch && (i === 10 || i === 34)) await git(dir, "mv", libAt(i - 1, true), libAt(i, true));
  if (i === 1) return commitFiles(dir, { ...notes, [LIB]: CORRECT, "README.md": "patient\n" }, "initial");
  if (i === BUG_COMMIT) return commitFiles(dir, { ...notes, [libAt(i, skipStretch)]: BUGGY }, "perf: faster parse");
  if (i === FIX_COMMIT) return commitFiles(dir, { ...notes, [LIB]: CORRECT, [TEST_FILE]: TEST_SOURCE }, "fix: trim both ends (#35)");
  return commitFiles(dir, notes, `chore: commit ${i}`);
}

async function lineCommits(dir: string, line: string, from: string, tags: string[]): Promise<void> {
  await git(dir, "checkout", "-q", "-b", line, from);
  for (const tag of tags) {
    await commitFiles(dir, { [`${line}.txt`]: `${tag}\n` }, `release ${tag}`);
    await git(dir, "tag", tag);
  }
}

export async function createTraceRepo(root: string, options: { skipStretch?: boolean } = {}): Promise<TraceRepo> {
  const skipStretch = options.skipStretch === true;
  const dir = join(root, skipStretch ? "patient-skips" : "patient");
  await initRepo(dir);
  const commits = [""];
  const tags: Record<string, string> = {};
  for (let i = 1; i <= COMMITS; i++) {
    const sha = await mainCommit(dir, i, skipStretch);
    commits.push(sha);
    const tag = MAIN_TAGS[i];
    if (tag !== undefined) {
      await git(dir, "tag", tag);
      tags[tag] = sha;
    }
  }
  await lineCommits(dir, "1.x", "v1.1.0", ["v1.1.1", "v1.1.2"]);
  await lineCommits(dir, "0.x", "v1.0.0", ["v1.0.1"]);
  for (const tag of ["v1.1.1", "v1.1.2", "v1.0.1"]) tags[tag] = await git(dir, "rev-parse", tag);
  await git(dir, "checkout", "-q", "main");
  return { dir, commits, tags };
}

export function traceFix(repo: TraceRepo, mergeCommit = FIX_COMMIT): Fix {
  return {
    pr: 35,
    mergeSha: repo.commits[mergeCommit] ?? "",
    title: "fix: trim both ends",
    body: "",
    labels: [],
    files: [LIB, TEST_FILE],
    testFiles: [TEST_FILE],
    additions: 12,
    deletions: 1,
    mergedAt: "2026-12-18T10:00:00Z",
  };
}

export function traceConfig(trace: Partial<TracerInput["config"]["trace"]> = {}): TracerInput["config"] {
  return {
    lines: ["1.x", "0.x"],
    tests: { perCell: "node --test {files}", suite: "npm test", timeoutSec: 60, testGlobs: ["test/**"] },
    trace: { maxTags: 40, maxProbes: 14, tagPattern: String.raw`^v\d+\.\d+\.\d+$`, ...trace },
  };
}
