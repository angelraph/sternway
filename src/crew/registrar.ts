// Registrar: creates or updates exactly one draft PR per cell.
import type { Cell } from "../types.js";

export interface RegistrarOutput {
  prNumber: number;
  url: string;
  created: boolean;
  receipts: string[];
}

export type RegistrarInput = Pick<Cell, "id" | "fix" | "line" | "verify" | "evidenceDir">;
