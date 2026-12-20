// Per-cell checkpoint at state/cells/<cellId>.checkpoint.json, written atomically (cookbook 39).
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import type { SonarFailures } from "../crew/wright.js";
import type { BackportCellStepId } from "../workflow/backport-cell.js";
import type { Cell, CellId } from "../types.js";
import { isMissingFile, writeFileAtomic } from "./fsutil.js";

/** The backport-cell workflow's own state, beside the cell. */
export interface CellWorkflowState {
  /** Omega's checkpoint after the last finished superstep; a restart resumes from it. */
  omega?: AgentWorkflowCheckpoint;
  /** The failed verify's feedback while the retry of `resolve` is pending. */
  retry?: SonarFailures;
}

export interface CellCheckpoint {
  cell: Cell;
  lastDoneStep?: BackportCellStepId;
  savedAt: string;
  /** Absent on a save: the stored one is kept, so crew modules that save only the cell never drop it. */
  workflow?: CellWorkflowState;
}

const CELL_ID_PATTERN = /^sw-\d+-[\w.]+$/;
const CHECKPOINT_SUFFIX = ".checkpoint.json";

export class CheckpointError extends Error {
  override readonly name = "CheckpointError";
}

function isCheckpoint(value: unknown): value is CellCheckpoint {
  if (typeof value !== "object" || value === null) return false;
  const { cell, savedAt } = value as Partial<CellCheckpoint>;
  return typeof savedAt === "string" && typeof cell === "object" && cell !== null && typeof cell.id === "string";
}

/** Checkpoint store rooted at a state folder (state/ in production, a temp dir in tests). */
export class CheckpointStore {
  readonly cellsDir: string;

  constructor(stateRoot: string) {
    this.cellsDir = join(stateRoot, "cells");
  }

  pathFor(cellId: string): string {
    if (!CELL_ID_PATTERN.test(cellId)) throw new CheckpointError(`invalid cell id "${cellId}"`);
    return join(this.cellsDir, `${cellId}${CHECKPOINT_SUFFIX}`);
  }

  /**
   * Atomic save: temp file in the same folder, fsync, rename. A checkpoint without `workflow` keeps the
   * stored workflow state; pass `workflow: {}` to clear it.
   */
  async save(checkpoint: CellCheckpoint): Promise<void> {
    let value = checkpoint;
    if (checkpoint.workflow === undefined) {
      const stored = await this.load(checkpoint.cell.id).catch((error: unknown) => {
        if (error instanceof CheckpointError) return undefined; // a corrupt file is replaced whole
        throw error;
      });
      const workflow = stored?.workflow;
      if (workflow !== undefined) value = { ...checkpoint, workflow };
    }
    await writeFileAtomic(this.pathFor(checkpoint.cell.id), `${JSON.stringify(value, null, 2)}\n`);
  }

  /** Returns undefined when the cell has no checkpoint; throws CheckpointError when the file is corrupt. */
  async load(cellId: CellId): Promise<CellCheckpoint | undefined> {
    const path = this.pathFor(cellId);
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return undefined;
      throw error;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      throw new CheckpointError(`corrupt checkpoint ${path}: ${(error as Error).message}`, { cause: error });
    }
    if (!isCheckpoint(value)) throw new CheckpointError(`corrupt checkpoint ${path}: missing cell.id or savedAt`);
    if (value.cell.id !== cellId) {
      throw new CheckpointError(`corrupt checkpoint ${path}: holds cell "${value.cell.id}"`);
    }
    return value;
  }

  /** Every checkpoint in the store, sorted by cell id. Leftover temp files are ignored. */
  async list(): Promise<CellCheckpoint[]> {
    let names: string[];
    try {
      names = await readdir(this.cellsDir);
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }
    const ids = names
      .filter((name) => name.endsWith(CHECKPOINT_SUFFIX))
      .map((name) => name.slice(0, -CHECKPOINT_SUFFIX.length))
      .filter((id): id is CellId => CELL_ID_PATTERN.test(id))
      .sort((a, b) => a.localeCompare(b));
    const checkpoints = await Promise.all(ids.map((id) => this.load(id)));
    return checkpoints.filter((checkpoint): checkpoint is CellCheckpoint => checkpoint !== undefined);
  }
}
