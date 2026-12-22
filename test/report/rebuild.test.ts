// `sternway report` rebuilds a night's advisories and morning report from the log and the saved state: no model, no
// GitHub, and night.jsonl stays byte for byte as committed. Links are relative to the report's own folder.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OsvRecord } from "../../src/advisory/osv.js";
import { writeFileAtomic } from "../../src/durability/fsutil.js";
import { rebuildNight } from "../../src/report/rebuild.js";
import { reportLink } from "../../src/report/morning-report.js";
import { traceCheckpointPath, type TraceFixCheckpoint } from "../../src/workflow/trace-fix.js";
import { crewConfig } from "../fixtures/night-crew.js";
import { NIGHT, REPO, nightPaths, writeNightFixture } from "../fixtures/purser-night.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const DISK_SUITE = { timeout: 60_000 };

let root: string;
let runsRoot: string;
let stateRoot: string;
let runDir: string;

beforeEach(async () => {
  root = await makeTempDir("rebuild");
  ({ runsRoot, stateRoot, runDir } = nightPaths(root));
  await writeNightFixture(runsRoot, stateRoot);
  const saved = (pr: number, trace: TraceFixCheckpoint["trace"]): Promise<void> =>
    writeFileAtomic(traceCheckpointPath(stateRoot, pr), JSON.stringify({ pr, done: true, lastDoneStep: "ranges", trace, savedAt: "2026-12-22T00:00:00.000Z" }));
  const ranges = [{ line: "5.x", introduced: "v5.1.0", fixed: "unreleased", confirmed: true }];
  await saved(7343, { pr: 7343, good: "v5.0.0", bad: "f".repeat(40), probes: 11, skips: 0, origin: { sha: "c".repeat(40), pr: 6911, introducedIn: "v5.1.0" }, ranges });
  await saved(7380, { pr: 7380, good: "v5.0.0", bad: "f".repeat(40), probes: 6, skips: 0, origin: "unknown", reason: "more than 3 skips in a row", ranges });
});

afterEach(async () => {
  await removeTempDir(root);
});

const base = () => ({ night: NIGHT, runsRoot, stateRoot, repo: REPO });

async function osv(pr: number): Promise<OsvRecord> {
  return JSON.parse(await readFile(join(runDir, "advisories", `${pr}.osv.json`), "utf8")) as OsvRecord;
}

describe("reportLink", () => {
  it("makes a repository path relative to runs/<night>, and leaves web links and absolute paths alone", () => {
    expect(reportLink("runs/2026-12-21/advisories/6929.osv.json", "2026-12-21")).toBe("advisories/6929.osv.json");
    expect(reportLink("runs/2026-12-21/evidence/sw-7001-4.x/verify.json", "2026-12-21")).toBe("evidence/sw-7001-4.x/verify.json");
    expect(reportLink("runs/audit-2026-12-21/evidence/sw-6929-4.x", "2026-12-21")).toBe("../audit-2026-12-21/evidence/sw-6929-4.x");
    expect(reportLink(String.raw`runs\2026-12-21\evidence\sw-1-5.x`, "2026-12-21")).toBe("evidence/sw-1-5.x");
    expect(reportLink("https://github.com/acme/patient/pull/1", "2026-12-21")).toBe("https://github.com/acme/patient/pull/1");
    expect(reportLink("/abs/path", "2026-12-21")).toBe("/abs/path");
  });
});

describe("sternway report: rebuild a night", DISK_SUITE, () => {
  it("leaves night.jsonl and night-shift.log byte for byte as they were, and writes no event", async () => {
    const before = [await readFile(join(runDir, "night.jsonl")), await readFile(join(runDir, "night-shift.log"))];
    await rebuildNight({ ...base(), config: crewConfig({ upstream: "fastify/fastify" }) });
    await rebuildNight({ ...base(), config: crewConfig({ upstream: "fastify/fastify" }) });
    expect((await readFile(join(runDir, "night.jsonl"))).equals(before[0] as Buffer)).toBe(true);
    expect((await readFile(join(runDir, "night-shift.log"))).equals(before[1] as Buffer)).toBe(true);
  });

  it("links fix and origin PRs on upstream and keeps the draft PRs on the patient repo", async () => {
    const out = await rebuildNight({ ...base(), config: crewConfig({ upstream: "fastify/fastify" }) });
    expect(out.advisories).toEqual({ written: 2, unchanged: 0, skipped: [] });
    const record = await osv(7343);
    expect(record.references.map((ref) => ref.url)).toEqual([
      "https://github.com/fastify/fastify/pull/7343",
      "https://github.com/fastify/fastify/pull/6911",
      "https://github.com/acme/patient/pull/101",
    ]);
    expect(record.details).toContain("Fixed by #7343 (https://github.com/fastify/fastify/pull/7343)");
    expect(record.details).toContain("(#6911, https://github.com/fastify/fastify/pull/6911)");
    expect(await readFile(join(runDir, "advisories", "7343.md"), "utf8")).toContain("(#7343, https://github.com/fastify/fastify/pull/7343)");
    const report = await readFile(out.reportPath, "utf8");
    expect(report).toContain("[#7343](https://github.com/fastify/fastify/pull/7343)");
    expect(report).toContain("[#6911](https://github.com/fastify/fastify/pull/6911)");
    expect(report).toContain("[#101](https://github.com/acme/patient/pull/101)");
    expect(report).not.toContain("https://github.com/acme/patient/pull/7343");
  });

  it("links to the patient repo when the config has no upstream", async () => {
    const out = await rebuildNight({ ...base(), config: crewConfig() });
    expect(await readFile(out.reportPath, "utf8")).toContain("[#7343](https://github.com/acme/patient/pull/7343)");
    expect((await osv(7343)).references[0]?.url).toBe("https://github.com/acme/patient/pull/7343");
  });

  it("writes only file links that resolve from the report's own folder", async () => {
    const out = await rebuildNight({ ...base(), config: crewConfig() });
    const links = [...out.markdown.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1] as string);
    const files = links.filter((link) => !link.includes("://"));
    expect(files).toContain("advisories/7343.osv.json");
    expect(files.some((link) => link.startsWith("runs/"))).toBe(false);
    for (const link of files.filter((item) => item.startsWith("advisories/"))) expect(existsSync(join(runDir, link)), link).toBe(true);
    expect(out.markdown).toContain("(evidence/sw-7287-4.x)");
  });

  it("uses the plain summary: no model call, no comment, no gate read", async () => {
    const out = await rebuildNight({ ...base(), config: crewConfig({ report: { issueNumber: 5 } }) });
    expect(out.markdown).toContain("**Good morning.");
    expect(out.markdown).toContain("Tonight's model cost: **$0.42**");
  });

  it("reports a fix whose trace is not in the state instead of failing", async () => {
    await writeFileAtomic(traceCheckpointPath(stateRoot, 7380), "{ torn");
    await expect(rebuildNight({ ...base(), config: crewConfig() })).rejects.toThrow(/corrupt trace checkpoint/);
    await removeTempDir(join(stateRoot, "fixes", "7380"));
    const out = await rebuildNight({ ...base(), config: crewConfig() });
    expect(out.advisories).toEqual({ written: 0, unchanged: 1, skipped: [7380] });
  });
});
