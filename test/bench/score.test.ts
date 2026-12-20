import { describe, expect, it } from "vitest";
import {
  caseVerdict,
  compareLineRange,
  controlPasses,
  exposureAgrees,
  filesJaccard,
  headline,
  median,
  scoreCase,
  sizeRatio,
  traceHeadline,
  type CaseObservation,
} from "../../src/bench/score.js";

const stats = (files: string[], additions: number, deletions: number) => ({ files, additions, deletions });

type Loose = { [K in keyof CaseObservation]?: CaseObservation[K] | undefined };

/** A backported hand case; `undefined` in `extra` removes the field. */
function observation(extra: Loose = {}): CaseObservation {
  const merged: Record<string, unknown> = {
    id: "b-1",
    kind: "hand",
    split: "report",
    line: "5.x",
    sourcePr: 1,
    humanBackportPr: 2,
    status: "ran",
    sternway: { result: "backported", exposure: "affected", testsGreen: true },
    behaviour: { files: ["test/a.test.js"], passed: true },
    gate: { status: "not_checked", reason: "bench.sonar is off" },
    diff: { sternway: stats(["lib/a.js", "test/a.test.js"], 6, 2), human: stats(["lib/a.js", "test/b.test.js"], 3, 1) },
    costUsd: 0.4,
    minutes: 3.5,
    ...extra,
  };
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)) as unknown as CaseObservation;
}

describe("BackportBench metrics", () => {
  it("scores a backported hand case", () => {
    expect(scoreCase(observation()).score).toEqual({
      exposure_agrees: true,
      tests_green: true,
      behaviour_match: true,
      gate_ok: "not_checked",
      size_ratio: 2,
      files_jaccard: 1 / 3,
      cost_usd: 0.4,
      minutes: 3.5,
    });
  });

  it("agrees on exposure: affected where a human backported, not_affected where none did", () => {
    expect(exposureAgrees("hand", { result: "backported", exposure: "affected" })).toBe(true);
    expect(exposureAgrees("bot", { result: "not_affected", exposure: "not_affected" })).toBe(false);
    expect(exposureAgrees("none", { result: "not_affected", exposure: "not_affected" })).toBe(true);
    expect(exposureAgrees("none", { result: "backported", exposure: "affected" })).toBe(false);
    expect(exposureAgrees("hand", undefined)).toBe(false);
  });

  it("counts a refusal with evidence as agreement only when the human did not backport either", () => {
    const refusal = { code: "NO_TEST_IN_FIX" as const, detail: "PR #1 changes no test file; exposure cannot be proven" };
    expect(exposureAgrees("none", { result: "needs_human", refusal })).toBe(true);
    expect(exposureAgrees("hand", { result: "needs_human", refusal })).toBe(false);
    expect(exposureAgrees("none", { result: "refused", refusal: { code: "EXPOSURE_UNKNOWN", detail: " " } })).toBe(false);
    expect(exposureAgrees("none", { result: "refused", exposure: "affected", refusal: { code: "GATE_FAILED_TWICE", detail: "gate" } })).toBe(false);
  });

  it("never counts a not_checked gate as a pass", () => {
    expect(scoreCase(observation()).score.gate_ok).toBe("not_checked");
    expect(scoreCase(observation({ gate: { status: "OK" } })).score.gate_ok).toBe(true);
    expect(scoreCase(observation({ gate: { status: "ERROR" } })).score.gate_ok).toBe(false);
    const h = headline([scoreCase(observation())]);
    expect(h).toMatchObject({ cases: 1, exposureAgreed: 1 });
  });

  it("scores behaviour, size and files only where they exist", () => {
    expect(scoreCase(observation({ kind: "none", behaviour: undefined })).score.behaviour_match).toBeNull();
    expect(scoreCase(observation({ behaviour: { files: [], reason: "the human backport changes no test file" } })).score.behaviour_match).toBeNull();
    expect(scoreCase(observation({ behaviour: { files: ["t"], passed: false } })).score.behaviour_match).toBe(false);
    expect(sizeRatio(stats([], 1, 0), stats([], 0, 0))).toBeNull();
    expect(sizeRatio(undefined, stats([], 1, 0))).toBeNull();
    expect(filesJaccard([], [])).toBeNull();
    expect(filesJaccard(["a"], undefined)).toBeNull();
    expect(filesJaccard(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
    const noHuman = scoreCase(observation({ diff: { sternway: stats(["a"], 1, 0) } })).score;
    expect(noHuman).toMatchObject({ size_ratio: null, files_jaccard: null });
  });

  it("scores a case that did not run as a disagreement, with nothing else", () => {
    const score = scoreCase(observation({ status: "not_run", reason: "missing SHA", sternway: undefined, gate: { status: "not_checked", reason: "missing SHA" } })).score;
    expect(score).toMatchObject({ exposure_agrees: false, tests_green: null, behaviour_match: null, size_ratio: null, files_jaccard: null });
    expect(scoreCase(observation({ sternway: { result: "refused", exposure: "affected" } })).score.tests_green).toBeNull();
  });

  it("builds the headline from the report split only, counting every case", () => {
    const results = [
      scoreCase(observation({ id: "b-1" })),
      scoreCase(observation({ id: "b-2", status: "not_run", reason: "missing SHA" })),
      scoreCase(observation({ id: "n-3", kind: "none", humanBackportPr: undefined, sternway: { result: "not_affected", exposure: "not_affected" }, behaviour: undefined, diff: undefined, costUsd: 0.1 })),
      scoreCase(observation({ id: "b-4", split: "dev" })),
    ];
    expect(headline(results)).toEqual({ cases: 3, exposureAgreed: 2, handMade: 2, behaviourMatched: 1, medianSizeRatio: 2, medianCostUsd: 0.25 });
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe("TraceBench comparisons", () => {
  const tags = ["v3.29.4", "v4.0.0", "v4.10.0", "v4.28.1", "v4.29.0", "v4.29.1", "v5.0.0", "not-a-version"];

  it("is exact when Sternway's versions are the advisory's", () => {
    expect(compareLineRange({ tags, advisoryRange: ">=4.0.0 <4.29.1", sternway: { introduced: "v4.0.0", fixed: "v4.29.1" }, probes: {} })).toEqual({ verdict: "range_exact", extra: [], excluded: [] });
  });

  it("is tighter only when every excluded version was probed green", () => {
    const input = { tags, advisoryRange: ">=4.0.0 <4.29.1", sternway: { introduced: "v4.10.0", fixed: "v4.29.1" } };
    expect(compareLineRange({ ...input, probes: { "v4.0.0": "green" } })).toEqual({ verdict: "range_tighter_proven", extra: [], excluded: ["4.0.0"] });
    expect(compareLineRange({ ...input, probes: { "4.0.0": "skip" } })).toMatchObject({ verdict: "unknown", reason: "tighter than the advisory, but not proven green on 4.0.0" });
  });

  it("is wider only when every extra version was probed red", () => {
    const input = { tags, advisoryRange: ">= 4.10.0, < 4.29.1", sternway: { introduced: "v4.0.0", fixed: "v4.29.1" } };
    expect(compareLineRange({ ...input, probes: { "v4.0.0": "red" } })).toEqual({ verdict: "range_wider_proven", extra: ["4.0.0"], excluded: [] });
    expect(compareLineRange({ ...input, probes: {} })).toMatchObject({ verdict: "unknown", reason: "wider than the advisory, but not proven red on 4.0.0" });
  });

  it("is unknown for an unreadable range, and handles an open-ended or empty Sternway range", () => {
    expect(compareLineRange({ tags, advisoryRange: "4.x", sternway: {}, probes: {} })).toMatchObject({ verdict: "unknown", reason: 'unreadable advisory range "4.x"' });
    expect(compareLineRange({ tags, advisoryRange: ">=4.29.0", sternway: { introduced: "4.29.0" }, probes: {} })).toMatchObject({ verdict: "range_exact" });
    expect(compareLineRange({ tags, advisoryRange: "<4.0.0", sternway: {}, probes: { "v3.29.4": "green" } })).toMatchObject({ verdict: "range_tighter_proven", excluded: ["3.29.4"] });
  });

  it("aggregates lines, controls and the headline", () => {
    expect(caseVerdict([])).toBe("unknown");
    expect(caseVerdict(["range_exact", "range_exact"])).toBe("range_exact");
    expect(caseVerdict(["range_exact", "range_tighter_proven"])).toBe("range_tighter_proven");
    expect(caseVerdict(["range_tighter_proven", "unknown"])).toBe("unknown");
    expect(caseVerdict(["unknown", "range_wider_proven"])).toBe("range_wider_proven");
    expect(controlPasses(["lib/a.js"], ["lib/a.js", "test/a.test.js"])).toBe(true);
    expect(controlPasses(["lib/b.js"], ["lib/a.js"])).toBe(false);
    expect(
      traceHeadline([
        { kind: "advisory", verdict: "range_exact" },
        { kind: "advisory", verdict: "range_wider_proven" },
        { kind: "advisory" },
        { kind: "control", controlPassed: true },
        { kind: "control" },
      ]),
    ).toEqual({ advisories: 3, exact: 1, tighter: 0, wider: 1, unknown: 1, controls: 2, controlsPassed: 1 });
  });
});
