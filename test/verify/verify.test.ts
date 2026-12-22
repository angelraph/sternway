import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GitHubReadClient, HeadPull } from "../../src/adapters/github.js";
import { createVerifyHandler, headPullsChecker, reportJson } from "../../src/verify/command.js";
import {
  VerifyError,
  checkBench,
  checkDuration,
  checkGates,
  checkIdempotence,
  checkIntegrity,
  checkResume,
  checkUnattended,
  formatDuration,
  journalProblems,
  latestNightDir,
  parseNightLog,
  passInterval,
  verifyNight,
  verifyTable,
  type OnlineResult,
  type VerifyReport,
} from "../../src/verify/verify.js";
import type { JournalEntry } from "../../src/durability/journal.js";
import type { NightLogLine } from "../../src/types.js";
import { CELL, NIGHT, nightEvents, toJsonl, type NightOptions } from "../fixtures/verify-night.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

let root: string;
let counter = 0;

beforeAll(async () => {
  root = await makeTempDir("verify");
});

afterAll(async () => {
  await removeTempDir(root);
});

const offline: OnlineResult = { kind: "not_checked", reason: "test" };

/** Writes runs/<night>/night.jsonl under a fresh folder and returns the night folder. */
async function writeNight(text: string): Promise<string> {
  counter++;
  const dir = join(root, `case-${counter}`, "runs", NIGHT);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "night.jsonl"), text);
  return dir;
}

async function verify(options: NightOptions = {}, extra = ""): Promise<VerifyReport> {
  return verifyNight(await writeNight(toJsonl(nightEvents(options)) + extra));
}

function at(events: readonly NightLogLine[], index: number): NightLogLine {
  const event = events[index];
  if (event === undefined) throw new Error(`no event ${index}`);
  return event;
}

function failed(report: VerifyReport): string[] {
  return report.checks.filter((item) => item.status === "fail").map((item) => item.id);
}

function pulls(entries: Record<string, HeadPull[]>): OnlineResult {
  return { kind: "checked", pulls: new Map(Object.entries(entries)) };
}

function pull(number: number, rest: Partial<HeadPull> = {}): HeadPull {
  return { number, draft: true, merged: false, url: `https://github.com/acme/app/pull/${number}`, ...rest };
}

describe("verifyNight on fixtures", () => {
  it("passes a good night: six required checks", async () => {
    const report = await verify();
    expect(failed(report)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.night).toBe(NIGHT);
    expect(report.checks.filter((item) => item.required)).toHaveLength(6);
    expect(report.online).toEqual({ kind: "not_checked", reason: "no GitHub access configured (set PATIENT_REPO)" });
    expect(verifyTable(report)).toContain("PASS: 6 of 6 required checks passed");
  });

  it("fails duration on a 5 h 50 m night", async () => {
    const report = await verify({ endMin: 350 });
    expect(failed(report)).toEqual(["duration"]);
    expect(report.ok).toBe(false);
    expect(report.checks[0]?.detail).toContain("5 h 50 m apart");
  });

  it("fails resume when the cell resumed at the wrong step", async () => {
    const report = await verify({ resumeStep: "verify" });
    expect(failed(report)).toEqual(["resume"]);
    expect(report.checks.find((item) => item.id === "resume")?.detail).toContain("resumed at verify, but the step in flight was resolve");
  });

  it("fails idempotence on two PRs for one cell id", async () => {
    const report = await verify({ secondPr: true });
    expect(failed(report)).toEqual(["idempotence"]);
    expect(report.checks.find((item) => item.id === "idempotence")?.detail).toContain(`${CELL} has 2 PRs in the log: #501, #502`);
  });

  it("fails gates on a PR marked ready before its gate OK", async () => {
    const report = await verify({ readyBeforeGate: true });
    expect(failed(report)).toEqual(["gates"]);
  });

  it("fails integrity on a torn log line", async () => {
    const report = await verify({}, '{"ts":"2026-12-21T04:40:00.000Z","night":"2026');
    expect(failed(report)).toEqual(["integrity"]);
    expect(verifyTable(report)).toContain("FAIL: 5 of 6 required checks passed");
  });

  it("reads the snapshot's pass interval and journal, and the bench results", async () => {
    const dir = await writeNight(toJsonl(nightEvents()));
    await mkdir(join(dir, "state"), { recursive: true });
    await writeFile(join(dir, "state", "night.json"), JSON.stringify({ passEveryMin: 5 }));
    const entry = { ts: "2026-12-20T22:05:00.000Z", key: "k", kind: "push" };
    await writeFile(join(dir, "state", "journal.jsonl"), [{ ...entry, phase: "intent" }, { ...entry, phase: "done" }].map((value) => JSON.stringify(value)).join("\n") + "\n");
    const bench = join(dir, "..", "..", "bench");
    await mkdir(bench, { recursive: true });
    await writeFile(join(bench, "RESULTS.md"), "# results\n");
    const report = await verifyNight(dir);
    // 5 min x 3 = 15 min: the 16 min gap before the first heartbeat is now too long
    expect(failed(report)).toEqual(["duration"]);
    expect(report.checks.find((item) => item.id === "resume")?.detail).toContain("journal: 2 entries");
    expect(report.checks.find((item) => item.id === "bench")?.detail).toContain("RESULTS.md");
  });

  it("throws VerifyError without a log", async () => {
    await expect(verifyNight(join(root, "nowhere"))).rejects.toBeInstanceOf(VerifyError);
  });

  it("reads GitHub through the checker and reports a failed read as not checked", async () => {
    const dir = await writeNight(toJsonl(nightEvents()));
    const good = await verifyNight(dir, { online: async () => pulls({ [CELL]: [pull(501)] }) });
    expect(good.ok).toBe(true);
    expect(good.checks.find((item) => item.id === "idempotence")?.detail).toContain("checked online on GitHub");
    const down = await verifyNight(dir, { online: () => Promise.reject(new Error("rate limited")) });
    expect(down.online).toEqual({ kind: "not_checked", reason: "rate limited" });
  });
});

describe("the checks one by one", () => {
  it("duration: too few events, no interval, a long gap", () => {
    expect(checkDuration([], 20).problems).toEqual(["the log has fewer than two events"]);
    const events = nightEvents({ noHeartbeats: true });
    expect(checkDuration(events, undefined).problems).toContain("no pass interval: night.start carries no passEveryMin and the snapshot has no night.json");
    expect(checkDuration(events, 20).problems.join()).toMatch(/no event for 5 h 51 m/);
    expect(passInterval(events)).toBe(20);
    expect(formatDuration(6 * 3_600_000 + 35 * 60_000)).toBe("6 h 35 m");
  });

  it("unattended: a manual source, an interactive flag, a hand-run command, no start", () => {
    const [start, ...rest] = nightEvents();
    if (start === undefined) throw new Error("no events");
    const manual = { ...start, event: "pass.started" as const, data: { source: "Manual" } };
    const interactive = { ...start, event: "pass.started" as const, data: { interactive: true } };
    const once = { ...start, data: { command: "once" } };
    expect(checkUnattended([start, manual, interactive, once, ...rest]).problems).toHaveLength(3);
    expect(checkUnattended(rest.filter((event) => event.event !== "process.started")).problems).toEqual(["no process.started event"]);
  });

  it("resume: a crash marker with no resume, another Tirion session, a step re-run, a resume missing", () => {
    const events = nightEvents();
    const crashed: NightLogLine = { ts: at(events, 10).ts, night: NIGHT, pass: 1, event: "process.crashed" };
    const crashOnly = [...events.slice(0, 11), crashed];
    expect(checkResume(crashOnly, undefined).problems.join()).toContain("no process.resumed after it");
    expect(checkResume(nightEvents({ resumedSession: "ses-2" }), undefined).problems.join()).toContain("Tirion session ses-2, not ses-1");
    const noResume = events.filter((event) => event.event !== "process.resumed");
    expect(checkResume(noResume, undefined).problems.join()).toContain("started resolve again without process.resumed");
    const again = [...events, { ...at(events, 5), ts: "2026-12-21T05:00:00.000Z" }];
    expect(checkResume(again, undefined).problems.join()).toContain("ran expose again after it had finished");
  });

  describe("resume: only a cell in flight at the kill must resume", () => {
    const KILL = [at(nightEvents(), 0)];
    const cellEvent = (min: number, event: string, rest: Partial<NightLogLine> = {}): NightLogLine => ({
      ts: new Date(Date.parse("2026-12-21T01:00:00.000Z") + min * 60_000).toISOString(),
      night: NIGHT,
      pass: 1,
      event: event as NightLogLine["event"],
      cell: CELL,
      ...rest,
    });
    const stepEvent = (min: number, name: string, phase: "start" | "done", data: Record<string, unknown> = {}): NightLogLine =>
      cellEvent(min, `step.${phase}`, { step: name, data: { workflow: "backport-cell", ...data } });
    const started = (min: number): NightLogLine[] => {
      const ts = cellEvent(min, "x").ts;
      return [
        { ts, night: NIGHT, pass: 2, event: "process.started", data: { pid: 9, command: "night" } },
        { ts, night: NIGHT, pass: 2, event: "process.resumed", data: { night: NIGHT, pass: 2 } },
      ];
    };
    const run = (...events: NightLogLine[]): string[] => checkResume([...KILL, ...events], undefined).problems;

    it("passes a cell whose last run ended in cell.error before the kill", () => {
      expect(
        run(stepEvent(1, "pick", "start"), cellEvent(2, "cell.error", { data: { message: "boom" } }), ...started(10), stepEvent(11, "pick", "start")),
      ).toEqual([]);
    });

    it("passes a cell whose last run ended with a refusal or an end step before the kill", () => {
      const ended = [stepEvent(1, "pick", "start"), stepEvent(2, "pick", "done", { next: "end" })];
      expect(run(...ended, ...started(10), stepEvent(11, "pick", "start"))).toEqual([]);
      const refused = [stepEvent(1, "pick", "start"), cellEvent(2, "pilot.refuse", { agent: "Pilot", step: "pick" })];
      expect(run(...refused, ...started(10), stepEvent(11, "pick", "start"))).toEqual([]);
    });

    it("fails a cell killed in the middle of a step that starts again without process.resumed", () => {
      const problems = run(stepEvent(1, "pick", "start"), ...started(10), stepEvent(11, "pick", "start"));
      expect(problems.join()).toContain(`${CELL} started pick again without process.resumed`);
    });

    it("passes a cell killed mid-step that resumes from the same step", () => {
      const resumed = cellEvent(10.5, "process.resumed", { data: { cell: CELL, fromStep: "pick" } });
      expect(run(stepEvent(1, "pick", "start"), ...started(10), resumed, stepEvent(11, "pick", "start"))).toEqual([]);
    });

    it("fails a finished step that runs again after a resume", () => {
      const resumed = cellEvent(10.5, "process.resumed", { data: { cell: CELL, fromStep: "resolve" } });
      const events = [
        stepEvent(1, "expose", "start"),
        stepEvent(2, "expose", "done", { next: "continue" }),
        stepEvent(3, "resolve", "start"),
        ...started(10),
        resumed,
        stepEvent(11, "expose", "start"),
      ];
      expect(run(...events).join()).toContain(`${CELL} ran expose again after it had finished`);
    });
  });

  it("journal: a side effect started again after it was done", () => {
    const base = { ts: "2026-12-20T22:00:00.000Z", key: "pr:sw-1", kind: "pr" };
    const entries = [{ ...base, phase: "intent" }, { ...base, phase: "done" }, { ...base, phase: "intent" }] as JournalEntry[];
    expect(journalProblems(entries)).toEqual(["journal: pr:sw-1 (pr) started again at 2026-12-20T22:00:00.000Z after it was done"]);
  });

  it("idempotence online: no PR, a different number, one PR number for two cells", () => {
    const events = nightEvents();
    expect(checkIdempotence(events, pulls({ [CELL]: [] })).problems).toEqual([`GitHub has 0 PRs with head sternway/${CELL}`]);
    expect(checkIdempotence(events, pulls({ [CELL]: [pull(777)] })).problems.join()).toContain("is #777, the log says #501");
    const other: NightLogLine = { ...at(events, events.findIndex((event) => event.event === "step.pr")), cell: "sw-101-5.x" };
    expect(checkIdempotence([...events, other], offline).problems).toContain("PR #501 is logged for sw-101-4.x and sw-101-5.x");
  });

  it("gates: a merge in the log, a merged or ready PR on GitHub", () => {
    const events = nightEvents();
    const merge: NightLogLine = { ...at(events, 3), event: "step.merged" };
    expect(checkGates([...events, merge], offline).problems.join()).toContain("a merge (step.merged)");
    expect(checkGates(events, pulls({ [CELL]: [pull(501, { merged: true })] })).problems).toEqual([`GitHub: PR #501 (${CELL}) was merged`]);
    expect(checkGates(events, pulls({ other: [pull(9, { draft: false })] })).problems.join()).toContain("out of draft without a SonarQube gate OK");
  });

  it("integrity: a foreign line, an empty log, events out of order", () => {
    expect(parseNightLog('{"hello":1}\n').problems).toEqual(["line 1: not a night log line (needs ts, night, pass and event)"]);
    expect(checkIntegrity(parseNightLog("")).problems).toEqual(["night.jsonl has no events"]);
    const [a, b] = nightEvents();
    if (a === undefined || b === undefined) throw new Error("no events");
    const late = { ...a, ts: "2026-12-21T00:00:00.000Z" };
    expect(checkIntegrity(parseNightLog(toJsonl([late, b]))).problems.join()).toContain("line 2:");
  });

  it("bench: information only", async () => {
    const item = await checkBench(join(root, "no-bench"));
    expect(item).toMatchObject({ required: false, status: "info" });
  });
});

describe("latestNightDir", () => {
  it("picks the newest dated folder with a night.jsonl", async () => {
    const runs = join(root, "latest", "runs");
    for (const name of ["2026-12-01", "2026-12-09", "2026-12-10", "audit-2026-12-11"]) await mkdir(join(runs, name), { recursive: true });
    await writeFile(join(runs, "2026-12-01", "night.jsonl"), "");
    await writeFile(join(runs, "2026-12-09", "night.jsonl"), "");
    expect(await latestNightDir(runs)).toBe(join(runs, "2026-12-09"));
    await expect(latestNightDir(join(root, "latest", "none"))).rejects.toThrow(/no .* folder/);
    await expect(latestNightDir(join(runs, "2026-12-10"))).rejects.toThrow(/no night with a night.jsonl/);
  });
});

describe("sternway verify (handler)", () => {
  function io() {
    return { out: vi.fn<(text: string) => void>(), err: vi.fn<(text: string) => void>() };
  }

  it("prints the table and exits 0 on a good night, 1 on a broken one", async () => {
    const good = await writeNight(toJsonl(nightEvents()));
    const bad = await writeNight(toJsonl(nightEvents({ endMin: 350 })));
    const out = io();
    const handler = createVerifyHandler({ io: out, env: {} });
    expect(await handler({ kind: "verify", dir: good })).toBe(0);
    expect(out.out.mock.calls[0]?.[0]).toContain("| 1 | Duration");
    expect(await handler({ kind: "verify", dir: bad })).toBe(1);
  });

  it("finds the newest night, prints JSON and reads GitHub by head branch", async () => {
    const dir = await writeNight(toJsonl(nightEvents()));
    const heads: string[] = [];
    const readClient = {
      pulls: {
        list: async (params: { head?: string; page?: number }) => {
          heads.push(params.head ?? "");
          const data = (params.page ?? 1) === 1 ? [{ number: 501, draft: true, merged_at: null, html_url: "https://github.com/acme/app/pull/501" }] : [];
          return { data };
        },
      },
    } as unknown as GitHubReadClient;
    const out = io();
    const code = await createVerifyHandler({ io: out, env: { PATIENT_REPO: "acme/app" }, runsRoot: join(dir, ".."), readClient })({ kind: "verify", json: true });
    expect(code).toBe(0);
    expect(heads[0]).toBe(`acme:sternway/${CELL}`);
    const json = JSON.parse(out.out.mock.calls[0]?.[0] ?? "{}") as { ok: boolean; online: { kind: string; pulls: Record<string, HeadPull[]> } };
    expect(json.ok).toBe(true);
    expect(json.online.pulls[CELL]?.[0]?.number).toBe(501);
  });

  it("exits 1 with the reason when there is no log, or on a wrong command", async () => {
    const out = io();
    const handler = createVerifyHandler({ io: out, env: {} });
    expect(await handler({ kind: "verify", dir: join(root, "missing") })).toBe(1);
    expect(await handler({ kind: "admit" })).toBe(1);
    expect(out.err.mock.calls.map((call) => call[0]).join("")).toContain("no night.jsonl");
  });

  it("serialises an offline report as is", () => {
    const report: VerifyReport = { dir: "d", ok: true, checks: [], online: offline };
    expect(JSON.parse(reportJson(report)).online).toEqual(offline);
    expect(headPullsChecker({ listPullsByHead: async () => [] }, { owner: "a", repo: "b" })).toBeTypeOf("function");
  });
});
