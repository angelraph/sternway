// A patient repo for the Pilot: five fixes on main and one line per kind of pick.
//   1.x: untouched since the base         → fix 1 (a merge commit) picks cleanly
//   2.x: changed the line next to fix 2's  → context-only conflict      → mechanical
//   3.x: deleted src/feature.js            → fix 3 modifies it          → FEATURE_ABSENT
//   4.x: changed lib/security/auth.js      → fix 4 changes the same line → SECURITY_SENSITIVE
//   5.x: changed the limit fix 5 changes   → a real semantic conflict    → the classifier
import { join } from "node:path";
import type { Cell, LineName } from "../../src/types.js";
import { commitFiles, git, initRepo } from "../helpers/git-repo.js";
import { makeCell } from "./cell.js";

export const PILOT_LINES = ["1.x", "2.x", "3.x", "4.x", "5.x"] as const;
export type PilotLine = (typeof PILOT_LINES)[number];

export interface PilotFix {
  sha: string;
  files: string[];
  testFiles: string[];
}

export interface PilotRepo {
  dir: string;
  lines: Record<PilotLine, string>;
  fixes: Record<PilotLine, PilotFix>;
}

const BASE_FILES: Record<string, string> = {
  "src/clean.js": "export const clean = 1;\n",
  "src/ctx.js": "one\ntwo\nthree\nfour\nfive\n",
  "src/feature.js": "export const feature = 1;\n",
  "lib/security/auth.js": "check\nallow\n",
  "src/sem.js": "export const limit = 10;\n",
};

/** What each fix changes in its source file, and the line's own change (undefined: none; null: deleted). */
const SCENARIOS: Record<PilotLine, { file: string; fix: string; line: string | null | undefined }> = {
  "1.x": { file: "src/clean.js", fix: "export const clean = 2;\n", line: undefined },
  "2.x": { file: "src/ctx.js", fix: "one\ntwo\nTHREE\nfour\nfive\n", line: "one\nTWO\nthree\nfour\nfive\n" },
  "3.x": { file: "src/feature.js", fix: "export const feature = 2;\n", line: null },
  "4.x": { file: "lib/security/auth.js", fix: "check\ndeny\n", line: "check\nallow-all\n" },
  "5.x": { file: "src/sem.js", fix: "export const limit = 5;\n", line: "export const limit = 20;\n" },
};

async function commitFix(dir: string, line: PilotLine): Promise<PilotFix> {
  const { file, fix } = SCENARIOS[line];
  const testFile = `test/fix-${line}.test.js`;
  const files = { [file]: fix, [testFile]: `// test for ${line}\n` };
  if (line !== "1.x") return { sha: await commitFiles(dir, files, `fix: ${line}`), files: [file, testFile], testFiles: [testFile] };
  // Fix 1 lands as a real merge commit, so the pick needs -m 1.
  await git(dir, "checkout", "-q", "-b", "fix-1");
  await commitFiles(dir, files, "fix: clean");
  await git(dir, "checkout", "-q", "main");
  await git(dir, "merge", "-q", "--no-ff", "-m", "Merge pull request #1", "fix-1");
  return { sha: await git(dir, "rev-parse", "HEAD"), files: [file, testFile], testFiles: [testFile] };
}

export async function createPilotRepo(root: string): Promise<PilotRepo> {
  const dir = join(root, "patient");
  await initRepo(dir);
  const base = await commitFiles(dir, BASE_FILES, "initial");

  const lines = {} as Record<PilotLine, string>;
  for (const line of PILOT_LINES) {
    const change = SCENARIOS[line].line;
    await git(dir, "checkout", "-q", "-b", `line-${line}`, base);
    if (change === null) {
      await git(dir, "rm", "-q", SCENARIOS[line].file);
      await git(dir, "commit", "-q", "-m", `${line}: drop the feature`);
    } else if (change !== undefined) {
      await commitFiles(dir, { [SCENARIOS[line].file]: change }, `${line}: diverge`);
    }
    lines[line] = await git(dir, "rev-parse", "HEAD");
  }

  await git(dir, "checkout", "-q", "main");
  const fixes = {} as Record<PilotLine, PilotFix>;
  for (const line of PILOT_LINES) fixes[line] = await commitFix(dir, line);
  return { dir, lines, fixes };
}

/** An affected cell for `line`'s fix; `pr` picks the cell id, so one scenario can back several cells. */
export function pilotCell(fixture: PilotRepo, line: PilotLine, pr: number, labels: string[] = []): Cell {
  const lineName: LineName = line;
  const fix = fixture.fixes[line];
  return makeCell({
    id: `sw-${pr}-${lineName}`,
    line: lineName,
    baseSha: fixture.lines[line],
    status: "running",
    exposure: "affected",
    evidenceDir: `state/evidence/sw-${pr}-${lineName}`,
    fix: { pr, mergeSha: fix.sha, title: `fix: ${line}`, body: "", labels, files: fix.files, testFiles: fix.testFiles, additions: 2, deletions: 1, mergedAt: "2026-12-18T10:00:00Z" },
  });
}
