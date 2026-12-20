// TraceBench fixture: one line (1.x) with release tags around a bug and its fix.
//   v1.0.0  parse() trims both ends              (the fix's test passes)
//   v1.1.0  the bug: parse() only trims the start (red)  <- origin
//   v1.2.0  an unrelated release                  (red)
//   v1.3.0  the fix, with its test                (green)   fix PR #50
// A docs commit (#51) has no test: its case cannot run.
import { join } from "node:path";
import type { TraceBenchInput } from "../../src/bench/trace.js";
import { BENCH_TESTS, commitAt, gitAt, initDatedRepo, parseTest } from "./bench-repo.js";

export interface TraceRepo {
  root: string;
  source: string;
  origin: string;
  fix: string;
  docs: string;
}

export async function createTraceRepo(root: string): Promise<TraceRepo> {
  const source = join(root, "source");
  await initDatedRepo(source);
  await commitAt(source, { "README.md": "patient\n", "src/parse.mjs": "export const parse = (s) => s.trim();\n" }, "initial", "2026-01-01T10:00:00Z");
  await gitAt(source, ["tag", "v1.0.0"]);
  const origin = await commitAt(source, { "src/parse.mjs": "export const parse = (s) => s.trimStart();\n" }, "perf: faster parse (bug)", "2026-01-02T10:00:00Z");
  await gitAt(source, ["tag", "v1.1.0"]);
  const docs = await commitAt(source, { "README.md": "patient, documented\n" }, "docs: readme (#51)", "2026-01-03T10:00:00Z");
  await gitAt(source, ["tag", "v1.2.0"]);
  const fix = await commitAt(
    source,
    { "src/parse.mjs": "export const parse = (s) => s.trim();\n", "test/parse.test.mjs": parseTest("parse.mjs", "  a  ", "a") },
    "fix: trim both ends (#50)",
    "2026-01-04T10:00:00Z",
  );
  await gitAt(source, ["tag", "v1.3.0"]);
  await gitAt(source, ["branch", "1.x"]);
  return { root, source, origin, fix, docs };
}

export function traceInput(fx: TraceRepo, extra: Partial<TraceBenchInput> = {}): TraceBenchInput {
  return {
    cases: [],
    sourceRepo: fx.source,
    stateRoot: join(fx.root, "state", "tracebench"),
    traceDir: join(fx.root, "tracebench"),
    benchDir: join(fx.root, "bench"),
    config: { tests: BENCH_TESTS, trace: { maxTags: 10, maxProbes: 8, tagPattern: String.raw`^v\d+\.\d+\.\d+$` } },
    repoRef: { owner: "acme", repo: "patient" },
    date: "2026-12-20",
    ...extra,
  };
}
