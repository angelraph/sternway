// Fix x line matrix for the morning report.
import type { CellStatus, LineName } from "../types.js";

export interface MatrixRow {
  pr: number;
  title: string;
  cells: Partial<Record<LineName, CellStatus>>;
}
