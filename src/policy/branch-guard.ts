// Trust policy: Sternway writes only to sternway/sw-<pr>-<line> branches (SPEC section 8).
import type { CellId } from "../types.js";

export const STERNWAY_BRANCH_PATTERN = /^sternway\/sw-\d+-[\w.]+$/;

export class BranchGuardError extends Error {
  override readonly name = "BranchGuardError";
}

/** Throws (a crash, not a warning) when the branch is not a Sternway cell branch. */
export function assertSternwayBranch(branch: string): void {
  if (!STERNWAY_BRANCH_PATTERN.test(branch)) {
    throw new BranchGuardError(`refusing to write to branch "${branch}"`);
  }
}

export function branchForCell(cellId: CellId): string {
  const branch = `sternway/${cellId}`;
  assertSternwayBranch(branch);
  return branch;
}
