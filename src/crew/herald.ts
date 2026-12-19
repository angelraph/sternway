// Herald: turns a fix's trace and cells into an OSV advisory draft (never publishes).
import type { OsvRecord } from "../advisory/osv.js";
import type { Cell, Fix, Trace } from "../types.js";

export interface HeraldInput {
  fix: Fix;
  trace: Trace;
  cells: Cell[];
}

export interface HeraldOutput {
  osvPath: string;
  record: OsvRecord;
  summary: string;
}
