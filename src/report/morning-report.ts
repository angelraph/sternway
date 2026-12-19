// Morning report (docs/MORNING_REPORT_TEMPLATE.md) rendered from night facts.
import type { Cell } from "../types.js";

export interface MorningReportInput {
  night: string;
  cells: Cell[];
  advisories: string[];
}
