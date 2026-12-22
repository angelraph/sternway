// The Assayer's exposure repo (bare origin, lines 0.x unknown / 1.x not_affected / 2.x affected, clean pick) plus
//   3.x: the bug behind an indirection on the same line the fix changes → the pick conflicts (semantic);
//        a fake Tirion that appends RESOLUTION and takes the fix's test file turns the test green.
import { join } from "node:path";
import type { TirionCommand } from "../../src/adapters/tirion.js";
import type { BackportCellDeps, BackportCellInput } from "../../src/workflow/backport-cell.js";
import type { SonarReader } from "../../src/crew/assayer.js";
import type { Cell, CellId, LineName } from "../../src/types.js";
import { commitFiles, git } from "../helpers/git-repo.js";
import { NIGHT, TESTS, createAssayerRepo, type AssayerRepo } from "./assayer-repo.js";
import { makeCell } from "./cell.js";
import { TEST_FILE } from "./exposure-repo.js";
import { fakeTirion } from "./wright-repo.js";

export { NIGHT } from "./assayer-repo.js";

export const RESOLUTION = "impl = (s) => s.trim();\n";

export interface CellRepo extends AssayerRepo {
  line3: string;
}

export async function createCellRepo(root: string): Promise<CellRepo> {
  const fx = await createAssayerRepo(root);
  await git(fx.dir, "checkout", "-q", "-b", "3.x", fx.lines["2.x"]);
  const line3 = await commitFiles(fx.dir, { "src/parse.mjs": "let impl = (s) => s.trimStart();\nexport const parse = (s) => impl(s);\n" }, "3.x: parse through impl");
  await git(fx.dir, "checkout", "-q", "main");
  return { ...fx, line3 };
}

export type CellLine = "0.x" | "1.x" | "2.x" | "3.x";

export function lineBase(fx: CellRepo, line: CellLine): string {
  return line === "3.x" ? fx.line3 : fx.lines[line];
}

/** A queued cell sw-<pr>-<line> for the fix of the exposure repo. */
export function queuedCell(fx: CellRepo, pr: number, line: CellLine, labels: string[] = []): Cell {
  const lineName: LineName = line;
  const id: CellId = `sw-${pr}-${lineName}`;
  return makeCell({
    id,
    line: lineName,
    baseSha: lineBase(fx, line),
    status: "queued",
    evidenceDir: `runs/${NIGHT}/evidence/${id}`,
    fix: {
      pr,
      mergeSha: fx.fixSha,
      title: "fix: trim both ends",
      body: "parse() must trim both ends.",
      labels,
      files: ["src/parse.mjs", TEST_FILE],
      testFiles: [TEST_FILE],
      additions: 7,
      deletions: 1,
      mergedAt: "2026-12-18T10:00:00Z",
    },
  });
}

/** The fake Tirion that resolves a 3.x conflict for real; `mode` "hang" stops it before it does. */
export function resolvingTirion(fx: CellRepo, mode = "ok"): TirionCommand {
  return fakeTirion(mode, "--fake-edit", "src/parse.mjs", "--fake-text-b64", Buffer.from(RESOLUTION).toString("base64"), "--fake-take", `${fx.fixSha}:${TEST_FILE}`);
}

export function cellConfig(): BackportCellInput["config"] {
  return {
    tests: TESTS,
    budget: { maxDiffRatio: 3, allowedExtraPaths: ["test/**"] },
    sensitivePaths: [],
    pilot: { classifierModel: "test:none", classifierTimeoutSec: 5 },
    wright: { timeoutSec: 60, passEnv: [] },
    sonar: { organization: "o", projectKey: "p", analysisTimeoutSec: 30, pollSec: 10, gateOn: "pull_request" },
  };
}

export function cellInput(fx: CellRepo, cell: Cell): BackportCellInput {
  return { cell, repo: fx.dir, stateRoot: fx.stateRoot, config: cellConfig(), repoRef: { owner: "acme", repo: "patient" } };
}

export const semanticClassifier: NonNullable<BackportCellDeps["classifier"]> = async () => ({ classification: "semantic", reason: "the line parses through impl" });

/** SonarQube by script: one entry per analysis read; "WAIT" means no analysis yet. The last entry repeats. */
export function scriptedSonar(script: ("OK" | "ERROR" | "WAIT")[]): SonarReader & { reads: string[] } {
  let index = 0;
  const reads: string[] = [];
  let current: "OK" | "ERROR" | "WAIT" = "OK";
  return {
    reads,
    waitForAnalysis: async (_projectKey: string, sha: string) => {
      current = script[Math.min(index++, script.length - 1)] ?? "OK";
      reads.push(sha);
      if (current === "WAIT") throw new Error(`no analysis of ${sha} yet`);
      return { date: "2025-12-22T00:00:00+0000", revision: sha };
    },
    projectStatus: async () =>
      current === "ERROR" ? { status: "ERROR", conditions: [{ metricKey: "new_coverage", status: "ERROR", actualValue: "50", errorThreshold: "80" }] } : { status: "OK", conditions: [] },
    issues: async () => [],
  };
}

export function runsRoot(fx: CellRepo): string {
  return join(fx.root, "runs");
}
