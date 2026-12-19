// Wright: resolves conflicts through Tirion, supervised by Omega (cookbook 52/53).
import type { SubagentSupervisor } from "@future-agi/omega-core/subagents";
import type { Cell, SonarGate } from "../types.js";

export interface WrightInput {
  cell: Cell;
  worktreePath: string;
  supervisor: SubagentSupervisor;
  /** Failing Sonar conditions from the previous verify, on the single retry. */
  sonarFailures?: SonarGate;
}

export interface WrightOutput {
  commitSha: string;
  tirionSessionId: string;
  tirionCostUsd?: number;
  exitCode: number;
}
