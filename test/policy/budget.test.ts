import { describe, expect, it } from "vitest";
import { allowedPathsFor, checkBudget, churn, isAllowedPath, maxChurn, parseNumstat, type AllowedPaths, type DiffStats } from "../../src/policy/budget.js";

const fix = { files: ["lib/headers.js", "test/headers.test.js"], testFiles: ["test/headers.test.js"] };
const allowed = allowedPathsFor(fix, ["test/**"]);
const original = { additions: 4, deletions: 1 };

function stats(additions: number, deletions: number, files: string[]): DiffStats {
  return { additions, deletions, files };
}

describe("checkBudget", () => {
  it.each([
    ["equal to the fix", stats(4, 1, ["lib/headers.js"]), true, 1, []],
    ["exactly 3x", stats(10, 5, ["lib/headers.js", "test/headers.test.js"]), true, 3, []],
    ["one line over 3x", stats(11, 5, ["lib/headers.js"]), false, 16 / 5, []],
    ["a file under an extra glob", stats(2, 0, ["test/helpers/new.js"]), true, 2 / 5, []],
    ["a file outside the allowed set", stats(1, 0, ["lib/other.js"]), false, 1 / 5, ["lib/other.js"]],
    ["backslash paths", stats(1, 1, ["lib\\headers.js"]), true, 2 / 5, []],
    ["nothing changed", stats(0, 0, []), true, 0, []],
  ] as const)("%s", (_name, backport, ok, ratio, extraFiles) => {
    const verdict = checkBudget({ original, backport: { ...backport, files: [...backport.files] }, maxDiffRatio: 3, allowed });
    expect(verdict.ok).toBe(ok);
    expect(verdict.ratio).toBeCloseTo(ratio);
    expect(verdict.extraFiles).toEqual(extraFiles);
    expect(verdict.reason === undefined).toBe(ok);
  });

  it("names both problems when over budget and outside the paths", () => {
    const verdict = checkBudget({ original, backport: stats(30, 0, ["src/x.js"]), maxDiffRatio: 3, allowed });
    expect(verdict.reason).toContain("outside the allowed set: src/x.js");
    expect(verdict.reason).toContain("changes 30 lines, more than 3x the fix's 5");
  });

  it("treats any change against an empty original as an infinite ratio", () => {
    const verdict = checkBudget({ original: { additions: 0, deletions: 0 }, backport: stats(1, 0, ["lib/headers.js"]), maxDiffRatio: 3, allowed });
    expect(verdict).toMatchObject({ ok: false, ratio: Number.POSITIVE_INFINITY });
  });

  it("honours a fractional ratio by rounding the limit down", () => {
    expect(maxChurn({ additions: 3, deletions: 0 }, 1.5)).toBe(4);
    expect(churn({ additions: 3, deletions: 2 })).toBe(5);
  });
});

describe("allowed paths", () => {
  it("are the fix's files plus its tests, deduplicated, plus the extra globs", () => {
    expect(allowedPathsFor({ files: ["b.js", "a.js"], testFiles: ["t\\a.test.js", "a.js"] }, ["docs/**"])).toEqual({
      files: ["a.js", "b.js", "t/a.test.js"],
      globs: ["docs/**"],
    });
  });

  it.each([
    ["lib/headers.js", true],
    ["test/deep/x.js", true],
    ["lib/headers.js.orig", false],
    ["src/test/x.js", false],
  ])("%s allowed: %s", (path, expected) => {
    const paths: AllowedPaths = allowed;
    expect(isAllowedPath(path, paths)).toBe(expected);
  });
});

describe("parseNumstat", () => {
  it.each([
    ["", stats(0, 0, [])],
    ["3\t1\tlib/a.js\n0\t2\ttest/b.js\n", stats(3, 3, ["lib/a.js", "test/b.js"])],
    ["-\t-\timg/logo.png\r\n", stats(1, 0, ["img/logo.png"])],
    ["1\t1\tdir\\win.js\n", stats(1, 1, ["dir/win.js"])],
    ["garbage line\n2\t0\tok.js\n", stats(2, 0, ["ok.js"])],
    ["x\ty\tweird.js\n", stats(0, 0, ["weird.js"])],
    ["1\t0\t\n", stats(0, 0, [])],
  ])("parses %j", (text, expected) => {
    expect(parseNumstat(text)).toEqual(expected);
  });
});
