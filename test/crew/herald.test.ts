import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CommitPull } from "../../src/adapters/github.js";
import { OsvValidationError, bareVersion, buildOsvRecord, formatOsvJson, osvSummary, validateOsvRecord, type OsvInput, type OsvRecord } from "../../src/advisory/osv.js";
import { advisoryPaths, advisoryRelativePath } from "../../src/advisory/paths.js";
import { DRAFT_NOTE, heraldSummary, runHerald, type HeraldDeps } from "../../src/crew/herald.js";
import { parseJsonLines } from "../../src/durability/fsutil.js";
import { RunLog } from "../../src/durability/runlog.js";
import type { Cell, NightLogLine, Trace } from "../../src/types.js";
import { runTraceFix } from "../../src/workflow/trace-fix.js";
import { makeCell } from "../fixtures/cell.js";
import { BUG_COMMIT, createTraceRepo, traceConfig, traceFix, type TraceRepo } from "../fixtures/trace-repo.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const NIGHT = "2026-12-19";
const REPO = { owner: "acme", repo: "patient" };
const AT = "2026-12-19T22:00:00.000Z";
const ORIGIN_SHA = "2".repeat(40);
const CONFIG = { lines: ["5.x", "4.x"], package: { ecosystem: "npm" as const, name: "patient" } };

let root: string;

beforeAll(async () => {
  root = await makeTempDir("herald");
});

afterAll(async () => {
  await removeTempDir(root);
});

function cellOn(line: string, overrides: Partial<Cell> = {}): Cell {
  return makeCell({ id: `sw-7343-${line}`, line, status: "running", exposure: "affected", evidenceDir: join("runs", NIGHT, "evidence", `sw-7343-${line}`), ...overrides });
}

function knownTrace(overrides: Partial<Trace> = {}): Trace {
  return {
    pr: 7343,
    good: "v5.0.0",
    bad: "3".repeat(40),
    probes: 6,
    skips: 1,
    origin: { sha: ORIGIN_SHA, pr: 17, title: "perf: faster headers", introducedIn: "v5.1.0" },
    ranges: [{ line: "5.x", introduced: "v5.1.0", fixed: "unreleased", confirmed: true }],
    ...overrides,
  };
}

function osvInput(overrides: Partial<OsvInput> = {}): OsvInput {
  const cells = [cellOn("5.x"), cellOn("4.x")];
  return { fix: cells[0]?.fix ?? makeCell().fix, trace: knownTrace(), cells, config: CONFIG, repo: REPO, timestamp: AT, sternwayVersion: "0.1.0", ...overrides };
}

function built(overrides: Partial<OsvInput> = {}): OsvRecord {
  const record = buildOsvRecord(osvInput(overrides));
  validateOsvRecord(record);
  return record;
}

describe("buildOsvRecord", () => {
  it("builds a valid record: id, timestamps, summary, one SEMVER range per affected line, bare versions", () => {
    const record = built({ published: "2026-12-18T22:00:00.000Z" });
    expect(record).toMatchObject({ schema_version: "1.6.0", id: "STERNWAY-patient-7343", modified: AT, published: "2026-12-18T22:00:00.000Z", summary: "fix: reject bad header" });
    expect(record.affected).toEqual([
      { package: { ecosystem: "npm", name: "patient" }, ranges: [{ type: "SEMVER", events: [{ introduced: "5.1.0" }], database_specific: { line: "5.x", confirmed: true, unreleased: true } }] },
    ]);
    expect(record.references).toEqual([
      { type: "FIX", url: "https://github.com/acme/patient/pull/7343" },
      { type: "WEB", url: "https://github.com/acme/patient/pull/17" },
    ]);
    const facts = record.database_specific.sternway;
    expect(facts).toMatchObject({ version: "0.1.0", affectedVersions: "known", unreleased: ["5.x"], confirmed: true, bisect: { good: "v5.0.0", probes: 6, skips: 1 } });
    expect(facts.lines["5.x"]?.evidence).toEqual([join("runs", NIGHT, "evidence", "sw-7343-5.x", "expose.json")]);
    expect(facts.lines["4.x"]).toMatchObject({ verdict: "origin_not_on_line", exposure: "affected" });
    expect(record.details).toContain("Introduced by `" + ORIGIN_SHA + "` (#17, perf: faster headers, https://github.com/acme/patient/pull/17), first released in v5.1.0.");
    expect(record.details).toContain("between `v5.0.0` (good) and `" + "3".repeat(40) + "` (bad) in 6 probes, 1 skipped.");
    expect(record.details).toContain("- `5.x`: red (affected). Introduced in v5.1.0, fix not yet released. Range confirmed");
  });

  it("handles an unconfirmed range, a not_affected line, an unreleased line, a released fix and a leading v", () => {
    const lines = ["5.x", "4.x", "3.x", "2.x", "1.x"];
    const trace = knownTrace({
      ranges: [
        { line: "5.x", introduced: "v5.1.0", fixed: "unreleased", confirmed: true },
        { line: "4.x", introduced: "v4.9.0", fixed: "v4.9.3", confirmed: true },
        { line: "3.x", introduced: "v3.2.0", fixed: "unreleased", confirmed: false },
        { line: "2.x", introduced: "v2.0.0", fixed: "unreleased", confirmed: true },
        { line: "1.x", introduced: "release-1", fixed: "unreleased", confirmed: true },
      ],
    });
    const cells = lines.map((line) => cellOn(line, line === "2.x" ? { exposure: "not_affected", status: "not_affected" } : {}));
    const record = built({ trace, cells, config: { ...CONFIG, lines } });
    expect(record.affected[0]?.ranges?.map((range) => [range.database_specific.line, range.events])).toEqual([
      ["5.x", [{ introduced: "5.1.0" }]],
      ["4.x", [{ introduced: "4.9.0" }, { fixed: "4.9.3" }]],
    ]);
    const facts = record.database_specific.sternway;
    expect(facts.unreleased).toEqual(["5.x"]);
    expect(facts.confirmed).toBe(false);
    expect(facts.lines["3.x"]).toMatchObject({ verdict: "unconfirmed", range: { introduced: "v3.2.0", confirmed: false }, unreleased: true });
    expect(facts.lines["2.x"]).toMatchObject({ verdict: "not_affected", exposure: "not_affected" });
    expect(facts.lines["1.x"]).toMatchObject({ verdict: "unknown", note: "tag release-1 is not a semver version" });
    expect(record.details).toContain("- `3.x`: red (affected). Range unconfirmed (introduced v3.2.0 per tags, but the line's newest tag did not fail the test); not listed as affected.");
    expect(record.details).toContain("- `2.x`: green (not affected). Not affected: the fix's test passes on the line.");
    expect(record.details).toContain("Introduced in v4.9.0, fixed in v4.9.3.");
    expect(record.details).toContain("- `1.x`: red (affected). Affected versions unknown: tag release-1 is not a semver version.");
    expect(JSON.stringify(record.affected)).not.toMatch(/"v\d/);
  });

  it("keeps an unknown origin honest: valid, no ranges at all, and says why", () => {
    const trace: Trace = { pr: 7343, probes: 4, skips: 4, origin: "unknown", reason: "TOO_MANY_SKIPS", ranges: [] };
    const record = built({ trace, cells: [cellOn("5.x", { exposure: "unknown" })] });
    expect(record.affected).toEqual([{ package: { ecosystem: "npm", name: "patient" } }]);
    expect(record.references).toEqual([{ type: "FIX", url: "https://github.com/acme/patient/pull/7343" }]);
    expect(record.details).toContain("The commit that introduced the bug is unknown: TOO_MANY_SKIPS.");
    expect(record.details).toContain("Affected versions unknown.");
    expect(record.details).toContain("- `5.x`: unknown (the test could not run). Affected versions unknown: the origin is unknown.");
    expect(record.details).toContain("- `4.x`: exposure not measured yet.");
    expect(record.database_specific.sternway).toMatchObject({ origin: { unknown: true, reason: "TOO_MANY_SKIPS" }, affectedVersions: "unknown", confirmed: false, unreleased: [] });
    expect(record.database_specific.sternway.bisect).toEqual({ probes: 4, skips: 4 });
  });

  it("says affected versions unknown when the origin is known but no range is confirmed", () => {
    const trace = knownTrace({ origin: { sha: ORIGIN_SHA }, ranges: [{ line: "5.x", introduced: "v5.1.0", fixed: "unreleased", confirmed: false }] });
    const record = built({ trace });
    expect(record.affected[0]).not.toHaveProperty("ranges");
    expect(record.details).toContain("Introduced by `" + ORIGIN_SHA + "`, in no release yet.");
    expect(record.details).toContain("Affected versions unknown: no supported line has a confirmed introduced version.");
  });

  it("lists each known backport draft PR once as a FIX reference, and cites the verify evidence", () => {
    const pr = (n: number) => ({ number: n, url: `https://github.com/acme/patient/pull/${n}`, draft: true as const });
    const verify = { headSha: "1".repeat(40), redBefore: true, greenAfter: true, suitePassed: true, evidencePath: "runs/x/verify.json" };
    const record = built({ cells: [cellOn("5.x", { pr: pr(101), verify }), cellOn("4.x", { pr: pr(102) })] });
    expect(record.references.slice(2)).toEqual([
      { type: "FIX", url: "https://github.com/acme/patient/pull/101" },
      { type: "FIX", url: "https://github.com/acme/patient/pull/102" },
    ]);
    expect(record.database_specific.sternway.lines["5.x"]).toMatchObject({ backport: pr(101).url, evidence: [expect.stringContaining("expose.json"), "runs/x/verify.json"] });
  });

  it("trims the summary to 120 characters and strips only a leading v", () => {
    expect(osvSummary("  fix: x  ")).toBe("fix: x");
    const long = osvSummary("fix: " + "y".repeat(200));
    expect(long).toHaveLength(120);
    expect(long.endsWith("…")).toBe(true);
    expect(bareVersion("v1.2.3")).toBe("1.2.3");
    expect(bareVersion("1.2.3-rc.1+build.5")).toBe("1.2.3-rc.1+build.5");
    expect(bareVersion("vv1.2.3")).toBeUndefined();
    expect(bareVersion("1.2")).toBeUndefined();
  });

  it("writes JSON with sorted keys at every level and a 2-space indent", () => {
    const text = formatOsvJson(built());
    expect(text.startsWith('{\n  "affected": [')).toBe(true);
    expect(text.endsWith("}\n")).toBe(true);
    const keys = Object.keys(JSON.parse(text) as object);
    expect(keys).toEqual([...keys].sort((a, b) => (a < b ? -1 : 1)));
  });
});

describe("validateOsvRecord", () => {
  it("throws with ajv's errors for a broken record", () => {
    const record = built();
    const broken = { ...record, id: "NOPE-1", modified: "yesterday", references: [{ type: "BLOG", url: "x" }], extra: true };
    let error: unknown;
    try {
      validateOsvRecord(broken);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(OsvValidationError);
    const paths = (error as OsvValidationError).errors.map((item) => item.instancePath);
    expect(paths).toEqual(expect.arrayContaining(["/id", "/modified", "/references/0/type", "/references/0/url"]));
    expect((error as Error).message).toMatch(/^invalid OSV record: /);
    expect(() => validateOsvRecord({ ...record, affected: [{ package: { ecosystem: "npm", name: "p" }, ranges: [{ type: "SEMVER", events: [{ fixed: "1.0.0" }] }] }] })).toThrow(/introduced|contain/);
  });
});

describe("runHerald", () => {
  function deps(name: string, extra: Partial<HeraldDeps> = {}): HeraldDeps {
    return { config: CONFIG, repo: REPO, stateRoot: join(root, name, "state"), runLog: new RunLog(join(root, name, "runs"), { night: NIGHT }), now: () => new Date(AT), ...extra };
  }

  async function events(name: string): Promise<NightLogLine[]> {
    return parseJsonLines(await readFile(join(root, name, "runs", NIGHT, "night.jsonl"), "utf8")) as NightLogLine[];
  }

  it("writes the .osv.json and the five-line .md, then writes nothing for the same input; a new PR rewrites it", async () => {
    const cells = [cellOn("5.x"), cellOn("4.x")];
    const input = { fix: cells[0]?.fix ?? makeCell().fix, trace: knownTrace(), cells };
    const first = await runHerald(input, deps("idem"));
    const paths = advisoryPaths(join(root, "idem", "runs", NIGHT), 7343);
    expect(first).toMatchObject({ result: "written", osvPath: paths.osv });
    const json = await readFile(paths.osv, "utf8");
    validateOsvRecord(JSON.parse(json));
    const md = (await readFile(paths.md, "utf8")).trimEnd().split("\n");
    expect(md).toEqual([
      "What: fix: reject bad header (#7343, https://github.com/acme/patient/pull/7343).",
      "Origin: " + ORIGIN_SHA + " (#17), first released in v5.1.0.",
      "Affected: 5.x >=5.1.0 (fix unreleased); 4.x no release contains the origin.",
      "Backports: none yet.",
      DRAFT_NOTE,
    ]);
    const before = (await stat(paths.osv)).mtimeMs;

    const again = await runHerald(input, deps("idem", { now: () => new Date("2026-12-20T01:00:00.000Z") }));
    expect(again.result).toBe("unchanged");
    expect(await readFile(paths.osv, "utf8")).toBe(json);
    expect((await stat(paths.osv)).mtimeMs).toBe(before);

    const url = "https://github.com/acme/patient/pull/101";
    const withPr = { ...input, cells: [cellOn("5.x", { pr: { number: 101, url, draft: true } }), cellOn("4.x")] };
    const later = await runHerald(withPr, deps("idem", { now: () => new Date("2026-12-20T02:00:00.000Z") }));
    expect(later.result).toBe("written");
    if (later.result === "skipped") throw new Error("unreachable");
    expect(later.record).toMatchObject({ published: AT, modified: "2026-12-20T02:00:00.000Z" });
    expect(later.record.references).toContainEqual({ type: "FIX", url });
    expect(later.summary).toContain("Backports: 5.x " + url + ".");

    const logged = await events("idem");
    expect(logged.filter((line) => line.event === "herald.written").map((line) => line.data)).toEqual([
      { pr: 7343, path: paths.osv, ranges: 1 },
      { pr: 7343, path: paths.osv, ranges: 1 },
    ]);
    expect(logged.filter((line) => line.event === "herald.skipped").map((line) => line.data?.reason)).toEqual(["unchanged"]);
  });

  it("throws on an invalid record and writes nothing", async () => {
    const cells = [cellOn("5.x")];
    const input = { fix: cells[0]?.fix ?? makeCell().fix, trace: knownTrace(), cells };
    await expect(runHerald(input, deps("invalid", { repo: { owner: "ac me", repo: "patient" } }))).rejects.toThrow(OsvValidationError);
    await expect(stat(join(root, "invalid", "runs", NIGHT, "advisories"))).rejects.toThrow();
  });

  it("skips a trace of another fix, and reads the version from package.json", async () => {
    const cells = [cellOn("5.x")];
    const fix = cells[0]?.fix ?? makeCell().fix;
    await expect(runHerald({ fix, trace: knownTrace({ pr: 1 }), cells }, deps("skip"))).resolves.toEqual({ result: "skipped", reason: "the trace is of PR #1, not #7343" });
    expect((await events("skip")).map((line) => line.event)).toEqual(["herald.skipped"]);

    const out = await runHerald({ fix, trace: knownTrace(), cells }, deps("version"));
    const pkg = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
    if (out.result === "skipped") throw new Error("unreachable");
    expect(out.record.database_specific.sternway.version).toBe(pkg.version);
  });

  it("summarizes an unknown origin and unknown affected versions", () => {
    const trace: Trace = { pr: 7343, probes: 4, skips: 4, origin: "unknown", reason: "TOO_MANY_SKIPS", ranges: [] };
    const record = built({ trace });
    const lines = heraldSummary(record, { fix: makeCell().fix, trace, cells: [] }, REPO).split("\n");
    expect(lines.slice(1, 3)).toEqual(["Origin: unknown (TOO_MANY_SKIPS).", "Affected versions unknown: 5.x unknown; 4.x unknown."]);
  });

  it("cites the advisory by its path under runs/<night>", () => {
    expect(advisoryRelativePath(join(root, "runs", NIGHT), 35)).toBe(`runs/${NIGHT}/advisories/35.osv.json`);
  });
});

describe("Herald on the Tracer's fixture", { timeout: 180_000 }, () => {
  let repo: TraceRepo;

  beforeAll(async () => {
    repo = await createTraceRepo(join(root, "fixture"));
  }, 120_000);

  it("turns a real trace into a schema-valid record", async () => {
    const stateRoot = join(root, "fixture", "state");
    const runLog = new RunLog(join(root, "fixture", "runs"), { night: NIGHT });
    const listPullsForCommit = async (_repo: unknown, sha: string): Promise<CommitPull[]> =>
      sha === repo.commits[BUG_COMMIT] ? [{ number: 17, title: "perf: faster parse", mergedAt: "2026-06-01T00:00:00Z", mergeSha: sha }] : [];
    const fix = traceFix(repo);
    const config = traceConfig();
    const trace = await runTraceFix({ fix, sourceRepo: repo.dir, stateRoot, config, github: { listPullsForCommit }, repo: REPO, runLog });
    const cells = config.lines.map((line) => makeCell({ id: `sw-35-${line}`, line, fix, status: "queued", evidenceDir: join("runs", NIGHT, "evidence", `sw-35-${line}`) }));

    const out = await runHerald({ fix, trace, cells }, { config: { lines: config.lines, package: { ecosystem: "npm", name: "patient" } }, repo: REPO, stateRoot, runLog, now: () => new Date(AT) });
    if (out.result === "skipped") throw new Error("unreachable");
    const record = JSON.parse(await readFile(out.osvPath, "utf8")) as OsvRecord;
    validateOsvRecord(record);
    expect(record.id).toBe("STERNWAY-patient-35");
    expect(record.affected[0]?.ranges).toEqual([{ type: "SEMVER", events: [{ introduced: "1.1.0" }], database_specific: { line: "1.x", confirmed: true, unreleased: true } }]);
    expect(record.database_specific.sternway.lines["0.x"]?.verdict).toBe("origin_not_on_line");
    expect(record.database_specific.sternway.bisect.log).toBe(join(stateRoot, "fixes", "35", "bisect.log"));
    expect(record.references).toEqual([
      { type: "FIX", url: "https://github.com/acme/patient/pull/35" },
      { type: "WEB", url: "https://github.com/acme/patient/pull/17" },
    ]);
  });
});
