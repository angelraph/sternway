import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunLog, formatIst, nightOf } from "../../src/durability/runlog.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

let root: string;

beforeEach(async () => {
  root = await makeTempDir("runs");
});

afterEach(async () => {
  await removeTempDir(root);
});

describe("nightOf", () => {
  it.each([
    ["evening IST belongs to that day", "2026-12-21T15:30:00.000Z", "2026-12-21"], // 21:00 IST on the 21st
    ["just before midnight IST", "2026-12-21T18:29:59.999Z", "2026-12-21"], // 23:59 IST
    ["after midnight IST maps to the previous evening", "2026-12-21T21:42:07.118Z", "2026-12-21"], // 03:12 IST on the 22nd
    ["morning IST still belongs to the night", "2026-12-22T06:29:00.000Z", "2026-12-21"], // 11:59 IST
    ["noon IST starts the next night", "2026-12-22T06:30:00.000Z", "2026-12-22"], // 12:00 IST
  ])("%s", (_label, ts, night) => {
    expect(nightOf(new Date(ts))).toBe(night);
  });
});

describe("formatIst", () => {
  it("prints ISO 8601 with the +05:30 offset", () => {
    expect(formatIst(new Date("2026-12-21T21:42:07.118Z"))).toBe("2026-12-22T03:12:07.118+05:30");
  });
});

describe("RunLog", () => {
  it("keeps a run that crosses midnight in the folder of the night it started", async () => {
    let now = new Date("2026-12-21T18:00:00.000Z"); // 23:30 IST
    const log = new RunLog(root, { now: () => now });
    await log.processStarted(0);
    now = new Date("2026-12-21T21:42:07.118Z"); // 03:12 IST next day
    await log.passHeartbeat(7);
    expect(log.night).toBe("2026-12-21");
    expect(log.dir).toBe(join(root, "2026-12-21"));
    const lines = (await readFile(log.jsonlPath, "utf8")).trim().split("\n");
    expect(lines.map((line) => JSON.parse(line).night)).toEqual(["2026-12-21", "2026-12-21"]);
  });

  it("writes every system event to night.jsonl and night-shift.log", async () => {
    const now = new Date("2026-12-21T21:42:07.118Z");
    const log = new RunLog(root, { night: "2026-12-21", now: () => now });
    await log.processStarted(0, { pid: 1 });
    await log.processResumed(3, { cell: "sw-7343-5.x", fromStep: "resolve" });
    await log.passStarted(3);
    await log.passHeartbeat(3);
    await log.passFinished(3, { cells: 2 });
    await log.log({ event: "step.done", pass: 3, cell: "sw-7343-5.x", agent: "Wright", step: "resolve", data: { exit: 0 } });

    const events = (await readFile(log.jsonlPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events.map((event) => event.event)).toEqual([
      "process.started",
      "process.resumed",
      "pass.started",
      "pass.heartbeat",
      "pass.finished",
      "step.done",
    ]);
    expect(events[1]).toEqual({
      ts: "2026-12-21T21:42:07.118Z",
      night: "2026-12-21",
      event: "process.resumed",
      pass: 3,
      cell: "sw-7343-5.x",
      data: { cell: "sw-7343-5.x", fromStep: "resolve" },
    });
    expect(events[3]).not.toHaveProperty("data");

    const human = (await readFile(log.humanPath, "utf8")).trim().split("\n");
    expect(human).toHaveLength(6);
    expect(human[0]).toBe('2026-12-22T03:12:07.118+05:30  system  process.started {"pid":1}');
    expect(human[3]).toBe("2026-12-22T03:12:07.118+05:30  system  pass.heartbeat");
    expect(human[5]).toBe('2026-12-22T03:12:07.118+05:30  Wright  sw-7343-5.x resolve step.done {"exit":0}');
  });

  it("defaults to the real clock", () => {
    expect(new RunLog(root).night).toBe(nightOf(new Date()));
  });
});
