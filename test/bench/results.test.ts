import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir, removeTempDir } from "../helpers/child.js";
import { benchSummary, purserBench, renderResults, traceSummary, type TraceCaseResult } from "../../src/bench/results.js";
import { scoreCase, type CaseObservation } from "../../src/bench/score.js";
import { readBench } from "../../src/report/matrix.js";

const base = { line: "5.x", gate: { status: "not_checked", reason: "bench.sonar is off" }, costUsd: 0, minutes: 0 } as const;

const observations: CaseObservation[] = [
  {
    ...base,
    id: "b-7343",
    kind: "hand",
    split: "report",
    sourcePr: 7343,
    humanBackportPr: 7378,
    status: "ran",
    sternway: { result: "backported", exposure: "affected", testsGreen: true },
    behaviour: { files: ["test/reply.test.js"], passed: true },
    diff: { sternway: { files: ["lib/reply.js", "test/reply.test.js"], additions: 12, deletions: 2 }, human: { files: ["lib/reply.js", "test/reply.test.js"], additions: 10, deletions: 4 } },
    costUsd: 0.31,
    minutes: 6.2,
  },
  {
    ...base,
    id: "b-7287",
    kind: "hand",
    split: "report",
    sourcePr: 7287,
    humanBackportPr: 7337,
    status: "ran",
    sternway: { result: "refused", exposure: "affected", refusal: { code: "GATE_FAILED_TWICE", detail: "the fix's tests | still fail" }, testsGreen: false },
    gate: { status: "ERROR" },
    costUsd: 0.52,
    minutes: 11,
  },
  { ...base, id: "b-7380", kind: "hand", split: "report", sourcePr: 7380, humanBackportPr: 7384, status: "not_run", reason: "missing SHA 0123456 (preBackportSha) in the patient clone" },
  { ...base, id: "n-7350", kind: "none", split: "report", sourcePr: 7350, status: "ran", sternway: { result: "not_affected", exposure: "not_affected" }, minutes: 1.5 },
  { ...base, id: "n-7360", kind: "none", split: "report", sourcePr: 7360, status: "error", reason: "worktree is on another branch" },
  {
    ...base,
    id: "b-7327",
    kind: "bot",
    split: "dev",
    sourcePr: 7327,
    humanBackportPr: 7347,
    status: "ran",
    sternway: { result: "backported", exposure: "affected", testsGreen: true },
    behaviour: { files: [], reason: "the human backport changes no test file" },
    gate: { status: "OK" },
    diff: { sternway: { files: ["lib/a.js"], additions: 1, deletions: 1 }, human: { files: ["lib/a.js"], additions: 1, deletions: 1 } },
    minutes: 2,
  },
];

const traceCases: TraceCaseResult[] = [
  {
    id: "ghsa-aaaa",
    kind: "advisory",
    advisoryId: "GHSA-aaaa",
    fixPr: 6990,
    fixCommit: "abcdef1234567",
    status: "ran",
    origin: { sha: "0123456789abcdef0123", pr: 5000, introducedIn: "v4.10.0" },
    lines: [
      { line: "4.x", advisoryRange: ">= 4.0.0, < 4.29.1", patchedVersions: "4.29.1", sternway: { introduced: "v4.10.0", fixed: "v4.29.1" }, probes: {}, verdict: "range_tighter_proven", extra: [], excluded: ["4.0.0"] },
      { line: "5.x", advisoryRange: ">= 5.0.0, < 5.3.2", patchedVersions: "5.3.2", sternway: { introduced: "v5.0.0", fixed: "v5.3.2" }, probes: {}, verdict: "range_exact", extra: [], excluded: [] },
    ],
    verdict: "range_tighter_proven",
  },
  {
    id: "ghsa-bbbb",
    kind: "advisory",
    fixPr: 7000,
    fixCommit: "abcdef7",
    status: "ran",
    origin: { sha: "fedcba9876543210" },
    lines: [{ line: "3.x", advisoryRange: "< 3.29.4", patchedVersions: null, sternway: { introduced: "v3.0.0" }, probes: {}, verdict: "range_wider_proven", extra: ["3.29.4"], excluded: [] }],
    verdict: "range_wider_proven",
  },
  { id: "ghsa-cccc", kind: "advisory", fixPr: 7001, fixCommit: "abcdef8", status: "not_run", reason: "no runnable test: the fix changes no test file", lines: [], verdict: "unknown" },
  { id: "c-7350", kind: "control", fixPr: 7350, fixCommit: "abcdef9", status: "ran", origin: { sha: "1234567890abcdef", pr: 7001 }, lines: [], controlPassed: true },
  { id: "c-7400", kind: "control", fixPr: 7400, fixCommit: "abcdefa", status: "ran", origin: "unknown", reason: "TOO_MANY_SKIPS", lines: [], controlPassed: false },
];

describe("RESULTS.md", () => {
  it("lists every case, failures included, with the dev set apart and the TraceBench wording", () => {
    const bench = benchSummary("2026-12-21", observations.map(scoreCase));
    expect(bench.headline).toEqual({ cases: 5, exposureAgreed: 3, handMade: 3, behaviourMatched: 1, medianSizeRatio: 1, medianCostUsd: 0.31 });
    expect(renderResults(bench, traceSummary("2026-12-21", traceCases))).toMatchSnapshot();
  });

  it("says when a track has not run yet", () => {
    const text = renderResults(undefined, undefined);
    expect(text).toContain("## BackportBench\n\nNot run yet.");
    expect(text).toContain("## TraceBench\n\nNot run yet.");
  });

  it("writes the fields the Purser reads, with the hand-made denominator", async () => {
    const bench = benchSummary("2026-12-21", observations.map(scoreCase));
    const facts = purserBench(bench, String.raw`bench\results\2026-12-21.json`);
    expect(facts).toEqual({ cases: 5, exposureCorrect: 3, backportsAccepted: 1, handMade: 3, medianSizeRatio: 1, medianCostUsd: 0.31, results: "bench/results/2026-12-21.json" });
    const dir = await makeTempDir("purser-bench");
    try {
      await writeFile(join(dir, "bench.json"), JSON.stringify(facts));
      expect(await readBench([join(dir, "bench.json")])).toEqual({ exposure: "3/5", match: "1/3" });
    } finally {
      await removeTempDir(dir);
    }
  });
});
