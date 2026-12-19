// Per-cell checkpoint at state/cells/<cellId>.checkpoint.json, written atomically (cookbook 39).
import type { BackportCellStepId } from "../workflow/backport-cell.js";
import type { Cell } from "../types.js";

export interface CellCheckpoint {
  cell: Cell;
  lastDoneStep?: BackportCellStepId;
  savedAt: string;
}
