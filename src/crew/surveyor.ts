// Surveyor: runs the fix's test on the unfixed target line to prove exposure.
import type { Cell, Exposure } from "../types.js";

export interface SurveyorInput {
  cell: Cell;
  worktreePath: string;
}

export interface SurveyorOutput {
  exposure: Exposure;
  evidencePath: string;
}
