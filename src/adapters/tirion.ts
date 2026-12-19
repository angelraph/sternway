// Tirion CLI invocation (SPEC section 4, "Wright: how Tirion is called").
export interface TirionRunOptions {
  taskFile: string;
  cwd: string;
  timeoutSec: number;
  resumeSessionId?: string;
}

/** 0 continue, 75 safe retry, 143 timeout, 1 retry once then refuse. */
export type TirionExitCode = 0 | 1 | 75 | 143;

export interface TirionResult {
  exitCode: number;
  sessionId?: string;
  costUsd?: number;
}
