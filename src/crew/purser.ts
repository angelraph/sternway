// Purser: writes the morning report from night.jsonl facts only (no tools).
import type { NightLogLine } from "../types.js";

export interface PurserInput {
  night: string;
  facts: NightLogLine[];
}

export interface PurserOutput {
  reportPath: string;
  commentUrl?: string;
}
