import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempDir, removeTempDir } from "../test/helpers/child.js";
import { NIGHT, writeNightFixture } from "../test/fixtures/purser-night.js";
import { benchSummary, traceSummary } from "../src/bench/results.js";
import { scoreCase } from "../src/bench/score.js";
import type { AuditFile, AuditRow } from "../src/audit/audit.js";
import { buildData } from "./console-data.js";

let root: string;
const event = { night: NIGHT, ts: "2026-12-21T18:45:00Z", pass: 1, event: "step.done" };
const output = (name: string) => join(root, "console/public/data", `${name}.json`);

beforeEach(async () => { root = await makeTempDir("console"); });
afterEach(async () => { await removeTempDir(root); });

async function log(...rows: unknown[]) {
  const dir = join(root, "runs", NIGHT);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "night.jsonl"), rows.map(row => typeof row === "string" ? row : JSON.stringify(row)).join("\n"));
}

describe("public console data", () => {
  it("only uses sample nights and benchmarks when requested and real nights are absent", async () => {
    const sample = buildData(root, true);
    expect(sample.nights[0]).toMatchObject({ sample: true, resumes: 1 });
    expect(sample.bench).toHaveLength(2);
    expect(sample.meta).toEqual({ sample: true });
    expect(sample.audit).toMatchObject({ dir: "console/fixtures/runs/audit-2026-12-21", repo: "acme/patient" });
    expect(sample.audit?.fixes.map(item => item.status)).toEqual(expect.arrayContaining([
      "backported", "affected-not-backported", "not-affected", "unknown"]));
    await log({ ...event, data: { pr: 45 } });
    expect(buildData(root, true)).toMatchObject({ fixes: [45], bench: [], audit: null, meta: { sample: false } });
  });

  it("writes empty indexes and drops stale night files", async () => {
    buildData(root);
    await writeFile(output("night-old"), "[]");
    buildData(root);
    await expect(readFile(output("night-old"))).rejects.toMatchObject({ code: "ENOENT" });
    for (const name of ["nights", "lines", "fixes", "bench"]) {
      expect(JSON.parse(await readFile(output(name), "utf8"))).toEqual([]);
    }
    expect(JSON.parse(await readFile(output("audit"), "utf8"))).toBeNull();
    expect(JSON.parse(await readFile(output("meta"), "utf8"))).toEqual({ sample: false });
  });

  describe("backport audit", () => {
    const pair = { pr: 12, title: "fix: close socket", mergedAt: "2026-12-01T10:00:00Z", line: "5.x",
      status: "affected-not-backported", evidence: "evidence/12-5.x.json" };
    const report = { generatedAt: "2026-12-21T19:00:00Z", repo: "acme/patient", since: "v5.0.0", lines: ["5.x"], fixes: [pair] };
    async function audit(date: string, value: unknown) {
      const dir = join(root, "runs", `audit-${date}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "audit.json"), JSON.stringify(value));
    }

    it("publishes only the newest audit and drops unknown fields, even over the fixtures", async () => {
      await audit("2026-12-20", { ...report, fixes: [] });
      await audit("2026-12-21", { ...report, token: "secret", fixes: [{ ...pair, stderr: "private", backportRef: "abc1234" }] });
      const data = buildData(root, true);
      expect(data.audit).toEqual({ dir: "runs/audit-2026-12-21", ...report, fixes: [{ ...pair, backportRef: "abc1234" }] });
      expect(await readFile(output("audit"), "utf8")).not.toMatch(/secret|private/);
    });

    it.each(["/etc/passwd", "../night.jsonl", "evidence/../../x", "C:\\evidence.json", "evidence//a.json", "./a.json"])(
      "refuses evidence outside the audit folder: %s", async evidence => {
        await audit("2026-12-21", { ...report, fixes: [{ ...pair, evidence }] });
        expect(() => buildData(root)).toThrow(/audit\.json:1:.*relative path/s);
      });

    it("reads audit.json exactly as sternway audit writes it", async () => {
      // Typed by the writer, so a change to the P15 format breaks this test at compile time.
      const written: AuditFile = {
        generatedAt: new Date("2026-12-21T19:40:12Z").toISOString(), repo: "acme/patient", since: "v5.0.0",
        sinceIso: "2026-11-02T10:00:00.000Z", lines: ["5.x", "4.x"], fixesFrom: "git", notes: ["fixes come from the clone's history"],
        fixes: [
          { pr: 7, title: "fix: a", mergedAt: "2026-12-01T10:00:00+01:00", line: "5.x", status: "affected-not-backported",
            evidence: "evidence/sw-7-5.x/expose.json", reason: "assertion_failed: not ok 1" },
          { pr: 7, title: "fix: a", mergedAt: "2026-12-01T10:00:00+01:00", line: "4.x", status: "backported",
            evidence: "evidence/sw-7-4.x/backport.json", backportRef: "https://github.com/acme/patient/pull/9", backportVia: "pr" },
          { pr: 8, title: "fix: b", mergedAt: "2026-12-02T10:00:00Z", line: "5.x", status: "unknown",
            evidence: "evidence/sw-8-5.x/no-test.json", reason: "NO_TEST_IN_FIX: PR #8 changes no test" },
        ],
      };
      await audit("2026-12-21", written);
      // The Surveyor's reason stays in the audit folder; the console links to the evidence instead.
      const fixes = written.fixes.map((row: AuditRow) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "reason")));
      expect(buildData(root).audit).toEqual({ dir: "runs/audit-2026-12-21", ...written, fixes });
    });

    it("refuses an unknown status", async () => {
      await audit("2026-12-21", { ...report, fixes: [{ ...pair, status: "maybe" }] });
      expect(() => buildData(root)).toThrow("audit.json");
    });
  });

  it("keeps a real crash/resume, refusal and unknown exposure without publishing private payloads", async () => {
    const run = await writeNightFixture(join(root, "runs"), join(root, "state"));
    await run.log({ pass: 21, event: "step.done", cell: "sw-7380-5.x", step: "expose",
      data: { reason: "EXPOSURE_UNKNOWN: compiler failed", stderr: "private output" } });
    await run.log({ pass: 21, event: "step.done", cell: "sw-7343-5.x", step: "register", data: { pr: 101 } });
    const data = buildData(root);
    expect(data.fixes).toEqual([7380, 7343, 7287]);
    expect(data.lines).toEqual(["4.x", "5.x"]);
    expect(data.nights[0]).toMatchObject({ date: NIGHT, resumes: 1 });
    const raw = await readFile(output(`night-${NIGHT}`), "utf8");
    expect(raw).not.toContain("private output");
    expect(JSON.parse(raw).events).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: "pilot.refuse", data: { code: "FEATURE_ABSENT" } }),
      expect.objectContaining({ data: { code: "EXPOSURE_UNKNOWN", exposure: "unknown" } }),
    ]));
  });

  it("indexes scans, trace-only fixes and line health without counting every scanned PR", async () => {
    await log({ ...event, event: "harbormaster.scan", data: { prs: [66], newCells: ["sw-23-release-5"], refused: [24] } },
      { ...event, event: "pass.finished", data: { newCells: 1 } }, { ...event, cell: "sw-13-bench_a_13" },
      { ...event, data: { pr: 43 } }, { ...event, event: "line.health", data: { line: "6.x", status: "OK" } });
    expect(buildData(root)).toMatchObject({ fixes: [43, 24, 23], lines: ["6.x", "release-5"] });
  });

  it.each(["{", "null", "{}", { ...event, night: "2026-01-01" }, { ...event, data: { exposure: "maybe" } }])(
    "names the offending file and physical line for %j", bad => {
      return log(event, bad).then(() => expect(() => buildData(root)).toThrow(/night\.jsonl:2:/));
    });

  it("validates standalone replay logs without creating a fictitious night", async () => {
    const night = `bench-${NIGHT}`;
    const dir = join(root, "runs", night);
    const file = join(dir, "night.jsonl");
    await mkdir(dir, { recursive: true });
    await writeFile(file, JSON.stringify({ ...event, night, event: "bench.case" }));
    expect(buildData(root).nights).toEqual([]);
    await writeFile(file, "malformed");
    expect(() => buildData(root)).toThrow("night.jsonl:1");
  });

  it("includes failures and interrupted cases from both writers, without double counting summaries", async () => {
    const dir = join(root, "bench/results");
    const traceDir = join(root, "tracebench/results");
    const row = scoreCase({ id: "b-72", kind: "hand", split: "report", sourcePr: 72, line: "5.x",
      gate: { status: "not_checked", reason: "off" }, costUsd: 0, minutes: 0, status: "error" });
    await mkdir(join(dir, NIGHT), { recursive: true });
    await mkdir(join(dir, "2026-12-22"));
    await mkdir(traceDir, { recursive: true });
    await writeFile(join(dir, `${NIGHT}.json`), JSON.stringify(benchSummary(NIGHT, [row])));
    for (const date of [NIGHT, "2026-12-22"]) await writeFile(join(dir, date, "b-72.json"), JSON.stringify(row));
    const trace = traceSummary(NIGHT, [{ id: "c-21", kind: "control", fixPr: 21, fixCommit: "abc", status: "not_run", lines: [] }]);
    await writeFile(join(traceDir, `${NIGHT}.json`), JSON.stringify(trace));
    const cases = [{ id: row.id, status: "error", score: row.score }];
    expect(buildData(root).bench).toMatchObject([
      { headline: null, cases }, { track: "bench", cases }, { track: "tracebench", ...trace },
    ]);
    await writeFile(join(dir, NIGHT, "b-72.json"), "{}");
    expect(() => buildData(root)).toThrow("b-72.json");
  });
});
