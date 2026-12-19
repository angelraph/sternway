// Pilot: cherry-picks onto sternway/<cellId> and classifies conflicts (rules first, model second).
import type { Cell, ConflictClass } from "../types.js";

export type PilotOutput =
  | { pick: "clean" }
  | { pick: "conflict"; conflictClass: ConflictClass; reason: string; files: string[] };

export interface PilotInput {
  cell: Cell;
  worktreePath: string;
}
