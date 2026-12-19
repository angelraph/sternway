// Assayer: proves red->green, runs the suite, pushes the branch, reads the Sonar gate.
import type { Cell, SonarGate } from "../types.js";

export type TestVerdict = "red_to_green" | "still_red" | "broke_suite";

export interface AssayerOutput {
  tests: TestVerdict;
  headSha: string;
  sonar?: SonarGate;
}

export interface AssayerInput {
  cell: Cell;
  worktreePath: string;
}
