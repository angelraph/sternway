import { EventEmitter } from "node:events";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORKER_NOT_ADMITTED_DETAIL } from "../../src/crew/wright.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { parseJsonLines } from "../../src/durability/fsutil.js";
import { RunLog, nightOf } from "../../src/durability/runlog.js";
import { validateOsvRecord, type OsvRecord } from "../../src/advisory/osv.js";
import { createHerald } from "../../src/crew/herald.js";
import type { Cell, NightLogLine } from "../../src/types.js";
import {
  NIGHT_LOCK_FILE,
  NIGHT_STATE_FILE,
  NightLockError,
  NightStateError,
  ONCE_EXIT,
  acquireNightLock,
  loadNightState,
  orderCells,
  pidIsAlive,
  runNight,
  runOnce,
  runPass,
  heraldFingerprint,
  saveNightState,
  systemClock,
  type NightCrew,
  type NightDeps,
  type NightOptions,
  type NightState,
  type PassInput,
} from "../../src/workflow/night.js";
import { crewConfig, fakeCrew, fixCell, writeQueue, type CrewScript, type FakeCrew } from "../fixtures/night-crew.js";
import { makeTempDir, removeTempDir, spawnUntil } from "../helpers/child.js";

const START = new Date("2026-12-21T14:00:00.000Z"); // 19:30 IST
const NIGHT = "2026-12-21";
const MIN = 60_000;
// These suites drive the night loop over real file I/O (state, checkpoints, night.jsonl, the lock, the Herald's
// advisories): more than vitest's 5 s default on a loaded machine.
const NIGHT_SUITE = { timeout: 30_000 };
const OPTIONS: NightOptions = { passEveryMin: 20, nightHours: 1, maxCellsPerPass: 6, lines: ["5.x", "4.x"] };

let root: string;
let stateRoot: string;
let runsRoot: string;

beforeEach(async () => {
  root = await makeTempDir("night");
  stateRoot = join(root, "state");
  runsRoot = join(root, "runs");
});

afterEach(async () => {
  vi.useRealTimers();
  await removeTempDir(root);
});

async function events(night = NIGHT): Promise<NightLogLine[]> {
  try {
    return parseJsonLines(await readFile(join(runsRoot, night, "night.jsonl"), "utf8")) as NightLogLine[];
  } catch {
    return [];
  }
}

/** `once` logs to the night of the real clock. */
function onceEvents(): Promise<NightLogLine[]> {
  return events(nightOf(new Date()));
}

function only(lines: NightLogLine[], event: string): NightLogLine[] {
  return lines.filter((line) => line.event === event);
}

function minutesOf(lines: NightLogLine[], event: string): number[] {
  return only(lines, event).map((line) => (Date.parse(line.ts) - START.getTime()) / MIN);
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function setup(script: CrewScript = {}, extra: Partial<NightDeps> = {}): { fake: FakeCrew; deps: NightDeps; signals: EventEmitter; exit: ReturnType<typeof vi.fn> } {
  const fake = fakeCrew(stateRoot, script);
  const signals = new EventEmitter();
  const exit = vi.fn<(code: number) => void>();
  return { fake, signals, exit, deps: { stateRoot, runsRoot, crew: fake.crew, admitted: async () => true, signals, exit, ...extra } };
}

function useNightTimers(at: Date = START): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(at);
}

/** Lets real I/O settle and jumps the fake clock to the next timer whenever the night is only waiting on one. */
async function drive<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => {
    settled = true;
  });
  while (!settled) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (!settled && vi.getTimerCount() > 0) await vi.advanceTimersToNextTimerAsync();
  }
  return tracked;
}

function passInput(fake: FakeCrew, extra: Partial<PassInput> = {}): PassInput {
  return {
    ctx: { pass: 1, runLog: new RunLog(runsRoot, { night: NIGHT }), shouldStop: () => false },
    crew: fake.crew,
    stateRoot,
    lines: ["5.x", "4.x"],
    maxCellsPerPass: 6,
    heralded: new Map<number, string>(),
    ...extra,
  };
}

function cellCalls(fake: FakeCrew): string[] {
  return fake.calls.filter((call) => call.startsWith("cell:"));
}

describe("runNight schedule", NIGHT_SUITE, () => {
  it("runs a pass at start + k × interval and logs night.end once nightHours have passed", async () => {
    useNightTimers();
    const { deps, exit } = setup();
    await expect(drive(runNight(OPTIONS, deps))).resolves.toBeUndefined();

    const lines = await events();
    expect(lines[0]).toMatchObject({ event: "night.start", night: NIGHT, data: { passEveryMin: 20, nightHours: 1 } });
    expect(only(lines, "pass.started").map((line) => line.pass)).toEqual([1, 2, 3]);
    expect(minutesOf(lines, "pass.started")).toEqual([0, 20, 40]);
    expect(minutesOf(lines, "night.end")).toEqual([60]);
    expect(lines.at(-1)).toMatchObject({ event: "night.end", data: { passes: 3 } });
    expect(await loadNightState(stateRoot)).toMatchObject({ night: NIGHT, pass: 3, slot: 2, finishedAt: new Date(START.getTime() + 60 * MIN).toISOString() });
    expect(await exists(join(stateRoot, NIGHT_LOCK_FILE))).toBe(false);
    expect(exit).not.toHaveBeenCalled();
  });

  it("logs pass.heartbeat for every pass that advanced nothing", async () => {
    useNightTimers();
    const { deps } = setup();
    await drive(runNight(OPTIONS, deps));
    const lines = await events();
    expect(only(lines, "pass.heartbeat").map((line) => line.pass)).toEqual([1, 2, 3]);
    expect(only(lines, "pass.finished")[0]).toMatchObject({ data: { advanced: 0, newCells: 0, cellsRun: 0 } });
  });

  it("does not drift with pass duration, and a pass that overruns its slot makes the next one start at once (pass.late)", async () => {
    useNightTimers();
    await writeQueue(stateRoot, [fixCell(3, "5.x")]);
    const durations: Record<number, number> = { 1: 5 * MIN, 2: 45 * MIN };
    const { deps } = setup({ cell: (_cell, call) => ({ outcome: "waiting", ms: durations[call] ?? 0 }) });
    await drive(runNight({ ...OPTIONS, nightHours: 2 }, deps));

    const lines = await events();
    // pass 2 at 20 (not 25); pass 2 runs to 65, past slot 40 and 60: pass 3 starts at once on slot 3, then 80, 100.
    expect(minutesOf(lines, "pass.started")).toEqual([0, 20, 65, 80, 100]);
    expect(only(lines, "pass.late")).toEqual([expect.objectContaining({ pass: 3, data: { slot: 3, scheduledAt: new Date(START.getTime() + 40 * MIN).toISOString(), lateByMs: 25 * MIN } })]);
    expect(minutesOf(lines, "pass.late")).toEqual([65]);
    expect(minutesOf(lines, "night.end")).toEqual([120]);
  });

  it.each([
    ["2026-12-21T18:00:00.000Z", "2026-12-21"], // 23:30 IST
    ["2026-12-21T19:00:00.000Z", "2026-12-21"], // 00:30 IST the next day: still the evening's night
    ["2026-12-22T06:29:00.000Z", "2026-12-21"], // 11:59 IST
    ["2026-12-22T06:30:00.000Z", "2026-12-22"], // 12:00 IST: a new night
  ])("a night starting at %s has the IST night id %s", async (at, night) => {
    useNightTimers(new Date(at));
    const { deps } = setup();
    await drive(runNight({ ...OPTIONS, passEveryMin: 1, nightHours: 1 / 60 }, deps));
    expect((await loadNightState(stateRoot))?.night).toBe(night);
    expect(only(await events(night), "night.start")).toHaveLength(1);
  });

  it("logs pass.error for a failed pass and carries on with the next one", async () => {
    useNightTimers();
    const { deps } = setup({ failScans: [1] });
    await expect(drive(runNight(OPTIONS, deps))).resolves.toBeUndefined();
    const lines = await events();
    expect(only(lines, "pass.error")).toEqual([expect.objectContaining({ pass: 1, data: { message: "scan 1 failed" } })]);
    expect(only(lines, "pass.finished").map((line) => line.pass)).toEqual([2, 3]);
    expect(lines.at(-1)?.event).toBe("night.end");
  });
});

describe("night state", NIGHT_SUITE, () => {
  function stored(overrides: Partial<NightState> = {}): NightState {
    return {
      night: NIGHT,
      startedAt: START.toISOString(),
      endsAt: new Date(START.getTime() + 60 * MIN).toISOString(),
      passEveryMin: 20,
      nightHours: 1,
      pass: 2,
      slot: 1,
      heraldPrints: {},
      ...overrides,
    };
  }

  it("resumes an unfinished night: process.resumed with its id and pass, and the pass number goes on", async () => {
    useNightTimers(new Date(START.getTime() + 30 * MIN));
    await saveNightState(stateRoot, stored());
    const { deps } = setup();
    await drive(runNight(OPTIONS, deps));

    const lines = await events();
    expect(only(lines, "night.start")).toEqual([]);
    expect(only(lines, "process.resumed")).toEqual([expect.objectContaining({ pass: 2, data: { night: NIGHT, pass: 2 } })]);
    expect(only(lines, "pass.started").map((line) => line.pass)).toEqual([3]);
    expect(minutesOf(lines, "pass.started")).toEqual([40]);
    expect(minutesOf(lines, "night.end")).toEqual([60]);
  });

  it("starts a new night after a finished one", async () => {
    useNightTimers();
    await saveNightState(stateRoot, stored({ night: "2026-12-20", startedAt: "2026-12-20T14:00:00.000Z", endsAt: "2026-12-20T15:00:00.000Z", pass: 3, finishedAt: "2026-12-20T15:00:00.000Z" }));
    const { deps } = setup();
    await drive(runNight(OPTIONS, deps));
    const lines = await events();
    expect(only(lines, "night.start")).toHaveLength(1);
    expect(only(lines, "process.resumed")).toEqual([]);
    expect(only(lines, "pass.started")[0]?.pass).toBe(1);
    expect(await events("2026-12-20")).toEqual([]);
  });

  it("closes an unfinished night that is past its end, then starts a new one", async () => {
    useNightTimers();
    await saveNightState(stateRoot, stored({ night: "2026-12-20", startedAt: "2026-12-20T14:00:00.000Z", endsAt: "2026-12-20T15:00:00.000Z", pass: 3 }));
    const { deps } = setup();
    await drive(runNight(OPTIONS, deps));
    expect(await events("2026-12-20")).toEqual([expect.objectContaining({ event: "night.end", data: { passes: 3, reason: "expired" } })]);
    expect(only(await events(), "night.start")).toHaveLength(1);
  });

  it("runs the Purser once after night.end, and once for a night that ended as expired on resume", async () => {
    useNightTimers();
    await saveNightState(stateRoot, stored({ night: "2026-12-20", startedAt: "2026-12-20T14:00:00.000Z", endsAt: "2026-12-20T15:00:00.000Z", pass: 3 }));
    const { deps, fake } = setup();
    await drive(runNight(OPTIONS, deps));
    expect(fake.pursers).toEqual([
      { night: "2026-12-20", pass: 3, lastEvent: "night.end" },
      { night: NIGHT, pass: 3, lastEvent: "night.end" },
    ]);
  });

  it("logs a failing Purser as purser.error and still ends the night", async () => {
    useNightTimers();
    const { deps, fake } = setup({ failPurser: true });
    await expect(drive(runNight(OPTIONS, deps))).resolves.toBeUndefined();
    expect(fake.pursers).toHaveLength(1);
    expect(only(await events(), "purser.error")).toEqual([expect.objectContaining({ agent: "Purser", data: { message: "purser boom" } })]);
    expect(await loadNightState(stateRoot)).toMatchObject({ finishedAt: expect.any(String) });
  });

  it("does not run the Purser when a signal stops the night", async () => {
    useNightTimers();
    const { deps, fake, signals } = setup();
    const crew: NightCrew = {
      ...fake.crew,
      scan: async (ctx) => {
        signals.emit("SIGTERM");
        return fake.crew.scan(ctx);
      },
    };
    await drive(runNight(OPTIONS, { ...deps, crew }));
    expect(only(await events(), "process.stopping")).toHaveLength(1);
    expect(fake.pursers).toEqual([]);
  });

  it("rejects a corrupt state file and fills in fields an older file lacks", async () => {
    await mkdir(stateRoot, { recursive: true });
    const path = join(stateRoot, NIGHT_STATE_FILE);
    await writeFile(path, "{ torn");
    await expect(loadNightState(stateRoot)).rejects.toThrow(NightStateError);
    await writeFile(path, JSON.stringify({ night: NIGHT }));
    await expect(loadNightState(stateRoot)).rejects.toThrow(/not a night state/);
    const older: Partial<NightState> = stored({ pass: 4 });
    delete older.slot;
    delete older.heraldPrints;
    await writeFile(path, JSON.stringify(older));
    expect(await loadNightState(stateRoot)).toMatchObject({ pass: 4, slot: 3, heraldPrints: {} });
  });

  it("migrates the old heralded list to fingerprints of no backport PRs", async () => {
    const older: Record<string, unknown> = { ...stored(), heralded: [7, 3, "junk"] };
    delete older.heraldPrints;
    await mkdir(stateRoot, { recursive: true });
    await writeFile(join(stateRoot, NIGHT_STATE_FILE), JSON.stringify(older));
    const state = await loadNightState(stateRoot);
    expect(state?.heraldPrints).toEqual({ "3": "", "7": "" });
    expect(state).not.toHaveProperty("heralded");
  });
});

describe("runPass", NIGHT_SUITE, () => {
  it("advances at most maxCellsPerPass open cells, by fix PR number then config line order", async () => {
    await writeQueue(stateRoot, [fixCell(9, "4.x"), fixCell(9, "5.x"), fixCell(3, "4.x"), fixCell(3, "5.x")]);
    const { fake } = setup();
    const summary = await runPass(passInput(fake, { maxCellsPerPass: 3 }));
    expect(cellCalls(fake)).toEqual(["cell:sw-3-5.x@1", "cell:sw-3-4.x@1", "cell:sw-9-5.x@1"]);
    expect(summary.counts).toMatchObject({ cellsRun: 3, waiting: 3, deferred: 1, cellsAdvanced: 0 });
    // Waiting cells moved nothing: the pass is a heartbeat.
    expect(summary.heartbeat).toBe(true);
  });

  it("orders lines missing from the config after the configured ones, by name", () => {
    const cells = [fixCell(1, "zz"), fixCell(1, "aa"), fixCell(1, "4.x"), fixCell(1, "5.x")];
    expect(orderCells(cells, ["5.x", "4.x"]).map((cell) => cell.line)).toEqual(["5.x", "4.x", "aa", "zz"]);
  });

  it("never touches a cell in a terminal status, from the queue or from its checkpoint", async () => {
    const done = fixCell(3, "5.x");
    await writeQueue(stateRoot, [done, fixCell(3, "4.x", { status: "refused" }), fixCell(4, "5.x")]);
    await new CheckpointStore(stateRoot).save({ cell: { ...done, status: "backported" }, savedAt: START.toISOString() });
    const { fake } = setup({ cell: () => ({ outcome: "registered" }) });
    const summary = await runPass(passInput(fake));
    expect(cellCalls(fake)).toEqual(["cell:sw-4-5.x@1"]);
    expect(summary).toMatchObject({ advanced: 1, heartbeat: false, counts: { cellsAdvanced: 1 } });
  });

  it("logs a cell's error as cell.error and goes on with the next cell", async () => {
    await writeQueue(stateRoot, [fixCell(3, "5.x"), fixCell(3, "4.x")]);
    const { fake } = setup({ cell: (cell) => ({ outcome: cell.line === "5.x" ? "error" : "registered" }) });
    const summary = await runPass(passInput(fake));
    expect(cellCalls(fake)).toEqual(["cell:sw-3-5.x@1", "cell:sw-3-4.x@1"]);
    expect(summary.counts).toMatchObject({ cellErrors: 1, cellsAdvanced: 1 });
    const lines = await events();
    expect(only(lines, "cell.error")).toEqual([expect.objectContaining({ cell: "sw-3-5.x", data: { message: "boom in sw-3-5.x" } })]);
    expect(only(lines, "pass.finished")).toHaveLength(1);
  });

  it("counts new cells from the scan, runs one trace batch per pass, and starts a fix's cells only once its trace is done", async () => {
    const { fake } = setup({ scans: [[fixCell(3, "5.x")]], traceBatches: { 3: 2 } });
    const first = await runPass(passInput(fake));
    expect(fake.calls).toEqual(["scan@1", "trace:3@1:batch"]);
    expect(first.counts).toMatchObject({ newCells: 1, traced: 1 });
    expect(first.advanced).toBe(2);

    const heralded = new Map<number, string>();
    await runPass(passInput(fake, { heralded }));
    expect(fake.calls.slice(2)).toEqual(["scan@2", "trace:3@2:batch", "herald:3", "cell:sw-3-5.x@1"]);
    expect(heralded.size).toBe(0); // the fake hook skips, so it is asked again next pass
  });

  it("records a fix the Herald wrote and does not call it again", async () => {
    await writeQueue(stateRoot, [fixCell(3, "5.x")]);
    const { fake } = setup();
    const herald = vi.fn(async () => "written" as const);
    const heralded = new Map<number, string>();
    const crew = { ...fake.crew, herald };
    const summary = await runPass(passInput(fake, { crew, heralded }));
    await runPass(passInput(fake, { crew, heralded }));
    expect(herald).toHaveBeenCalledTimes(1);
    expect([...heralded]).toEqual([[3, ""]]);
    expect(summary.counts.heralded).toBe(1);
  });

  it("calls the Herald again when the fix's backport PRs change, and counts only what it wrote", async () => {
    await writeQueue(stateRoot, [fixCell(3, "5.x"), fixCell(3, "4.x")]);
    const { fake } = setup();
    const herald = vi.fn(async () => "unchanged" as const);
    const heralded = new Map<number, string>();
    const crew = { ...fake.crew, herald };
    expect((await runPass(passInput(fake, { crew, heralded }))).counts.heralded).toBe(0);
    const url = "https://github.com/acme/patient/pull/100";
    await new CheckpointStore(stateRoot).save({ cell: fixCell(3, "5.x", { pr: { number: 100, url, draft: true } }), savedAt: START.toISOString() });
    await runPass(passInput(fake, { crew, heralded }));
    await runPass(passInput(fake, { crew, heralded }));
    expect(herald).toHaveBeenCalledTimes(2);
    expect(heralded.get(3)).toBe(url);
  });

  it.each([
    ["trace", 1],
    ["herald", 2],
    ["cells", 3],
  ] as const)("stops before the %s step once a stop is asked for", async (_where, after) => {
    await writeQueue(stateRoot, [fixCell(3, "5.x")]);
    const { fake } = setup({ traceBatches: { 3: 1 } });
    let checks = 0;
    const input = passInput(fake);
    const summary = await runPass({ ...input, ctx: { ...input.ctx, shouldStop: () => ++checks >= after } });
    expect(summary).toMatchObject({ stopped: true, heartbeat: false });
    expect(cellCalls(fake)).toEqual([]);
  });

  it("fingerprints a fix by the sorted, distinct URLs of its backport PRs", () => {
    const pr = (n: number) => ({ number: n, url: `https://github.com/acme/patient/pull/${n}`, draft: true as const });
    const cells = [fixCell(3, "5.x", { pr: pr(12) }), fixCell(3, "4.x", { pr: pr(11) }), fixCell(3, "3.x", { pr: pr(12) }), fixCell(3, "2.x")];
    expect(heraldFingerprint(cells)).toBe("https://github.com/acme/patient/pull/11\nhttps://github.com/acme/patient/pull/12");
    expect(heraldFingerprint([])).toBe("");
  });
});

describe("the real Herald behind the hook", NIGHT_SUITE, () => {
  it("writes the draft on the first pass, rewrites it once the cell has its PR, then leaves it alone", async () => {
    useNightTimers();
    await writeQueue(stateRoot, [fixCell(3, "5.x")]);
    const { fake, deps } = setup();
    const url = "https://github.com/acme/patient/pull/100";
    const checkpoints = new CheckpointStore(stateRoot);
    const crew: NightCrew = {
      ...fake.crew,
      herald: createHerald({ config: crewConfig(), repo: { owner: "acme", repo: "patient" }, stateRoot, version: "0.0.0-test" }),
      runCell: async (cell, trace, ctx) => {
        const out = await fake.crew.runCell(cell, trace, ctx);
        const withPr: Cell = { ...out.cell, pr: { number: 100, url, draft: true } };
        await checkpoints.save({ cell: withPr, savedAt: START.toISOString() });
        return { ...out, cell: withPr };
      },
    };
    await drive(runNight(OPTIONS, { ...deps, crew }));

    const lines = await events();
    expect(only(lines, "pass.started")).toHaveLength(3);
    expect(only(lines, "herald.written")).toEqual([
      expect.objectContaining({ pass: 1, agent: "Herald", data: expect.objectContaining({ pr: 3, ranges: 0 }) }),
      expect.objectContaining({ pass: 2, agent: "Herald" }),
    ]);
    const record = JSON.parse(await readFile(join(runsRoot, NIGHT, "advisories", "3.osv.json"), "utf8")) as OsvRecord;
    validateOsvRecord(record);
    expect(record.references).toContainEqual({ type: "FIX", url });
    expect(await readFile(join(runsRoot, NIGHT, "advisories", "3.md"), "utf8")).toContain("Backports: 5.x " + url + ".");
    expect((await loadNightState(stateRoot))?.heraldPrints).toEqual({ "3": url });
  });
});

describe("lock", NIGHT_SUITE, () => {
  const lockPath = (): string => join(stateRoot, NIGHT_LOCK_FILE);

  it("refuses to start while a live process holds state/night.lock", async () => {
    await mkdir(stateRoot, { recursive: true });
    await writeFile(lockPath(), `${process.pid}\n`);
    const { deps } = setup({}, { pid: process.pid + 1 });
    await expect(runNight(OPTIONS, deps)).rejects.toThrow(NightLockError);
    await expect(runOnce({ pr: 3, lines: ["5.x"] }, deps)).rejects.toThrow(/pid \d+/);
    expect(await readFile(lockPath(), "utf8")).toBe(`${process.pid}\n`);
    expect(await events()).toEqual([]);
  });

  it("takes over a stale lock from a dead pid, logs it, and releases the lock at the end", async () => {
    useNightTimers();
    await mkdir(stateRoot, { recursive: true });
    await writeFile(lockPath(), "424242\n");
    const { deps } = setup({}, { isAlive: () => false });
    await drive(runNight(OPTIONS, deps));
    expect(only(await events(), "lock.takeover")).toEqual([expect.objectContaining({ data: { stalePid: 424242, lock: lockPath() } })]);
    expect(await exists(lockPath())).toBe(false);
  });

  it("takes over an unreadable lock, keeps its own, and releases only its own", async () => {
    await mkdir(stateRoot, { recursive: true });
    await writeFile(lockPath(), "garbage");
    const lock = await acquireNightLock(stateRoot, 7, () => true);
    expect(lock.takenOverFrom).toBe(-1);
    const again = await acquireNightLock(stateRoot, 7, () => true);
    expect(again.takenOverFrom).toBeUndefined();
    await writeFile(lockPath(), "8\n");
    await lock.release();
    expect(await readFile(lockPath(), "utf8")).toBe("8\n");
  });

  it("pidIsAlive tells a live pid from a dead one", () => {
    expect(pidIsAlive(process.pid)).toBe(true);
    expect(pidIsAlive(2 ** 22 + 12_345)).toBe(false);
  });
});

describe("signals", NIGHT_SUITE, () => {
  it("on SIGTERM in the middle of a pass lets the step finish its checkpoint, logs process.stopping and resolves", async () => {
    useNightTimers();
    await writeQueue(stateRoot, [fixCell(3, "5.x"), fixCell(3, "4.x")]);
    const signals = new EventEmitter();
    const { fake, deps, exit } = setup(
      {
        cell: () => {
          signals.emit("SIGTERM");
          return { outcome: "registered", ms: 1_000 };
        },
      },
      { signals },
    );
    await expect(drive(runNight(OPTIONS, deps))).resolves.toBeUndefined();

    expect(cellCalls(fake)).toEqual(["cell:sw-3-5.x@1"]);
    expect((await new CheckpointStore(stateRoot).load("sw-3-5.x"))?.cell.status).toBe("backported");
    const lines = await events();
    expect(lines.at(-1)).toMatchObject({ event: "process.stopping", pass: 1, data: { signal: "SIGTERM" } });
    expect(only(lines, "night.end")).toEqual([]);
    expect(await loadNightState(stateRoot)).toMatchObject({ pass: 1, lastPass: { result: "stopped" } });
    expect(await exists(join(stateRoot, NIGHT_LOCK_FILE))).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    expect(signals.listenerCount("SIGTERM") + signals.listenerCount("SIGINT")).toBe(0);
  });

  it("stops while waiting for the next pass", async () => {
    useNightTimers();
    await writeQueue(stateRoot, [fixCell(3, "5.x")]);
    const signals = new EventEmitter();
    const { deps } = setup(
      {
        cell: () => {
          setTimeout(() => signals.emit("SIGINT"), 5 * MIN);
          return { outcome: "waiting" };
        },
      },
      { signals },
    );
    await expect(drive(runNight(OPTIONS, deps))).resolves.toBeUndefined();
    const lines = await events();
    expect(only(lines, "pass.started")).toHaveLength(1);
    expect(minutesOf(lines, "process.stopping")).toEqual([5]);
    expect(lines.at(-1)).toMatchObject({ event: "process.stopping", data: { signal: "SIGINT" } });
  });

  it("exits at once on a second signal", async () => {
    useNightTimers();
    await writeQueue(stateRoot, [fixCell(3, "5.x")]);
    const signals = new EventEmitter();
    const { deps, exit } = setup(
      {
        cell: () => {
          signals.emit("SIGINT");
          signals.emit("SIGTERM");
          return { outcome: "waiting" };
        },
      },
      { signals },
    );
    await drive(runNight(OPTIONS, deps));
    expect(exit).toHaveBeenCalledExactlyOnceWith(143);
  });

  // Windows has no catchable SIGTERM for a child process (kill() terminates it), so this runs on Linux and macOS.
  it.skipIf(process.platform === "win32")(
    "a real SIGTERM in the middle of a pass finishes the step's checkpoint and exits 0 (child process)",
    async () => {
      await writeQueue(stateRoot, [fixCell(3, "5.x")]);
      const child = await spawnUntil("night-sigterm-child.ts", [stateRoot, runsRoot], "IN_STEP");
      const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
      child.kill("SIGTERM");
      expect(await exited).toBe(0);

      expect((await new CheckpointStore(stateRoot).load("sw-3-5.x"))?.cell.status).toBe("backported");
      const night = (await loadNightState(stateRoot))?.night ?? "";
      const lines = await events(night);
      expect(lines.at(-1)).toMatchObject({ event: "process.stopping", data: { signal: "SIGTERM" } });
      expect(await exists(join(stateRoot, NIGHT_LOCK_FILE))).toBe(false);
    },
    60_000,
  );
});

describe("runOnce", NIGHT_SUITE, () => {
  const ONCE = { pr: 3, lines: ["5.x", "4.x"] };

  it("traces to completion, then runs each cell once; 0 when every cell is registered or ended", async () => {
    await writeQueue(stateRoot, [fixCell(3, "4.x"), fixCell(3, "5.x"), fixCell(4, "5.x")]);
    const { fake, deps } = setup({ traceBatches: { 3: 2 }, cell: (cell) => ({ outcome: cell.line === "5.x" ? "registered" : "ended" }) });
    await expect(runOnce(ONCE, deps)).resolves.toBe(ONCE_EXIT.done);
    expect(fake.calls).toEqual(["trace:3@1:complete", "trace:3@2:complete", "herald:3", "cell:sw-3-5.x@1", "cell:sw-3-4.x@1"]);
    expect(only(await onceEvents(), "process.started")[0]).toMatchObject({ pass: 0, data: { command: "once", pr: 3 } });
    expect(await exists(join(stateRoot, NIGHT_LOCK_FILE))).toBe(false);
  });

  it("returns 2 while any cell is still waiting", async () => {
    await writeQueue(stateRoot, [fixCell(3, "5.x"), fixCell(3, "4.x")]);
    const { deps } = setup({ cell: (cell) => ({ outcome: cell.line === "5.x" ? "registered" : "waiting" }) });
    await expect(runOnce(ONCE, deps)).resolves.toBe(ONCE_EXIT.waiting);
  });

  it("returns 1 when a cell fails, after running the others", async () => {
    await writeQueue(stateRoot, [fixCell(3, "5.x"), fixCell(3, "4.x")]);
    const { fake, deps } = setup({ cell: (cell) => ({ outcome: cell.line === "5.x" ? "error" : "registered" }) });
    await expect(runOnce(ONCE, deps)).resolves.toBe(ONCE_EXIT.failed);
    expect(cellCalls(fake)).toHaveLength(2);
    expect(only(await onceEvents(), "cell.error")).toHaveLength(1);
  });

  it("runs only line L with --line, and leaves cells already ended alone", async () => {
    const ended = fixCell(3, "4.x");
    await writeQueue(stateRoot, [fixCell(3, "5.x"), ended]);
    await new CheckpointStore(stateRoot).save({ cell: { ...ended, status: "not_affected" }, savedAt: START.toISOString() });
    const { fake, deps } = setup({ cell: () => ({ outcome: "registered" }) });
    await expect(runOnce({ ...ONCE, line: "5.x" }, deps)).resolves.toBe(0);
    await expect(runOnce({ ...ONCE, line: "4.x" }, deps)).resolves.toBe(0);
    expect(cellCalls(fake)).toEqual(["cell:sw-3-5.x@1"]);
  });

  it("scans when the fix is not queued yet, and returns 1 when it still is not", async () => {
    const err = vi.fn<(text: string) => void>();
    const { fake, deps } = setup({ scans: [[], [fixCell(5, "5.x")]], cell: () => ({ outcome: "registered" }) }, { err });
    await expect(runOnce({ ...ONCE, line: "4.x" }, deps)).resolves.toBe(ONCE_EXIT.failed);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("no queued cell for PR #3 on line 4.x"));
    await expect(runOnce({ ...ONCE, pr: 5 }, deps)).resolves.toBe(0);
    expect(fake.calls).toEqual(["scan@1", "scan@2", "herald:5", "cell:sw-5-5.x@1"]);
  });

  it("returns 2 and logs process.stopping when a signal stops it before the cells", async () => {
    await writeQueue(stateRoot, [fixCell(3, "5.x")]);
    const signals = new EventEmitter();
    const { fake, deps } = setup({ traceBatches: { 3: 3 } }, { signals });
    const crew = {
      ...fake.crew,
      trace: async (...args: Parameters<typeof fake.crew.trace>) => {
        signals.emit("SIGTERM");
        return fake.crew.trace(...args);
      },
    };
    await expect(runOnce(ONCE, { ...deps, crew })).resolves.toBe(ONCE_EXIT.waiting);
    expect(cellCalls(fake)).toEqual([]);
    expect((await onceEvents()).at(-1)).toMatchObject({ event: "process.stopping", data: { signal: "SIGTERM" } });
  });

  it("returns 2 when a signal comes between cells", async () => {
    await writeQueue(stateRoot, [fixCell(3, "5.x"), fixCell(3, "4.x")]);
    const signals = new EventEmitter();
    const { fake, deps } = setup(
      {
        cell: () => {
          signals.emit("SIGTERM");
          return { outcome: "registered" };
        },
      },
      { signals },
    );
    await expect(runOnce(ONCE, deps)).resolves.toBe(ONCE_EXIT.waiting);
    expect(cellCalls(fake)).toEqual(["cell:sw-3-5.x@1"]);
  });
});

describe("admission", NIGHT_SUITE, () => {
  it("does not block when the worker is not admitted: logs WORKER_NOT_ADMITTED once and tells the operator", async () => {
    await writeQueue(stateRoot, [fixCell(3, "5.x")]);
    const err = vi.fn<(text: string) => void>();
    const { deps } = setup({ cell: () => ({ outcome: "registered" }) }, { err });
    const unchecked: NightDeps = { ...deps };
    delete unchecked.admitted; // the default reads state/admission.json, which is absent
    await expect(runOnce({ pr: 3, lines: ["5.x"] }, unchecked)).resolves.toBe(0);
    expect(only(await onceEvents(), "admission.missing")).toEqual([expect.objectContaining({ data: { code: "WORKER_NOT_ADMITTED", detail: WORKER_NOT_ADMITTED_DETAIL } })]);
    expect(err).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`WORKER_NOT_ADMITTED: ${WORKER_NOT_ADMITTED_DETAIL}`));
  });

  it("logs nothing about admission when the worker is admitted", async () => {
    await writeQueue(stateRoot, [fixCell(3, "5.x")]);
    const { deps } = setup({ cell: () => ({ outcome: "registered" }) });
    await runOnce({ pr: 3, lines: ["5.x"] }, deps);
    expect(only(await onceEvents(), "admission.missing")).toEqual([]);
    expect(only(await onceEvents(), "process.started")).toHaveLength(1);
  });
});

describe("systemClock", () => {
  it("sleeps until the time is up, or until the signal aborts", async () => {
    const controller = new AbortController();
    const started = Date.now();
    await systemClock.sleep(5, controller.signal);
    expect(Date.now() - started).toBeGreaterThanOrEqual(4);

    const long = systemClock.sleep(60_000, controller.signal);
    controller.abort();
    await expect(long).resolves.toBeUndefined();
    await expect(systemClock.sleep(60_000, controller.signal)).resolves.toBeUndefined();
    expect(systemClock.now()).toBeInstanceOf(Date);
  });
});
