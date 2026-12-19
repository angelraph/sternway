import { describe, expect, it } from "vitest";
import { BranchGuardError, assertSternwayBranch, branchForCell } from "../../src/policy/branch-guard.js";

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
});
