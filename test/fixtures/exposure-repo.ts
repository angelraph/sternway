// A patient repo with one fix on main and three lines that react differently to the fix's test.
//   0.x: before src/parse.mjs existed      → the test cannot import it  → unknown
//   1.x: the original, correct parse()     → the test passes            → not_affected
//   2.x: the bug                           → the test fails             → affected
//   main: the fix, plus test/parse.test.mjs
import { join } from "node:path";
import type { Cell, LineName } from "../../src/types.js";
import { commitFile, commitFiles, git, initRepo } from "../helpers/git-repo.js";
import { makeCell } from "./cell.js";

export const TEST_FILE = "test/parse.test.mjs";

const TEST_SOURCE = `import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parse.mjs";

test("parse trims both ends", () => {
  assert.equal(parse("  a  "), "a");
});
`;

export interface ExposureRepo {
  dir: string;
  fixSha: string;
  lines: Record<"0.x" | "1.x" | "2.x", string>;
}

export async function createExposureRepo(root: string): Promise<ExposureRepo> {
  const dir = join(root, "patient");
  await initRepo(dir);
  const v0 = await commitFile(dir, "README.md", "patient\n", "initial");
  await git(dir, "branch", "0.x");
  const v1 = await commitFile(dir, "src/parse.mjs", "export const parse = (s) => s.trim();\n", "add parse");
  await git(dir, "branch", "1.x");
  const v2 = await commitFile(dir, "src/parse.mjs", "export const parse = (s) => s.trimStart();\n", "perf: faster parse (bug)");
  await git(dir, "branch", "2.x");
  const fixSha = await commitFiles(dir, { "src/parse.mjs": "export const parse = (s) => s.trim();\n", [TEST_FILE]: TEST_SOURCE }, "fix: trim both ends");
  return { dir, fixSha, lines: { "0.x": v0, "1.x": v1, "2.x": v2 } };
}

export function exposureCell(fixture: ExposureRepo, line: keyof ExposureRepo["lines"]): Cell {
  const lineName: LineName = line;
  return makeCell({
    id: `sw-1-${lineName}`,
    line: lineName,
    baseSha: fixture.lines[line],
    status: "running",
    fix: {
      pr: 1,
      mergeSha: fixture.fixSha,
      title: "fix: trim both ends",
      body: "",
      labels: [],
      files: ["src/parse.mjs", TEST_FILE],
      testFiles: [TEST_FILE],
      additions: 7,
      deletions: 1,
      mergedAt: "2026-12-18T10:00:00Z",
    },
  });
}
