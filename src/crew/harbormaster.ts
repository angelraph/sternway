// Harbormaster: scans merged PRs and appends new cells to state/queue.json (SPEC section 4). No model.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GitHubAdapter, MergedPr, RepoRef } from "../adapters/github.js";
import type { SternwayConfig } from "../config.js";
import { isMissingFile, writeFileAtomic } from "../durability/fsutil.js";
import type { RunLog } from "../durability/runlog.js";
import { matchesAnyGlob } from "../policy/glob.js";
import type { Refusal } from "../policy/refusals.js";
import type { Cell, CellId, Fix, LineName } from "../types.js";

export const HARBOR_FILE = "harbor.json";
export const QUEUE_FILE = "queue.json";

/** A fix the Harbormaster refused for good (it is never queued, so no cell carries the refusal). */
export interface HarborRefusal extends Refusal {
  pr: number;
  title: string;
  at: string;
}

/** state/harbor.json */
export interface HarborState {
  lastScanAt?: string;
  refusals: HarborRefusal[];
}

export interface HarbormasterInput {
  config: SternwayConfig;
  github: Pick<GitHubAdapter, "listMergedPrs">;
  repo: RepoRef;
  /** The state/ folder (a temp dir in tests). */
  stateRoot: string;
  runLog: RunLog;
  /** Commit each line's cells start from, e.g. the line's current head. Called once per line per scan. */
  baseShaFor: (line: LineName) => Promise<string>;
  pass?: number;
  now?: () => Date;
  /** Atomic writer; injectable so tests can make a write fail. */
  writeFile?: (path: string, text: string) => Promise<void>;
}

export interface HarbormasterOutput {
  newCells: Cell[];
  refusals: HarborRefusal[];
  scannedAt: string;
}

export class HarborStateError extends Error {
  override readonly name = "HarborStateError";
}

async function readJson(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new HarborStateError(`corrupt ${path}: ${(error as Error).message}`, { cause: error });
  }
}

export async function readHarborState(stateRoot: string): Promise<HarborState> {
  const path = join(stateRoot, HARBOR_FILE);
  const value = (await readJson(path)) ?? { refusals: [] };
  if (typeof value !== "object" || value === null) throw new HarborStateError(`corrupt ${path}: not an object`);
  const { lastScanAt, refusals } = value as Partial<HarborState>;
  if (lastScanAt !== undefined && typeof lastScanAt !== "string") throw new HarborStateError(`corrupt ${path}: bad lastScanAt`);
  const state: HarborState = { refusals: Array.isArray(refusals) ? refusals : [] };
  if (lastScanAt !== undefined) state.lastScanAt = lastScanAt;
  return state;
}

export async function readQueue(stateRoot: string): Promise<Cell[]> {
  const path = join(stateRoot, QUEUE_FILE);
  const value = (await readJson(path)) ?? [];
  if (!Array.isArray(value)) throw new HarborStateError(`corrupt ${path}: not an array of cells`);
  return value as Cell[];
}

export function cellIdFor(pr: number, line: LineName): CellId {
  return `sw-${pr}-${line}`;
}

/** The fix's changed files that are tests, by the configured globs. */
export function testFilesOf(files: readonly string[], testGlobs: readonly string[]): string[] {
  return files.filter((file) => matchesAnyGlob(file, testGlobs));
}

/** A merged PR as the crew's Fix, with its test files already picked (testFilesOf). */
export function toFix(pr: MergedPr, testFiles: string[]): Fix {
  return {
    pr: pr.number,
    mergeSha: pr.mergeSha,
    title: pr.title,
    body: pr.body,
    labels: pr.labels,
    files: pr.files,
    testFiles,
    additions: pr.additions,
    deletions: pr.deletions,
    mergedAt: pr.mergedAt,
  };
}

function byMergeOrder(a: MergedPr, b: MergedPr): number {
  return a.mergedAt.localeCompare(b.mergedAt) || a.number - b.number;
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Appends cells to state/queue.json (atomic write), skipping ids already queued, so the next night runs them like any
 * scanned cell. Returns the cells actually added. Used by `sternway audit --queue`.
 */
export async function appendToQueue(stateRoot: string, cells: readonly Cell[], write: (path: string, text: string) => Promise<void> = writeFileAtomic): Promise<Cell[]> {
  const queue = await readQueue(stateRoot);
  const known = new Set(queue.map((cell) => cell.id));
  const added = cells.filter((cell) => {
    if (known.has(cell.id)) return false;
    known.add(cell.id);
    return true;
  });
  if (added.length > 0) await write(join(stateRoot, QUEUE_FILE), json([...queue, ...added]));
  return added;
}

/**
 * One scan: merged, selected fixes since the last scan become one queued cell per supported line.
 * Fixes without a test file are refused once (NO_TEST_IN_FIX). Running it twice adds nothing.
 * lastScanAt moves only after the queue is written.
 */
export async function runHarbormaster(input: HarbormasterInput): Promise<HarbormasterOutput> {
  const { config, stateRoot, runLog } = input;
  const write = input.writeFile ?? writeFileAtomic;
  const pass = input.pass ?? 0;
  const scannedAt = (input.now ?? (() => new Date()))().toISOString();

  const harbor = await readHarborState(stateRoot);
  const queue = await readQueue(stateRoot);
  const since = harbor.lastScanAt ?? config.since;
  const prs = await input.github.listMergedPrs(input.repo, config.source, since, config.select);

  const knownCells = new Set(queue.map((cell) => cell.id));
  const refusedPrs = new Set(harbor.refusals.map((refusal) => refusal.pr));
  const baseShas = new Map<LineName, string>();
  const newCells: Cell[] = [];
  const refusals: HarborRefusal[] = [];

  for (const pr of [...prs].sort(byMergeOrder)) {
    if (refusedPrs.has(pr.number)) continue;
    const testFiles = testFilesOf(pr.files, config.tests.testGlobs);
    if (testFiles.length === 0) {
      const detail = `PR #${pr.number} changes no file matching ${config.tests.testGlobs.join(", ")}`;
      refusals.push({ pr: pr.number, title: pr.title, code: "NO_TEST_IN_FIX", detail, at: scannedAt });
      refusedPrs.add(pr.number);
      continue;
    }
    const fix = toFix(pr, testFiles);
    for (const line of config.lines) {
      const id = cellIdFor(pr.number, line);
      if (knownCells.has(id)) continue;
      let baseSha = baseShas.get(line);
      if (baseSha === undefined) {
        baseSha = await input.baseShaFor(line);
        baseShas.set(line, baseSha);
      }
      newCells.push({ id, fix, line, baseSha, status: "queued", evidenceDir: join(runLog.dir, "evidence", id), updatedAt: scannedAt });
      knownCells.add(id);
    }
  }

  const data = { since, scannedAt, prs: prs.map((pr) => pr.number), newCells: newCells.map((cell) => cell.id), refused: refusals.map((r) => r.pr) };
  try {
    if (newCells.length > 0) await write(join(stateRoot, QUEUE_FILE), json([...queue, ...newCells]));
    const next: HarborState = { lastScanAt: scannedAt, refusals: [...harbor.refusals, ...refusals] };
    await write(join(stateRoot, HARBOR_FILE), json(next));
  } catch (error) {
    await runLog.log({ event: "harbormaster.scan", pass, agent: "Harbormaster", step: "scan", data: { ...data, status: "failed", error: (error as Error).message } });
    throw error;
  }
  await runLog.log({ event: "harbormaster.scan", pass, agent: "Harbormaster", step: "scan", data: { ...data, status: "ok" } });
  return { newCells, refusals, scannedAt };
}
