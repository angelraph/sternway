// Harbormaster: scans merged PRs and appends new cells to state/queue.json (SPEC section 4).
import type { SternwayConfig } from "../config.js";
import type { Cell } from "../types.js";

export interface HarbormasterInput {
  config: SternwayConfig;
  lastScanAt: string;
}

export interface HarbormasterOutput {
  newCells: Cell[];
  scannedAt: string;
}
