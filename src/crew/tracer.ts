// Tracer: bisects the fix's test to the origin commit (SPEC section 5a).
import type { Fix, Trace } from "../types.js";

export interface TracerInput {
  fix: Fix;
  /** Path to a clean clone of the source line. */
  clonePath: string;
}

export type TracerOutput = Trace & { bisectLogPath: string };
