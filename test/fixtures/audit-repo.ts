// A patient repo for `sternway audit`: one fix (#1) on main with its test, a fix without a test (#3), a non-fix (#2),
// and one release line per decision:
//   0.x  before src/parse.mjs existed      → the test cannot import it (MODULE_NOT_FOUND) → unknown
//   1.x  the original, correct parse()     → green                                        → not-affected
//   2.x  the bug                           → red                                          → affected-not-backported
//   3.x  the bug + `cherry-pick -x` of #1  →                                              → backported (cherry-pick)
//   4.x  the bug + a hand port "(#1)"      →                                              → backported (subject)
//   5.x  the bug; a merged PR names #1     →                                              → backported (pr)
//   6.x  the bug; its tests.setup fails    →                                              → unknown (setup_failed)
//   7.x  branched after the fix            →                                              → backported (fix-commit)
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MergedPull } from "../../src/adapters/github.js";
import { parseConfig, type SternwayConfig } from "../../src/config.js";
import { commitFile, commitFiles, git, initRepo } from "../helpers/git-repo.js";

export const TEST_FILE = "test/parse.test.mjs";
export const AUDIT_LINES = ["0.x", "1.x", "2.x", "3.x", "4.x", "5.x", "6.x", "7.x"] as const;
export const FAILING_SETUP = 'node -e "process.exit(3)"';

const TEST_SOURCE = `import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parse.mjs";

test("parse trims both ends", () => {
  assert.equal(parse("  a  "), "a");
});
`;
const FIXED = "export const parse = (s) => s.trim();\n";

export interface AuditRepo {
  dir: string;
  fixSha: string;
  /** The config file STERNWAY_CONFIG can point at. */
  configPath: string;
}

/** The .sternway.yml content: no dependency setup (the patient has none). */
function rawConfig(lines: readonly string[]): Record<string, unknown> {
  return {
    source: "main",
    lines: [...lines],
    since: "2000-01-01",
    tests: { suite: "npm test", setup: "", timeoutSec: 60, testGlobs: ["test/**"] },
    package: { ecosystem: "npm", name: "patient" },
    sonar: { organization: "acme", projectKey: "acme_patient" },
  };
}

/** The config with 6.x's tests.setup failing (when 6.x is audited). */
export function auditConfig(lines: readonly string[] = AUDIT_LINES): SternwayConfig {
  const overrides = lines.includes("6.x") ? { lineOverrides: { "6.x": { tests: { setup: FAILING_SETUP } } } } : {};
  return parseConfig({ ...rawConfig(lines), ...overrides });
}

async function branchWith(dir: string, branch: string, from: string, change: () => Promise<unknown>): Promise<void> {
  await git(dir, "checkout", "-q", "-b", branch, from);
  await change();
  await git(dir, "checkout", "-q", "main");
}

export async function createAuditRepo(root: string): Promise<AuditRepo> {
  const dir = join(root, "patient");
  await initRepo(dir);
  await commitFile(dir, "README.md", "patient\n", "initial");
  await git(dir, "branch", "0.x");
  await commitFile(dir, "src/parse.mjs", FIXED, "add parse");
  await git(dir, "branch", "1.x");
  const bug = await commitFile(dir, "src/parse.mjs", "export const parse = (s) => s.trimStart();\n", "perf: faster parse (bug)");
  for (const line of ["2.x", "5.x", "6.x"]) await git(dir, "branch", line, bug);
  const fixSha = await commitFiles(dir, { "src/parse.mjs": FIXED, [TEST_FILE]: TEST_SOURCE }, "fix: trim both ends (#1)");
  await git(dir, "branch", "7.x");
  await commitFile(dir, "docs/a.md", "docs\n", "docs: a page (#2)");
  await commitFile(dir, "src/other.mjs", "export const other = 1;\n", "fix: other without a test (#3)");
  await branchWith(dir, "3.x", bug, () => git(dir, "cherry-pick", "-x", fixSha));
  await branchWith(dir, "4.x", bug, () => commitFiles(dir, { "src/parse.mjs": FIXED }, "fix: trim both ends on 4.x (#1)"));
  const configPath = join(root, "sternway.yml");
  await writeFile(configPath, JSON.stringify(rawConfig(AUDIT_LINES)));
  return { dir, fixSha, configPath };
}

/** The merged PR into 5.x that names #1 (GitHub's view). */
export function backportPull(): MergedPull {
  return { number: 9, title: "[5.x] fix: trim both ends", body: "Backport of #1.", mergedAt: "2026-12-19T10:00:00Z", mergeSha: "f".repeat(40), author: "maintainer" };
}
