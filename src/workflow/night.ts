// Night scheduler loop (SPEC sections 3 and 6; cookbook 41): one pass every schedule.passEveryMin minutes.
//
// Timing uses Omega's durable-task schedule (omegaDurableTaskScheduleDueState, cadence "interval") with lastRunAt set
// to the previous pass's *slot* rather than its finish time, so pass k starts at start + k × interval and a slow pass
// never shifts the grid. Omega's schedule helpers only compute due states and own no timer, so the loop around them
// (sleep until the next slot, stop on a signal) is this thin one.
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { omegaDurableTaskScheduleDueState } from "@future-agi/omega-core";
import { isAdmitted, loadAdmission } from "../crew/admission.js";
import type { PurserHook } from "../crew/purser.js";
import { readQueue } from "../crew/harbormaster.js";
import { WORKER_NOT_ADMITTED_DETAIL } from "../crew/wright.js";
import { CheckpointStore } from "../durability/checkpoint.js";
import { isMissingFile, writeFileAtomic } from "../durability/fsutil.js";
import { RunLog, nightOf } from "../durability/runlog.js";
import type { Cell, Fix, LineName, Trace } from "../types.js";
import { isTerminal, type BackportCellOutput } from "./backport-cell.js";

export const NIGHT_STATE_FILE = "night.json";
export const NIGHT_LOCK_FILE = "night.lock";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const SCHEDULE_ID = "sternway-night";

// ---------------------------------------------------------------- the crew a pass drives

export interface PassContext {
  pass: number;
  runLog: RunLog;
  /** True once SIGTERM/SIGINT arrived: finish the current step, start no new one. */
  shouldStop: () => boolean;
}

export interface TraceProgress {
  /** The trace is final (origin found or "unknown"); the fix's cells may run. */
  done: boolean;
  /** This call ran something (a bisect batch, a step). */
  advanced: boolean;
  trace: Trace;
}

/** What the Herald hook did: wrote the draft, found it already current, or had nothing to herald. */
export type HeraldResult = "skipped" | "written" | "unchanged";

/** The workflow entry points a pass calls; the real ones are in night-crew.ts, tests pass fakes. */
export interface NightCrew {
  /** Harbormaster scan: new fixes become cells (existing ids are never duplicated). */
  scan(ctx: PassContext): Promise<{ newCells: number }>;
  /** trace-fix: "batch" runs one bisect batch, "complete" runs to the end. */
  trace(fix: Fix, ctx: PassContext, mode: "batch" | "complete"): Promise<TraceProgress>;
  herald(fix: Fix, trace: Trace, cells: Cell[], ctx: PassContext): Promise<HeraldResult>;
  /** One backport-cell run. */
  runCell(cell: Cell, trace: Trace, ctx: PassContext): Promise<BackportCellOutput>;
  /** Line health, then the Purser's morning report: once after night.end (ctx.runLog is that night's log). */
  purser?: PurserHook;
}

/**
 * What the Herald's draft of a fix depends on beyond its finished trace: the backport draft PR URLs of its cells. The
 * night calls the hook again whenever this changes, so the advisory's references stay current.
 */
export function heraldFingerprint(cells: readonly Cell[]): string {
  const urls = new Set(cells.flatMap((cell) => (cell.pr === undefined ? [] : [cell.pr.url])));
  return [...urls].sort((a, b) => (a < b ? -1 : Number(a > b))).join("\n");
}

// ---------------------------------------------------------------- night state (state/night.json)

export interface NightState {
  /** The Asia/Kolkata date the night began (runlog nightOf). */
  night: string;
  startedAt: string;
  endsAt: string;
  passEveryMin: number;
  nightHours: number;
  /** The last pass started (0 before the first). */
  pass: number;
  /** Grid slot of the last pass: it was due at startedAt + slot × passEveryMin (-1 before the first). */
  slot: number;
  lastPass?: { pass: number; result: "finished" | "stopped" | "error"; at: string; advanced?: number; message?: string };
  /** Per fix PR: the heraldFingerprint its advisory draft was last written (or found current) for this night. */
  heraldPrints: Record<string, string>;
  finishedAt?: string;
}

export class NightStateError extends Error {
  override readonly name = "NightStateError";
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? String(error.code) : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

export async function loadNightState(stateRoot: string): Promise<NightState | undefined> {
  const path = join(stateRoot, NIGHT_STATE_FILE);
  const text = await readText(path);
  if (text === undefined) return undefined;
  let value: Partial<NightState>;
  try {
    value = JSON.parse(text) as Partial<NightState>;
  } catch (error) {
    throw new NightStateError(`corrupt ${path}: ${messageOf(error)}`, { cause: error });
  }
  if (typeof value.night !== "string" || typeof value.startedAt !== "string" || typeof value.endsAt !== "string" || typeof value.pass !== "number") {
    throw new NightStateError(`corrupt ${path}: not a night state`);
  }
  const { heralded, ...rest } = value as Partial<NightState> & { heralded?: unknown };
  return { ...rest, slot: value.slot ?? value.pass - 1, heraldPrints: value.heraldPrints ?? migrateHeralded(heralded) } as NightState;
}

/**
 * An older state kept a plain `heralded: number[]`. Those fixes map to the fingerprint of no backport PRs, so a fix
 * whose cells have PRs by now is heralded again and its references catch up.
 */
function migrateHeralded(heralded: unknown): Record<string, string> {
  if (!Array.isArray(heralded)) return {};
  return Object.fromEntries(heralded.filter((pr) => typeof pr === "number").map((pr) => [String(pr), heraldFingerprint([])]));
}

export async function saveNightState(stateRoot: string, state: NightState): Promise<void> {
  await writeFileAtomic(join(stateRoot, NIGHT_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
}

// ---------------------------------------------------------------- single-instance lock (state/night.lock)

export class NightLockError extends Error {
  override readonly name = "NightLockError";
}

export interface NightLock {
  path: string;
  /** The dead pid whose stale lock was taken over (-1 when the lock held no pid). */
  takenOverFrom?: number;
  release(): Promise<void>;
}

/** True when a process with this pid exists (EPERM: it exists but belongs to someone else). */
export function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

async function readLockPid(path: string): Promise<number | undefined> {
  const text = (await readText(path))?.trim();
  return text !== undefined && /^\d+$/.test(text) ? Number(text) : undefined;
}

/** Takes state/night.lock for `pid`. A live holder refuses; a dead (or unreadable) one is taken over. */
export async function acquireNightLock(stateRoot: string, pid: number, isAlive: (pid: number) => boolean = pidIsAlive): Promise<NightLock> {
  const path = join(stateRoot, NIGHT_LOCK_FILE);
  await mkdir(stateRoot, { recursive: true });
  const lock: NightLock = {
    path,
    release: async () => {
      if ((await readLockPid(path)) === pid) await rm(path, { force: true });
    },
  };
  try {
    const handle = await open(path, "wx");
    try {
      await handle.writeFile(`${pid}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    return lock;
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
  }
  const holder = await readLockPid(path);
  if (holder !== undefined && holder !== pid && isAlive(holder)) {
    throw new NightLockError(`another sternway process holds ${path} (pid ${holder}); two nights never run at once`);
  }
  await writeFileAtomic(path, `${pid}\n`);
  if ((await readLockPid(path)) !== pid) throw new NightLockError(`lost the race for the stale lock ${path}`);
  if (holder !== pid) lock.takenOverFrom = holder ?? -1;
  return lock;
}

// ---------------------------------------------------------------- clock and signals

export interface NightClock {
  now(): Date;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export const systemClock: NightClock = {
  now: () => new Date(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const done = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, ms));
      signal.addEventListener("abort", done, { once: true });
    }),
};

export type StopSignal = "SIGTERM" | "SIGINT";
const STOP_SIGNALS: readonly StopSignal[] = ["SIGTERM", "SIGINT"];
/** 128 + the signal number: what a second signal exits with. */
const EXIT_ON_SECOND_SIGNAL: Record<StopSignal, number> = { SIGINT: 130, SIGTERM: 143 };

export interface SignalSource {
  on(signal: StopSignal, listener: () => void): unknown;
  off(signal: StopSignal, listener: () => void): unknown;
}

/** First signal: stop scheduling. Second: exit at once. */
class Stopper {
  received: StopSignal | undefined;
  readonly controller = new AbortController();
  private readonly listeners = new Map<StopSignal, () => void>();
  private readonly source: SignalSource;
  private readonly exit: (code: number) => void;

  // Plain fields, not parameter properties: child-process fixtures load this file through Node's type stripping.
  constructor(source: SignalSource, exit: (code: number) => void) {
    this.source = source;
    this.exit = exit;
    for (const signal of STOP_SIGNALS) this.listeners.set(signal, () => this.receive(signal));
  }

  readonly stopping = (): boolean => this.received !== undefined;

  install(): void {
    for (const [signal, listener] of this.listeners) this.source.on(signal, listener);
  }

  uninstall(): void {
    for (const [signal, listener] of this.listeners) this.source.off(signal, listener);
  }

  private receive(signal: StopSignal): void {
    if (this.received !== undefined) {
      this.exit(EXIT_ON_SECOND_SIGNAL[signal]);
      return;
    }
    this.received = signal;
    this.controller.abort();
  }
}

// ---------------------------------------------------------------- one pass

export interface PassCounts {
  newCells: number;
  /** Fixes whose trace ran a batch this pass. */
  traced: number;
  heralded: number;
  /** backport-cell runs started. */
  cellsRun: number;
  /** Runs that moved a cell to registered or ended. */
  cellsAdvanced: number;
  waiting: number;
  cellErrors: number;
  /** Open cells past maxCellsPerPass, left for the next pass. */
  deferred: number;
}

export interface PassSummary {
  pass: number;
  /** newCells + traced + heralded + cellsAdvanced; zero logs pass.heartbeat. */
  advanced: number;
  heartbeat: boolean;
  /** A stop signal cut the pass short. */
  stopped: boolean;
  counts: PassCounts;
}

export interface PassInput {
  ctx: PassContext;
  crew: NightCrew;
  stateRoot: string;
  /** Config line order (newest first): the second key of the cell order. */
  lines: readonly LineName[];
  maxCellsPerPass: number;
  /** Per fix PR, the heraldFingerprint of its last Herald run; updated in place. */
  heralded: Map<number, string>;
}

/** Every queued cell as its checkpoint has it now (the queue keeps the cell as it was first queued). */
export async function currentCells(stateRoot: string): Promise<Cell[]> {
  const store = new CheckpointStore(stateRoot);
  const queue = await readQueue(stateRoot);
  return Promise.all(queue.map(async (cell) => (await store.load(cell.id).catch(() => undefined))?.cell ?? cell));
}

/** Stable cell order: fix PR number, then the line's position in the config (unknown lines last, by name). */
export function orderCells(cells: readonly Cell[], lines: readonly LineName[]): Cell[] {
  const rank = (line: LineName): number => {
    const index = lines.indexOf(line);
    return index === -1 ? lines.length : index;
  };
  return [...cells].sort((a, b) => a.fix.pr - b.fix.pr || rank(a.line) - rank(b.line) || a.line.localeCompare(b.line));
}

function fixesOf(cells: readonly Cell[]): Fix[] {
  const fixes = new Map<number, Fix>();
  for (const cell of cells) if (!fixes.has(cell.fix.pr)) fixes.set(cell.fix.pr, cell.fix);
  return [...fixes.values()].sort((a, b) => a.pr - b.pr);
}

/** Runs the cell and folds its outcome into the counts; an error is logged as cell.error and does not escape. */
async function advanceCell(crew: NightCrew, cell: Cell, trace: Trace, ctx: PassContext, counts: PassCounts): Promise<BackportCellOutput | undefined> {
  counts.cellsRun++;
  try {
    const out = await crew.runCell(cell, trace, ctx);
    if (out.outcome === "waiting") counts.waiting++;
    else if (out.outcome !== "terminal") counts.cellsAdvanced++;
    return out;
  } catch (error) {
    counts.cellErrors++;
    await ctx.runLog.log({ event: "cell.error", pass: ctx.pass, cell: cell.id, data: { message: messageOf(error) } });
    return undefined;
  }
}

/** One pass: scan, trace batches, Herald, then up to maxCellsPerPass open cells in stable order. */
export async function runPass(input: PassInput): Promise<PassSummary> {
  const { ctx, crew } = input;
  const counts: PassCounts = { newCells: 0, traced: 0, heralded: 0, cellsRun: 0, cellsAdvanced: 0, waiting: 0, cellErrors: 0, deferred: 0 };
  const finish = async (stopped: boolean): Promise<PassSummary> => {
    const advanced = counts.newCells + counts.traced + counts.heralded + counts.cellsAdvanced;
    const heartbeat = advanced === 0 && !stopped;
    await ctx.runLog.passFinished(ctx.pass, { ...counts, advanced, stopped });
    if (heartbeat) await ctx.runLog.passHeartbeat(ctx.pass, { cellsRun: counts.cellsRun, waiting: counts.waiting });
    return { pass: ctx.pass, advanced, heartbeat, stopped, counts };
  };
  await ctx.runLog.passStarted(ctx.pass);

  // 1. Harbormaster
  counts.newCells = (await crew.scan(ctx)).newCells;
  const cells = await currentCells(input.stateRoot);

  // 2. one bisect batch per unfinished trace
  const traces = new Map<number, Trace>();
  for (const fix of fixesOf(cells)) {
    if (ctx.shouldStop()) return finish(true);
    const progress = await crew.trace(fix, ctx, "batch");
    if (progress.advanced) counts.traced++;
    if (progress.done) traces.set(fix.pr, progress.trace);
  }

  // 3. Herald for finished traces, again whenever the fix's backport PRs change
  for (const fix of fixesOf(cells)) {
    const trace = traces.get(fix.pr);
    const fixCells = cells.filter((cell) => cell.fix.pr === fix.pr);
    const print = heraldFingerprint(fixCells);
    if (trace === undefined || input.heralded.get(fix.pr) === print) continue;
    if (ctx.shouldStop()) return finish(true);
    const result = await crew.herald(fix, trace, fixCells, ctx);
    if (result !== "skipped") input.heralded.set(fix.pr, print);
    if (result === "written") counts.heralded++;
  }

  // 4. open cells of traced fixes, stable order, capped
  const ready = orderCells(cells.filter((cell) => !isTerminal(cell) && traces.has(cell.fix.pr)), input.lines);
  counts.deferred = Math.max(0, ready.length - input.maxCellsPerPass);
  for (const cell of ready.slice(0, input.maxCellsPerPass)) {
    if (ctx.shouldStop()) return finish(true);
    const trace = traces.get(cell.fix.pr);
    if (trace !== undefined) await advanceCell(crew, cell, trace, ctx, counts);
  }

  // 5. heartbeat when nothing moved
  return finish(false);
}

// ---------------------------------------------------------------- sessions (lock + signals)

export interface NightDeps {
  stateRoot: string;
  runsRoot: string;
  crew: NightCrew;
  clock?: NightClock;
  signals?: SignalSource;
  /** Called with 130/143 on a second signal; defaults to process.exit. */
  exit?: (code: number) => void;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  /** Defaults to state/admission.json having status "passed". */
  admitted?: () => Promise<boolean>;
  /** Operator messages (stderr). */
  err?: (text: string) => void;
}

interface Session {
  lock: NightLock;
  stopper: Stopper;
  clock: NightClock;
}

async function withSession<T>(deps: NightDeps, body: (session: Session) => Promise<T>): Promise<T> {
  const lock = await acquireNightLock(deps.stateRoot, deps.pid ?? process.pid, deps.isAlive);
  const stopper = new Stopper(deps.signals ?? process, deps.exit ?? ((code) => process.exit(code)));
  stopper.install();
  try {
    return await body({ lock, stopper, clock: deps.clock ?? systemClock });
  } finally {
    stopper.uninstall();
    await lock.release();
  }
}

/** Logs the lock takeover, and once per process that the worker is not admitted (cells decide later; never blocks). */
async function logSessionStart(deps: NightDeps, session: Session, runLog: RunLog, pass: number): Promise<void> {
  if (session.lock.takenOverFrom !== undefined) {
    await runLog.log({ event: "lock.takeover", pass, data: { stalePid: session.lock.takenOverFrom, lock: session.lock.path } });
  }
  const admitted = await (deps.admitted ?? (async () => isAdmitted(await loadAdmission(deps.stateRoot))))();
  if (!admitted) {
    await runLog.log({ event: "admission.missing", pass, data: { code: "WORKER_NOT_ADMITTED", detail: WORKER_NOT_ADMITTED_DETAIL } });
    deps.err?.(`sternway: WORKER_NOT_ADMITTED: ${WORKER_NOT_ADMITTED_DETAIL} (clean picks still run; conflicted cells are refused)\n`);
  }
}

async function logStopping(runLog: RunLog, pass: number, session: Session): Promise<void> {
  await runLog.log({ event: "process.stopping", pass, data: { signal: session.stopper.received ?? null } });
}

/** Runs the end-of-night hook once; a failure is logged as purser.error and never fails the night. */
async function runPurserHook(crew: NightCrew, runLog: RunLog, pass: number): Promise<void> {
  if (crew.purser === undefined) return;
  try {
    await crew.purser({ pass, runLog, shouldStop: () => false });
  } catch (error) {
    await runLog.log({ event: "purser.error", pass, agent: "Purser", data: { message: messageOf(error) } });
  }
}

// ---------------------------------------------------------------- the night

export interface NightOptions {
  passEveryMin: number;
  nightHours: number;
  maxCellsPerPass: number;
  lines: readonly LineName[];
}

function newNight(options: NightOptions, now: Date): NightState {
  return {
    night: nightOf(now),
    startedAt: now.toISOString(),
    endsAt: new Date(now.getTime() + options.nightHours * HOUR_MS).toISOString(),
    passEveryMin: options.passEveryMin,
    nightHours: options.nightHours,
    pass: 0,
    slot: -1,
    heraldPrints: {},
  };
}

/** Resumes an unfinished night that has not reached its end; otherwise closes it (if needed) and starts a new one. */
async function openNight(options: NightOptions, deps: NightDeps, clock: NightClock): Promise<{ state: NightState; runLog: RunLog; resumed: boolean }> {
  const stored = await loadNightState(deps.stateRoot);
  const now = clock.now();
  const runLogFor = (night: string): RunLog => new RunLog(deps.runsRoot, { night, now: () => clock.now() });
  if (stored !== undefined && stored.finishedAt === undefined) {
    if (now.getTime() < Date.parse(stored.endsAt)) return { state: stored, runLog: runLogFor(stored.night), resumed: true };
    const storedLog = runLogFor(stored.night);
    await storedLog.log({ event: "night.end", pass: stored.pass, data: { passes: stored.pass, reason: "expired" } });
    await saveNightState(deps.stateRoot, { ...stored, finishedAt: now.toISOString() });
    await runPurserHook(deps.crew, storedLog, stored.pass);
  }
  const state = newNight(options, now);
  await saveNightState(deps.stateRoot, state);
  const runLog = runLogFor(state.night);
  await runLog.log({ event: "night.start", pass: 0, data: { startedAt: state.startedAt, endsAt: state.endsAt, passEveryMin: state.passEveryMin, nightHours: state.nightHours } });
  return { state, runLog, resumed: false };
}

/**
 * The grid slot of the next pass, after sleeping until it is due; undefined when the night is over or a signal came.
 * A pass that overran the next slot makes the next one start at once (pass.late) on the current slot of the grid.
 */
async function waitForSlot(state: NightState, session: Session, runLog: RunLog): Promise<number | undefined> {
  const intervalMs = state.passEveryMin * MINUTE_MS;
  const start = Date.parse(state.startedAt);
  const end = Date.parse(state.endsAt);
  const slotAt = (slot: number): number => start + slot * intervalMs;
  const now = session.clock.now().getTime();
  const due = omegaDurableTaskScheduleDueState(
    { scheduleId: SCHEDULE_ID, taskId: SCHEDULE_ID, cadence: "interval", intervalMs, ...(state.slot >= 0 ? { lastRunAt: new Date(slotAt(state.slot)).toISOString() } : {}) },
    new Date(now).toISOString(),
  );
  let slot = state.slot + 1;
  if (!due.due) {
    if (slotAt(slot) >= end) return undefined;
    await session.clock.sleep(Date.parse(due.nextRunAt ?? "") - now, session.stopper.controller.signal);
    return session.stopper.stopping() ? undefined : slot;
  }
  if (now >= end) return undefined;
  if (now > slotAt(slot) && state.slot >= 0) {
    const scheduledAt = slotAt(slot);
    slot = Math.max(slot, Math.floor((now - start) / intervalMs));
    await runLog.log({ event: "pass.late", pass: state.pass + 1, data: { slot, scheduledAt: new Date(scheduledAt).toISOString(), lateByMs: now - scheduledAt } });
  }
  return slot;
}

/**
 * `sternway night`: passes on the start + k × interval grid until nightHours have passed, then night.end.
 * Resumes an unfinished night from state/night.json. SIGTERM/SIGINT: the current step finishes, then process.stopping.
 * Resolves when the night ends or stops (the process then exits 0); a lock it cannot take rejects.
 */
export async function runNight(options: NightOptions, deps: NightDeps): Promise<void> {
  await withSession(deps, async (session) => {
    const { state, runLog, resumed } = await openNight(options, deps, session.clock);
    await runLog.processStarted(state.pass, { pid: deps.pid ?? process.pid, command: "night" });
    if (resumed) await runLog.log({ event: "process.resumed", pass: state.pass, data: { night: state.night, pass: state.pass } });
    await logSessionStart(deps, session, runLog, state.pass);
    const heralded = new Map(Object.entries(state.heraldPrints).map(([pr, print]) => [Number(pr), print] as const));

    for (;;) {
      const slot = await waitForSlot(state, session, runLog);
      if (slot === undefined) break;
      state.pass += 1;
      state.slot = slot;
      await saveNightState(deps.stateRoot, state);
      const ctx: PassContext = { pass: state.pass, runLog, shouldStop: session.stopper.stopping };
      const at = (): string => session.clock.now().toISOString();
      try {
        const summary = await runPass({ ctx, crew: deps.crew, stateRoot: deps.stateRoot, lines: options.lines, maxCellsPerPass: options.maxCellsPerPass, heralded });
        state.lastPass = { pass: state.pass, result: summary.stopped ? "stopped" : "finished", at: at(), advanced: summary.advanced };
      } catch (error) {
        await runLog.log({ event: "pass.error", pass: state.pass, data: { message: messageOf(error) } });
        state.lastPass = { pass: state.pass, result: "error", at: at(), message: messageOf(error) };
      }
      state.heraldPrints = Object.fromEntries([...heralded].sort(([a], [b]) => a - b).map(([pr, print]) => [String(pr), print]));
      await saveNightState(deps.stateRoot, state);
    }

    if (!session.stopper.stopping()) {
      await session.clock.sleep(Date.parse(state.endsAt) - session.clock.now().getTime(), session.stopper.controller.signal);
    }
    if (session.stopper.stopping()) {
      await logStopping(runLog, state.pass, session);
      return;
    }
    await runLog.log({ event: "night.end", pass: state.pass, data: { passes: state.pass } });
    await saveNightState(deps.stateRoot, { ...state, finishedAt: session.clock.now().toISOString() });
    await runPurserHook(deps.crew, runLog, state.pass);
  });
}

// ---------------------------------------------------------------- one fix now

export interface OnceOptions {
  pr: number;
  line?: LineName;
  lines: readonly LineName[];
}

/** Exit codes of `sternway once`. */
export const ONCE_EXIT = { done: 0, failed: 1, waiting: 2 } as const;

async function cellsOfPr(stateRoot: string, pr: number, line: LineName | undefined): Promise<Cell[]> {
  return (await currentCells(stateRoot)).filter((cell) => cell.fix.pr === pr && (line === undefined || cell.line === line));
}

/**
 * `sternway once --pr N [--line L]`: the fix's trace to completion, then each of its cells (or only line L) through
 * one backport-cell run. 0: every cell registered or ended with a reason; 2: any still waiting; 1: an error.
 */
export async function runOnce(options: OnceOptions, deps: NightDeps): Promise<number> {
  return withSession(deps, async (session) => {
    const runLog = new RunLog(deps.runsRoot, { night: nightOf(session.clock.now()), now: () => session.clock.now() });
    const ctx: PassContext = { pass: 0, runLog, shouldStop: session.stopper.stopping };
    await runLog.processStarted(0, { pid: deps.pid ?? process.pid, command: "once", pr: options.pr, ...(options.line === undefined ? {} : { line: options.line }) });
    await logSessionStart(deps, session, runLog, 0);

    let cells = await cellsOfPr(deps.stateRoot, options.pr, options.line);
    if (cells.length === 0) {
      await deps.crew.scan(ctx);
      cells = await cellsOfPr(deps.stateRoot, options.pr, options.line);
    }
    const [first] = cells;
    if (first === undefined) {
      const which = options.line === undefined ? "" : ` on line ${options.line}`;
      deps.err?.(`sternway once: no queued cell for PR #${options.pr}${which} (not a selected merged fix since the last scan?)\n`);
      return ONCE_EXIT.failed;
    }

    let progress = await deps.crew.trace(first.fix, ctx, "complete");
    while (!progress.done && progress.advanced && !ctx.shouldStop()) progress = await deps.crew.trace(first.fix, ctx, "complete");
    if (!progress.done) {
      if (ctx.shouldStop()) await logStopping(runLog, 0, session);
      return ONCE_EXIT.waiting;
    }
    await deps.crew.herald(first.fix, progress.trace, cells, ctx);

    const counts: PassCounts = { newCells: 0, traced: 0, heralded: 0, cellsRun: 0, cellsAdvanced: 0, waiting: 0, cellErrors: 0, deferred: 0 };
    for (const cell of orderCells(cells.filter((c) => !isTerminal(c)), options.lines)) {
      if (ctx.shouldStop()) {
        counts.waiting++;
        break;
      }
      await advanceCell(deps.crew, cell, progress.trace, ctx, counts);
    }
    if (ctx.shouldStop()) await logStopping(runLog, 0, session);
    if (counts.cellErrors > 0) return ONCE_EXIT.failed;
    return counts.waiting > 0 ? ONCE_EXIT.waiting : ONCE_EXIT.done;
  });
}
