// A scripted NightCrew for the night-loop tests and the SIGTERM child: no git, no network.
import { join } from "node:path";
import { parseConfig, type SternwayConfig } from "../../src/config.js";
import { readQueue } from "../../src/crew/harbormaster.js";
import { writeFileAtomic } from "../../src/durability/fsutil.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import type { PurserOutput } from "../../src/crew/purser.js";
import { readNightEvents } from "../../src/report/matrix.js";
import type { BackportCellOutput } from "../../src/workflow/backport-cell.js";
import type { NightCrew, PassContext, TraceProgress } from "../../src/workflow/night.js";
import type { Cell, CellStatus, Fix, Trace } from "../../src/types.js";
import { makeCell } from "./cell.js";

export type CellOutcome = BackportCellOutput["outcome"] | "error";

/** What one runCell call does: how long it takes (fake or real timers) and how it ends. */
export interface CellPlan {
  outcome: CellOutcome;
  ms?: number;
}

export interface CrewScript {
  /** Cells each scan call appends to the queue (by call index). */
  scans?: Cell[][];
  /** Throws on these scan calls (1-based). */
  failScans?: number[];
  /** Bisect batches a fix needs before its trace is done (default 0: done at once). */
  traceBatches?: Record<number, number>;
  /** Per runCell call: the plan for this cell id and call number (1-based per cell). Default: waiting at once. */
  cell?: (cell: Cell, call: number, ctx: PassContext) => CellPlan | Promise<CellPlan>;
  /** The end-of-night Purser throws. */
  failPurser?: boolean;
}

export interface FakeCrew {
  crew: NightCrew;
  /** "scan@1", "trace:7343@1:batch", "herald:7343", "cell:sw-7343-5.x@1" in call order. */
  calls: string[];
  /** Each end-of-night Purser run: the night and the pass it ran at, and the last event of that night's log then. */
  pursers: { night: string; pass: number; lastEvent: string | undefined }[];
}

const STATUS: Partial<Record<CellOutcome, CellStatus>> = { registered: "backported", ended: "refused" };

/** The smallest valid config with lines 5.x and 4.x; `extra` adds or replaces top-level sections. */
export function crewConfig(extra: Record<string, unknown> = {}): SternwayConfig {
  return parseConfig({
    source: "main",
    lines: ["5.x", "4.x"],
    since: "2026-12-01",
    tests: { perCell: "npm test -- {files}", suite: "npm test" },
    package: { ecosystem: "npm", name: "patient" },
    sonar: { organization: "acme", projectKey: "acme_patient" },
    ...extra,
  });
}

export function traceOf(pr: number): Trace {
  return { pr, probes: 2, skips: 0, origin: { sha: "a".repeat(40) }, ranges: [] };
}

export function fixCell(pr: number, line: string, overrides: Partial<Cell> = {}): Cell {
  const base = makeCell();
  return makeCell({ id: `sw-${pr}-${line}`, line, fix: { ...base.fix, pr }, status: "queued", ...overrides });
}

export async function writeQueue(stateRoot: string, cells: readonly Cell[]): Promise<void> {
  await writeFileAtomic(join(stateRoot, "queue.json"), `${JSON.stringify(cells, null, 2)}\n`);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function fakeCrew(stateRoot: string, script: CrewScript = {}): FakeCrew {
  const calls: string[] = [];
  const checkpoints = new CheckpointStore(stateRoot);
  const scanCount = { n: 0 };
  const batches = new Map<number, number>();
  const cellCalls = new Map<string, number>();
  const pursers: FakeCrew["pursers"] = [];

  const crew: NightCrew = {
    scan: async () => {
      scanCount.n++;
      calls.push(`scan@${scanCount.n}`);
      if (script.failScans?.includes(scanCount.n) === true) throw new Error(`scan ${scanCount.n} failed`);
      const added = script.scans?.[scanCount.n - 1] ?? [];
      if (added.length > 0) await writeQueue(stateRoot, [...(await readQueue(stateRoot)), ...added]);
      return { newCells: added.length };
    },
    trace: async (fix: Fix, _ctx, mode): Promise<TraceProgress> => {
      const needed = script.traceBatches?.[fix.pr] ?? 0;
      const ran = batches.get(fix.pr) ?? 0;
      if (ran >= needed) return { done: true, advanced: false, trace: traceOf(fix.pr) };
      batches.set(fix.pr, ran + 1);
      calls.push(`trace:${fix.pr}@${ran + 1}:${mode}`);
      return { done: ran + 1 >= needed, advanced: true, trace: traceOf(fix.pr) };
    },
    herald: async (fix) => {
      calls.push(`herald:${fix.pr}`);
      return "skipped";
    },
    runCell: async (cell, trace, ctx) => {
      const call = (cellCalls.get(cell.id) ?? 0) + 1;
      cellCalls.set(cell.id, call);
      calls.push(`cell:${cell.id}@${call}`);
      const plan = (await script.cell?.(cell, call, ctx)) ?? { outcome: "waiting" };
      if (plan.ms !== undefined) await wait(plan.ms);
      if (plan.outcome === "error") throw new Error(`boom in ${cell.id}`);
      const status = STATUS[plan.outcome] ?? "running";
      const next: Cell = { ...cell, status, updatedAt: new Date().toISOString() };
      await checkpoints.save({ cell: next, lastDoneStep: "prepare", savedAt: next.updatedAt });
      if (trace.pr !== cell.fix.pr) throw new Error("wrong trace");
      return { cell: next, outcome: plan.outcome };
    },
    purser: async (ctx) => {
      const lines = await readNightEvents(ctx.runLog.dir);
      pursers.push({ night: ctx.runLog.night, pass: ctx.pass, lastEvent: lines.at(-1)?.event });
      if (script.failPurser === true) throw new Error("purser boom");
      return { reportPath: join(ctx.runLog.dir, "morning-report.md"), markdown: "", facts: {} as PurserOutput["facts"], model: "fallback" };
    },
  };
  return { crew, calls, pursers };
}
