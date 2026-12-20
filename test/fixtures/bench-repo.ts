// BackportBench fixture: a patient repo with main and a 1.x line, three source fixes and two human backports, cloned
// so the lines are origin/<line> as in the real patient clone. Commits carry fixed dates (the "none" case's base is
// the line's tip at the source fix's merge time). git runs by its absolute path, never through PATH.
//   1.x  L1  b.mjs goes through `impl`                     (so the fix of b.mjs conflicts there)
//   main C   c.mjs bug, after 1.x branched                 (so 1.x is not affected by fix #13)
//   main #11 fix a.mjs + test/a.test.mjs      → backported by a bot  (#21, clean)
//   main #12 fix b.mjs + test/b.test.mjs      → backported by hand   (#22, resolved, with an extra test of its own)
//   main #13 fix c.mjs + test/c.test.mjs      → never backported
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { TirionCommand } from "../../src/adapters/tirion.js";
import type { BenchCase } from "../../src/bench/cases.js";
import type { BenchRunInput } from "../../src/bench/replay.js";
import { shellQuote } from "../../src/crew/surveyor.js";
import { fakeTirion, gitExecutablePath } from "./wright-repo.js";

const run = promisify(execFile);

export const NODE = shellQuote(process.execPath);
export const BENCH_TESTS = { perCell: `${NODE} --test {files}`, suite: `${NODE} -e "console.log('suite ok')"`, timeoutSec: 60, testGlobs: ["test/**"] };
export const RESOLUTION = "impl = (s) => s.trim();\n";
export const MISSING_SHA = "0123456789abcdef0123456789abcdef01234567";

export async function gitAt(dir: string, args: string[], when?: string): Promise<string> {
  const env = when === undefined ? process.env : { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
  return (await run(gitExecutablePath(), args, { cwd: dir, env })).stdout.trim();
}

export async function initDatedRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await gitAt(dir, ["init", "-q", "-b", "main"]);
  for (const [key, value] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["core.autocrlf", "false"],
    ["commit.gpgsign", "false"],
  ]) {
    await gitAt(dir, ["config", key ?? "", value ?? ""]);
  }
}

/** Writes the files, commits them at `when` and returns the new HEAD. */
export async function commitAt(dir: string, files: Record<string, string>, message: string, when: string): Promise<string> {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), text);
    await gitAt(dir, ["add", file]);
  }
  await gitAt(dir, ["commit", "-q", "-m", message], when);
  return gitAt(dir, ["rev-parse", "HEAD"]);
}

export function parseTest(module: string, input: string, expected: string, fn = "parse"): string {
  return [
    `import { test } from "node:test";`,
    `import assert from "node:assert/strict";`,
    `import { ${fn} } from "../src/${module}";`,
    "",
    `test("${fn} ${JSON.stringify(input).slice(1, -1)}", () => {`,
    `  assert.equal(${fn}(${JSON.stringify(input)}), ${JSON.stringify(expected)});`,
    "});",
    "",
  ].join("\n");
}

const TRIM_START = "export const parse = (s) => s.trimStart();\n";
const TRIM = "export const parse = (s) => s.trim();\n";

export interface BenchRepo {
  root: string;
  source: string;
  clone: string;
  stateRoot: string;
  benchDir: string;
  traceDir: string;
  runsRoot: string;
  sha: { fixA: string; fixB: string; fixC: string; humanA: string; humanB: string; line1: string };
  cases: BenchCase[];
}

export async function createBenchRepo(root: string): Promise<BenchRepo> {
  const source = join(root, "source");
  await initDatedRepo(source);
  await commitAt(
    source,
    { "README.md": "patient\n", "src/a.mjs": TRIM_START, "src/b.mjs": TRIM_START, "src/c.mjs": "export const shout = (s) => s.toUpperCase();\n" },
    "initial",
    "2026-01-01T10:00:00Z",
  );
  await gitAt(source, ["branch", "1.x"]);
  await gitAt(source, ["checkout", "-q", "1.x"]);
  const line1 = await commitAt(source, { "src/b.mjs": "let impl = (s) => s.trimStart();\nexport const parse = (s) => impl(s);\n" }, "1.x: parse through impl", "2026-01-02T10:00:00Z");
  await gitAt(source, ["checkout", "-q", "main"]);
  await commitAt(source, { "src/c.mjs": "export const shout = (s) => s.toLowerCase();\n" }, "perf: shout (bug)", "2026-01-03T10:00:00Z");
  const testA = parseTest("a.mjs", "  a  ", "a");
  const testB = parseTest("b.mjs", "  b  ", "b");
  const fixA = await commitAt(source, { "src/a.mjs": TRIM, "test/a.test.mjs": testA }, "fix: trim a (#11)", "2026-01-04T10:00:00Z");
  const fixB = await commitAt(source, { "src/b.mjs": TRIM, "test/b.test.mjs": testB }, "fix: trim b (#12)", "2026-01-05T10:00:00Z");
  const fixC = await commitAt(source, { "src/c.mjs": "export const shout = (s) => s.toUpperCase();\n", "test/c.test.mjs": parseTest("c.mjs", "a", "A", "shout") }, "fix: shout (#13)", "2026-01-06T10:00:00Z");
  await gitAt(source, ["checkout", "-q", "1.x"]);
  const humanA = await commitAt(source, { "src/a.mjs": TRIM, "test/a.test.mjs": testA }, "[Backport 1.x] fix: trim a (#21)", "2026-01-07T10:00:00Z");
  const humanB = await commitAt(
    source,
    {
      "src/b.mjs": "let impl = (s) => s.trim();\nexport const parse = (s) => impl(s);\n",
      "test/b.test.mjs": testB,
      "test/b-extra.test.mjs": parseTest("b.mjs", "\t x \t", "x"),
    },
    "fix: trim b (backport #12)",
    "2026-01-08T10:00:00Z",
  );
  await gitAt(source, ["checkout", "-q", "main"]);

  const clone = join(root, "state", "clones", "patient");
  await mkdir(dirname(clone), { recursive: true });
  await gitAt(root, ["clone", "-q", source, clone]);
  await gitAt(clone, ["config", "user.email", "test@example.com"]);
  await gitAt(clone, ["config", "user.name", "Test"]);
  await gitAt(clone, ["config", "core.autocrlf", "false"]);

  const cases: BenchCase[] = [
    { id: "b-11", kind: "bot", split: "dev", sourcePr: 11, sourceMergeSha: fixA, line: "1.x", humanBackportPr: 21, humanBackportMergeSha: humanA, preBackportSha: line1 },
    { id: "b-12", kind: "hand", split: "report", sourcePr: 12, sourceMergeSha: fixB, line: "1.x", humanBackportPr: 22, humanBackportMergeSha: humanB, preBackportSha: humanA },
    { id: "n-13", kind: "none", split: "report", sourcePr: 13, sourceMergeSha: fixC, line: "1.x" },
    { id: "b-14", kind: "hand", split: "report", sourcePr: 14, sourceMergeSha: fixA, line: "1.x", humanBackportPr: 24, humanBackportMergeSha: MISSING_SHA },
  ];
  return {
    root,
    source,
    clone,
    stateRoot: join(root, "state"),
    benchDir: join(root, "bench"),
    traceDir: join(root, "tracebench"),
    runsRoot: join(root, "runs"),
    sha: { fixA, fixB, fixC, humanA, humanB, line1 },
    cases,
  };
}

/** The fake Tirion that resolves the b.mjs conflict for real; mode "hang" stops it before it does. */
export function benchTirion(fx: BenchRepo, mode = "ok"): TirionCommand {
  return fakeTirion(mode, "--fake-edit", "src/b.mjs", "--fake-text-b64", Buffer.from(RESOLUTION).toString("base64"), "--fake-take", `${fx.sha.fixB}:test/b.test.mjs`);
}

export function benchConfig(sonar = false): BenchRunInput["config"] {
  return {
    tests: BENCH_TESTS,
    budget: { maxDiffRatio: 3, allowedExtraPaths: ["test/**"] },
    sensitivePaths: [],
    pilot: { classifierModel: "test:none", classifierTimeoutSec: 5 },
    wright: { timeoutSec: 60, passEnv: [] },
    sonar: { organization: "o", projectKey: "p", analysisTimeoutSec: 30, pollSec: 10 },
    bench: { sonar },
  };
}

export function benchInput(fx: BenchRepo, extra: Partial<BenchRunInput> = {}): BenchRunInput {
  return {
    cases: fx.cases,
    split: "all",
    repo: fx.clone,
    stateRoot: fx.stateRoot,
    benchDir: fx.benchDir,
    traceDir: fx.traceDir,
    config: benchConfig(),
    repoRef: { owner: "acme", repo: "patient" },
    date: "2026-12-20",
    ...extra,
  };
}
