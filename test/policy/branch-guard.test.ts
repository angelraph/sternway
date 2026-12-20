import { describe, expect, it } from "vitest";
import {
  BranchGuardError,
  assertBenchSonarPush,
  assertLocalBranch,
  assertSternwayBranch,
  benchBranch,
  branchForCell,
  cellBranch,
  replayBranch,
} from "../../src/policy/branch-guard.js";

describe("branch guard", () => {
  it.each(["sternway/sw-7343-5.x", "sternway/sw-1-main", "sternway/sw-12-v4_lts"])("allows %s", (branch) => {
    expect(() => assertSternwayBranch(branch)).not.toThrow();
  });

  it.each(["main", "5.x", "sternway/7343-5.x", "sternway/sw-x-5.x", "sternway/sw-1-5.x/evil", "refs/heads/sternway/sw-1-5.x", ""])(
    "refuses %j",
    (branch) => {
      expect(() => assertSternwayBranch(branch)).toThrow(BranchGuardError);
    },
  );

  it("derives the branch from a cell id", () => {
    expect(branchForCell("sw-7343-5.x")).toBe("sternway/sw-7343-5.x");
  });

  it("refuses a cell id whose line breaks the pattern", () => {
    expect(() => branchForCell("sw-1-5.x/../main")).toThrow(/refusing to write/);
  });

  it("allows replay/* and sternway/bench-* as local branches only", () => {
    expect(replayBranch("5.x", "b-7343")).toBe("replay/5.x-b-7343");
    expect(benchBranch("b-7343")).toBe("sternway/bench-b-7343");
    for (const branch of ["replay/5.x-b-7343", "sternway/bench-b-7343", "sternway/sw-1-5.x"]) expect(() => assertLocalBranch(branch)).not.toThrow();
    for (const branch of ["main", "replay/../main", "sternway/bench-", "replay/"]) expect(() => assertLocalBranch(branch)).toThrow(BranchGuardError);
    expect(() => assertSternwayBranch("replay/5.x-b-7343")).toThrow(BranchGuardError);
    expect(() => assertSternwayBranch("sternway/bench-b-7343")).toThrow(BranchGuardError);
  });

  it("lets only bench branches through the bench Sonar push", () => {
    expect(() => assertBenchSonarPush("replay/5.x-b-7343")).not.toThrow();
    expect(() => assertBenchSonarPush("sternway/bench-b-7343")).not.toThrow();
    for (const branch of ["sternway/sw-1-5.x", "main", "5.x"]) expect(() => assertBenchSonarPush(branch)).toThrow(BranchGuardError);
  });

  it("derives a cell's branch, refusing a cell branch that is not a bench branch", () => {
    expect(cellBranch({ id: "sw-1-5.x" })).toBe("sternway/sw-1-5.x");
    expect(cellBranch({ id: "sw-1-bench_b_1", branch: "sternway/bench-b-1" })).toBe("sternway/bench-b-1");
    expect(() => cellBranch({ id: "sw-1-5.x", branch: "main" })).toThrow(BranchGuardError);
  });
});
