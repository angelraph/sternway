// Trust policy: Sternway writes only to sternway/sw-<pr>-<line> branches (SPEC section 8).
// BackportBench adds two local-only kinds: replay/<line>-<id> (the line as it was before the human backport) and
// sternway/bench-<id> (Sternway's result). Neither is ever pushed, except by the bench's Sonar check (assertBenchSonarPush).
import type { CellId } from "../types.js";

export const STERNWAY_BRANCH_PATTERN = /^sternway\/sw-\d+-[\w.]+$/;
export const BENCH_BRANCH_PATTERN = /^sternway\/bench-[\w.-]+$/;
export const REPLAY_BRANCH_PATTERN = /^replay\/[\w.-]+$/;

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

/** Branches Sternway may create or move in its local clone: cell branches plus the bench's replay and result branches. */
export function assertLocalBranch(branch: string): void {
  if (!STERNWAY_BRANCH_PATTERN.test(branch) && !BENCH_BRANCH_PATTERN.test(branch) && !REPLAY_BRANCH_PATTERN.test(branch)) {
    throw new BranchGuardError(`refusing to create or move local branch "${branch}"`);
  }
}

/** The only push of a bench branch: the Sonar check of BackportBench (bench.sonar enabled). Cell branches never go here. */
export function assertBenchSonarPush(branch: string): void {
  if (!BENCH_BRANCH_PATTERN.test(branch) && !REPLAY_BRANCH_PATTERN.test(branch)) {
    throw new BranchGuardError(`refusing to push "${branch}" for the bench Sonar check`);
  }
}

/** The branch a cell works on: sternway/<cellId>, or the bench result branch a replay cell names. */
export function cellBranch(cell: { id: CellId; branch?: string }): string {
  if (cell.branch === undefined) return branchForCell(cell.id);
  if (!BENCH_BRANCH_PATTERN.test(cell.branch)) throw new BranchGuardError(`refusing cell branch "${cell.branch}"`);
  return cell.branch;
}

export function benchBranch(caseId: string): string {
  const branch = `sternway/bench-${caseId}`;
  assertLocalBranch(branch);
  return branch;
}

export function replayBranch(line: string, caseId: string): string {
  const branch = `replay/${line}-${caseId}`;
  assertLocalBranch(branch);
  return branch;
}
