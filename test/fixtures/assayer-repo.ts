// The exposure repo with a bare origin, and Assayer cells on its affected line 2.x, each in its own worktree:
//   clean:    the fix cherry-picked cleanly                          → the test goes red → green
//   resolved: a Wright-style commit (trailer) that carries the fix   → red → green
//   unfixed:  a Wright-style commit with the test but not the fix    → still red
//   empty:    a Wright-style empty commit that says the line is fine → the head has the base's tree
//   own_test: the line's own passing copy of the test, not the fix   → green only on the line's copy
import { join } from "node:path";
import { cherryPick, ensureWorktree } from "../../src/adapters/git.js";
import { shellQuote, survey } from "../../src/crew/surveyor.js";
import { cellTrailer } from "../../src/crew/wright.js";
import type { Cell, CellId } from "../../src/types.js";
import { commitFiles, git } from "../helpers/git-repo.js";
import { TEST_FILE, createExposureRepo, exposureCell, type ExposureRepo } from "./exposure-repo.js";

/** Node by its absolute path, so no test command resolves a binary through PATH. */
export const NODE = shellQuote(process.execPath);
export const TESTS = { perCell: `${NODE} --test {files}`, suite: `${NODE} --test ${TEST_FILE}`, timeoutSec: 60, testGlobs: ["test/**"] };
export const BROKEN_SUITE = `${NODE} -e "console.log('suite says no'); process.exit(3)"`;
export const NIGHT = "2026-12-19";

export interface AssayerRepo extends ExposureRepo {
  root: string;
  origin: string;
  stateRoot: string;
  runDir: string;
}

export async function createAssayerRepo(root: string): Promise<AssayerRepo> {
  const repo = await createExposureRepo(root);
  const origin = join(root, "origin.git");
  await git(root, "init", "-q", "--bare", origin);
  await git(repo.dir, "remote", "add", "origin", origin);
  return { ...repo, root, origin, stateRoot: join(root, "state"), runDir: join(root, "runs", NIGHT) };
}

export type AssayerCellKind = "clean" | "resolved" | "unfixed" | "empty" | "own_test";

/** What Tirion wrote in the empty commit. */
export const EMPTY_MESSAGE = "No change: 2.x already handles this\n\nThe line trims both ends already, so nothing to backport.";

/** A test of the same name that passes on any line: the line's own copy, not the fix's. */
const OWN_TEST = `import { test } from "node:test";\ntest("parse trims both ends", () => {});\n`;

export interface PreparedCell {
  cell: Cell;
  worktreePath: string;
  head: string;
}

/** Cell `sw-<n>-2.x` with its branch prepared; `surveyed` first runs the Surveyor, which leaves expose.json. */
export async function prepareCell(fx: AssayerRepo, n: number, kind: AssayerCellKind, surveyed = false): Promise<PreparedCell> {
  const id: CellId = `sw-${n}-2.x`;
  let cell: Cell = { ...exposureCell(fx, "2.x"), id, exposure: "affected" };
  if (surveyed) await survey({ cell, repo: fx.dir, stateRoot: fx.stateRoot, runDir: fx.runDir, config: { tests: TESTS } });
  const wt = (await ensureWorktree(fx.dir, id, "2.x", cell.baseSha, fx.stateRoot)).path;

  if (kind === "clean") {
    const pick = await cherryPick(wt, fx.fixSha);
    const head = pick.headSha ?? "";
    return { cell: { ...cell, pick: { result: "clean", sha: head } }, worktreePath: wt, head };
  }
  if (kind === "empty" || kind === "own_test") {
    let head: string;
    if (kind === "empty") {
      await git(wt, "commit", "-q", "--allow-empty", "-m", `${EMPTY_MESSAGE}\n\n${cellTrailer(id)}`);
      head = await git(wt, "rev-parse", "HEAD");
    } else {
      head = await commitFiles(wt, { [TEST_FILE]: OWN_TEST, "src/own-note.mjs": "export const note = 1;\n" }, `test: keep the line's own test\n\n${cellTrailer(id)}`);
    }
    cell = { ...cell, pick: { result: "conflict", conflictClass: "semantic", reason: "test" }, wright: { attempts: 1, commitSha: head } };
    return { cell, worktreePath: wt, head };
  }
  const testSource = `${await git(fx.dir, "show", `${fx.fixSha}:${TEST_FILE}`)}\n`;
  const files: Record<string, string> = { [TEST_FILE]: testSource };
  if (kind === "resolved") files["src/parse.mjs"] = "export const parse = (s) => s.trim();\n";
  const head = await commitFiles(wt, files, `fix: trim both ends (5.x)\n\n${cellTrailer(id)}`);
  cell = { ...cell, pick: { result: "conflict", conflictClass: "semantic", reason: "test" }, wright: { attempts: 1, commitSha: head } };
  return { cell, worktreePath: wt, head };
}

/** A further Wright commit with the trailer on top of the branch (what a retry leaves). */
export async function wrightRetryCommit(prepared: PreparedCell, file = "src/parse-note.mjs"): Promise<PreparedCell> {
  const head = await commitFiles(prepared.worktreePath, { [file]: "export const note = 1;\n" }, `fix: address Sonar\n\n${cellTrailer(prepared.cell.id)}`);
  const cell: Cell = { ...prepared.cell, wright: { ...(prepared.cell.wright ?? { attempts: 1 }), attempts: 2, commitSha: head } };
  return { cell, worktreePath: prepared.worktreePath, head };
}
