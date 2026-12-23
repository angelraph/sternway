import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempDir, removeTempDir } from "../test/helpers/child.js";
import { NIGHT, writeNightFixture } from "../test/fixtures/purser-night.js";
import { benchSummary, traceSummary } from "../src/bench/results.js";
import { scoreCase } from "../src/bench/score.js";
import type { AuditFile, AuditRow } from "../src/audit/audit.js";
import { buildData, latestNight } from "./console-data.js";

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
    expect(JSON.parse(await readFile(output("links"), "utf8"))).toEqual({});
    expect(JSON.parse(await readFile(output("meta"), "utf8"))).toEqual({ sample: false });
  });

  describe("upstream links", () => {
    const good = { url: "https://github.com/fastify/fastify/commit/5c081d4b7237f0eb2db9f1204dc6400e3aa1325e", reason: "GitHub no longer serves PR #7068; this is its fix commit." };
    const write = async (value: unknown) => {
      await mkdir(join(root, "runs"), { recursive: true });
      await writeFile(join(root, "runs/upstream-links.json"), typeof value === "string" ? value : JSON.stringify(value));
    };

    it("treats a missing file as no overrides, over the fixtures too", () => {
      expect(buildData(root).links).toEqual({});
      expect(buildData(root, true).links).toEqual({});
    });

    it("publishes a good file with the data", async () => {
      await write({ 7068: good });
      expect(buildData(root).links).toEqual({ "7068": good });
      expect(JSON.parse(await readFile(output("links"), "utf8"))).toEqual({ "7068": good });
    });

    it.each([
      ["a key that is not digits", { "70a8": good }],
      ["a url outside github.com", { 7068: { ...good, url: "https://example.com/x" } }],
      ["a url that only starts like github.com", { 7068: { ...good, url: "https://github.com.evil.example/x" } }],
      ["a plain http url", { 7068: { ...good, url: "http://github.com/fastify/fastify/pull/1" } }],
      ["an empty reason", { 7068: { ...good, reason: "" } }],
      ["a reason on two lines", { 7068: { ...good, reason: "one\ntwo" } }],
      ["a reason with markup", { 7068: { ...good, reason: "<b>no</b>" } }],
      ["a long reason", { 7068: { ...good, reason: "x".repeat(201) } }],
      ["a missing reason", { 7068: { url: good.url } }],
      ["an unknown field", { 7068: { ...good, note: "extra" } }],
      ["a list", [good]],
      ["text that is not JSON", "{"],
    ])("refuses %s", async (_name, value) => {
      await write(value);
      expect(() => buildData(root)).toThrow("upstream-links.json");
    });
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
      expect(data.audit).toEqual({ dir: "runs/audit-2026-12-21", evidenceFiles: [], ...report, fixes: [{ ...pair, backportRef: "abc1234" }] });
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
      expect(buildData(root).audit).toEqual({ dir: "runs/audit-2026-12-21", evidenceFiles: [], ...written, fixes });
    });

    it("lists the evidence files that exist in the audit folder and in each night, sorted, and nothing else", async () => {
      await audit("2026-12-21", report);
      const folders = [join(root, "runs/audit-2026-12-21/evidence/sw-12-5.x"), join(root, "runs", NIGHT, "evidence/sw-12-5.x"), join(root, "runs", NIGHT, "evidence/sw-12-4.x")];
      for (const folder of folders) await mkdir(folder, { recursive: true });
      await writeFile(join(folders[0] as string, "expose.json"), "{}");
      await writeFile(join(folders[0] as string, "no-test.json"), "{}");
      await writeFile(join(folders[1] as string, "verify.json"), "{}");
      await writeFile(join(folders[2] as string, "expose.json"), JSON.stringify({ cellId: "sw-12-4.x", baseSha: "a".repeat(40), classification: "affected", exitCode: 1 }));
      await writeFile(join(root, "runs/audit-2026-12-21/audit-note.txt"), "not evidence");
      await log({ ...event, data: { pr: 12 } });
      const data = buildData(root);
      expect(data.audit?.evidenceFiles).toEqual(["evidence/sw-12-5.x/expose.json", "evidence/sw-12-5.x/no-test.json"]);
      const night = JSON.parse(await readFile(output(`night-${NIGHT}`), "utf8")) as { evidenceFiles?: string[] };
      expect(night.evidenceFiles).toEqual(["evidence/sw-12-4.x/expose.json", "evidence/sw-12-5.x/verify.json"]);
    });

    it("publishes the upstream of the fixes, and refuses one that is not owner/name", async () => {
      await audit("2026-12-21", { ...report, upstream: "fastify/fastify" });
      expect(buildData(root).audit).toMatchObject({ repo: "acme/patient", upstream: "fastify/fastify" });
      for (const upstream of ["fastify", "https://github.com/fastify/fastify", "a/b/c", ""]) {
        await audit("2026-12-21", { ...report, upstream });
        expect(() => buildData(root), upstream).toThrow("audit.json");
      }
    });

    it("takes the upstream from the FIX link of the night's OSV records when the audit has none", async () => {
      await writeNightFixture(join(root, "runs"), join(root, "state"));
      const advisory = join(root, "runs", NIGHT, "advisories", "7343.osv.json");
      await writeFile(advisory, (await readFile(advisory, "utf8")).replaceAll("acme/patient/pull/7343", "fastify/fastify/pull/7343"));
      await audit("2026-12-21", report);
      const data = buildData(root);
      expect(data.audit?.upstream).toBe("fastify/fastify");
      expect(data.nights[0]?.upstream).toBe("fastify/fastify");
      expect(JSON.parse(await readFile(output(`night-${NIGHT}`), "utf8")).upstream).toBe("fastify/fastify");
      await audit("2026-12-21", { ...report, upstream: "other/repo" });
      expect(buildData(root).audit?.upstream).toBe("other/repo");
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

  it("builds a log with test.setup lines and publishes none of their fields or counts", async () => {
    const setup = { ...event, event: "test.setup", agent: "Tracer", step: "probe", data: { cwd: "/root/secret-run/clone",
      command: "npm install --ignore-scripts", cached: false, ok: true, durationMs: 38490, exitCode: 0, timedOut: false } };
    await log(setup, { ...event, event: "night.start" }, setup);
    const data = buildData(root);
    expect(data.nights[0]).toMatchObject({ date: NIGHT, events: 1 });
    const raw = await readFile(output(`night-${NIGHT}`), "utf8");
    expect(JSON.parse(raw).events).toHaveLength(1);
    expect(raw).not.toMatch(/test\.setup|secret-run|npm install|durationMs|cached/);
  });

  it("shows the Assayer opening a draft pull request with its number and github.com URL", async () => {
    const url = "https://github.com/acme/patient/pull/12";
    await log({ ...event, event: "pr.opened", cell: "sw-7-5.x", agent: "Assayer", step: "verify",
      data: { headSha: "abc1234", number: 12, url, action: "created" } });
    buildData(root);
    expect(JSON.parse(await readFile(output(`night-${NIGHT}`), "utf8")).events).toEqual([
      expect.objectContaining({ event: "pr.opened", agent: "Assayer", data: expect.objectContaining({ number: 12, url }) }),
    ]);
  });

  describe("the featured night", () => {
    async function run(date: string, hours: number) {
      const dir = join(root, "runs", date);
      await mkdir(dir, { recursive: true });
      const startedAt = `${date}T22:00:00.000Z`;
      const endsAt = new Date(Date.parse(startedAt) + hours * 3_600_000).toISOString();
      await writeFile(join(dir, "night.jsonl"), JSON.stringify({ night: date, ts: startedAt, pass: 0, event: "night.start",
        data: { startedAt, endsAt, passEveryMin: 20 } }));
    }

    it("skips a newer short run, and indexes both with the short one marked", async () => {
      await run("2026-12-21", 6);
      await run("2026-12-22", 1);
      expect(latestNight(root)).toBe("2026-12-21");
      expect(buildData(root).nights).toMatchObject([{ date: "2026-12-22", hours: 1, short: true }, { date: "2026-12-21", hours: 6 }]);
      expect(buildData(root).nights[1]).not.toHaveProperty("short");
    });

    it("features the nightHours of the start event when it has one", async () => {
      await run("2026-12-21", 8);
      const dir = join(root, "runs/2026-12-22");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "night.jsonl"), JSON.stringify({ night: "2026-12-22", ts: "2026-12-22T22:00:00Z", pass: 0,
        event: "night.start", data: { nightHours: 2 } }));
      expect(latestNight(root)).toBe("2026-12-21");
    });

    it("features the newest short run when there is no full night", async () => {
      await run("2026-12-21", 2);
      await run("2026-12-22", 1);
      expect(latestNight(root)).toBe("2026-12-22");
    });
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
