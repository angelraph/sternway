import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CasesError, benchCellId, loadBenchCases, loadTraceCases, writeCases, type BenchCase } from "../../src/bench/cases.js";
import { latestSummary, minutesBetween, resultsDate } from "../../src/bench/local.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const valid: BenchCase = { id: "b-7343", kind: "hand", split: "report", sourcePr: 7343, sourceMergeSha: SHA, line: "5.x", humanBackportPr: 7378, humanBackportMergeSha: SHA, preBackportSha: SHA };

describe("bench case files", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await makeTempDir("bench-cases");
  });
  afterEach(async () => {
    await removeTempDir(dir);
  });

  it("loads a valid file", async () => {
    await writeCases(join(dir, "cases.json"), [valid, { id: "n-1", kind: "none", split: "dev", sourcePr: 1, sourceMergeSha: "abcdef1", line: "5.x" }], false);
    expect(await loadBenchCases(join(dir, "cases.json"))).toHaveLength(2);
  });

  it.each([
    [[{ ...valid, kind: "maybe" }], "kind"],
    [[{ ...valid, sourceMergeSha: "not-a-sha" }], "must be a hex commit SHA"],
    [[{ ...valid, id: "B_1" }], "id must be lowercase"],
    [[{ ...valid, line: "5.x/evil" }], "line name"],
    [[{ ...valid, extra: true }], "extra"],
    [[valid, valid], 'duplicate id "b-7343"'],
    [{ cases: [] }, "(root)"],
  ])("refuses to run on an invalid file (%#)", async (value, message) => {
    const path = join(dir, "cases.json");
    await writeFile(path, JSON.stringify(value));
    await expect(loadBenchCases(path)).rejects.toThrow(CasesError);
    await expect(loadBenchCases(path)).rejects.toThrow(message);
  });

  it("explains a missing or unparsable file", async () => {
    await expect(loadBenchCases(join(dir, "missing.json"))).rejects.toThrow("does not exist; build it with sternway bench pick first");
    await writeFile(join(dir, "broken.json"), "[");
    await expect(loadTraceCases(join(dir, "broken.json"))).rejects.toThrow("is not valid JSON");
  });

  it("never overwrites an existing file without force", async () => {
    const path = join(dir, "nested", "cases.json");
    await writeCases(path, [valid], false);
    await writeFile(path, "[] // hand-edited\n");
    await expect(writeCases(path, [valid], false)).rejects.toThrow("pass --force to replace it");
    expect(await readFile(path, "utf8")).toBe("[] // hand-edited\n");
    await writeCases(path, [valid], true);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual([valid]);
  });

  it("validates TraceBench cases", async () => {
    const path = join(dir, "trace.json");
    await writeFile(path, JSON.stringify([{ id: "ghsa-1", kind: "advisory", fixPr: 1, fixCommit: SHA, lines: [{ line: "4.x", vulnerableRange: ">=4.0.0 <4.29.1", patchedVersions: null }] }]));
    expect(await loadTraceCases(path)).toHaveLength(1);
    await writeFile(path, JSON.stringify([{ id: "ghsa-1", kind: "advisory", fixPr: 0, fixCommit: SHA, lines: [] }]));
    await expect(loadTraceCases(path)).rejects.toThrow("fixPr");
  });

  it("finds the results date to resume, and the newest summary", async () => {
    const results = join(dir, "results");
    const now = new Date("2026-12-20T05:00:00Z");
    expect(await resultsDate(results, now)).toBe("2026-12-20");
    await mkdir(join(results, "2026-12-18"), { recursive: true });
    await mkdir(join(results, "2026-12-19"), { recursive: true });
    await writeFile(join(results, "2026-12-18.json"), JSON.stringify({ date: "2026-12-18" }));
    expect(await resultsDate(results, now)).toBe("2026-12-19");
    await writeFile(join(results, "2026-12-19.json"), JSON.stringify({ date: "2026-12-19" }));
    expect(await resultsDate(results, now)).toBe("2026-12-20");
    expect(await latestSummary(results)).toEqual({ date: "2026-12-19" });
    expect(await latestSummary(join(dir, "none"))).toBeUndefined();
  });

  it("derives cell ids and minutes", () => {
    expect(benchCellId({ id: "b-7343", sourcePr: 7343 })).toBe("sw-7343-bench_b_7343");
    expect(minutesBetween("2026-12-20T00:00:00Z", new Date("2026-12-20T00:01:30Z"))).toBe(1.5);
    expect(minutesBetween("2026-12-20T00:10:00Z", new Date("2026-12-20T00:00:00Z"))).toBe(0);
  });
});
