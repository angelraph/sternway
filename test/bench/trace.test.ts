import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createBenchHandler } from "../../src/bench/command.js";
import { writeCases, type TraceCase } from "../../src/bench/cases.js";
import type { TraceCaseResult } from "../../src/bench/results.js";
import { runTraceBench, traceResultPath, type TraceBenchDeps } from "../../src/bench/trace.js";
import type { SternwayConfig } from "../../src/config.js";
import { RunLog } from "../../src/durability/runlog.js";
import type { CrewSetup } from "../../src/workflow/night-crew.js";
import { createTraceRepo, traceInput, type TraceRepo } from "../fixtures/tracebench-repo.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

let fx: TraceRepo;
let cases: TraceCase[];

function advisory(id: string, range: string): TraceCase {
  return { id, kind: "advisory", advisoryId: id.toUpperCase(), fixPr: 50, fixCommit: fx.fix, lines: [{ line: "1.x", vulnerableRange: range, patchedVersions: "1.3.0" }] };
}

function deps(listPullFileNames = vi.fn(async () => [] as string[])): TraceBenchDeps {
  return {
    github: { listPullsForCommit: async () => [], listPullFileNames },
    runLog: new RunLog(join(fx.root, "runs"), { night: "bench-2026-12-20" }),
    now: () => new Date("2026-12-20T12:00:00Z"),
  };
}

function byId(results: readonly TraceCaseResult[]): Record<string, TraceCaseResult> {
  return Object.fromEntries(results.map((result) => [result.id, result]));
}

describe("TraceBench", { timeout: 300_000 }, () => {
  beforeAll(async () => {
    fx = await createTraceRepo(await makeTempDir("tracebench"));
    cases = [
      advisory("ghsa-exact", ">=1.1.0 <1.3.0"),
      advisory("ghsa-tight", ">= 1.0.0, < 1.3.0"),
      advisory("ghsa-wide", ">=1.2.0 <1.3.0"),
      { id: "ghsa-nobranch", kind: "advisory", fixPr: 50, fixCommit: fx.fix, lines: [{ line: "0.x", vulnerableRange: "<1.0.0", patchedVersions: null }] },
      { id: "ghsa-notest", kind: "advisory", advisoryId: "GHSA-NOTEST", fixPr: 51, fixCommit: fx.docs, lines: [{ line: "1.x", vulnerableRange: "<1.2.0", patchedVersions: "1.2.0" }] },
      { id: "c-50", kind: "control", fixPr: 50, fixCommit: fx.fix, lines: [] },
    ];
  }, 120_000);

  afterAll(async () => {
    if (fx !== undefined) await removeTempDir(fx.root);
  }, 60_000);

  it("compares Sternway's proven ranges with each advisory: exact, tighter, wider and unknown", async () => {
    const out = await runTraceBench(traceInput(fx, { cases }), deps());
    const results = byId(out.summary.cases);

    expect(results["ghsa-exact"]).toMatchObject({ status: "ran", verdict: "range_exact", origin: { sha: fx.origin, introducedIn: "v1.1.0" } });
    expect(results["ghsa-exact"]?.lines[0]).toMatchObject({ sternway: { introduced: "v1.1.0", fixed: "v1.3.0" }, probes: { "v1.1.0": "red", "v1.2.0": "red", "v1.3.0": "green" } });
    expect(results["ghsa-tight"]).toMatchObject({ verdict: "range_tighter_proven", lines: [{ excluded: ["1.0.0"], probes: { "v1.0.0": "green" } }] });
    expect(results["ghsa-wide"]).toMatchObject({ verdict: "range_wider_proven", lines: [{ extra: ["1.1.0"] }] });
    expect(results["ghsa-nobranch"]).toMatchObject({ verdict: "unknown", lines: [{ verdict: "unknown", reason: "no branch origin/0.x in the clone" }] });
    expect(results["ghsa-notest"]).toMatchObject({ status: "not_run", verdict: "unknown", reason: expect.stringContaining("no runnable test") });
    expect(results["c-50"]).toMatchObject({ status: "ran", controlPassed: true, originFiles: ["src/parse.mjs"] });

    expect(out.summary.headline).toEqual({ advisories: 5, exact: 1, tighter: 1, wider: 1, unknown: 2, controls: 1, controlsPassed: 1 });
    const md = await readFile(out.resultsMdPath, "utf8");
    expect(md).toContain("## TraceBench (2026-12-20)");
    expect(md).toContain("wider (proven): possible advisory correction");
    expect(md).toContain("they are never presented as attacks");
    expect(existsSync(traceResultPath(join(fx.root, "tracebench"), "2026-12-20", "c-50"))).toBe(true);
  });

  it("skips cases with a result and uses the origin PR's files for a control when the PR is known", async () => {
    const again = await runTraceBench(traceInput(fx, { cases }), deps());
    expect(again.ran).toEqual([]);
    expect(again.skipped).toHaveLength(cases.length);

    const listPullFileNames = vi.fn(async () => ["docs/other.md"]);
    const withPr: TraceBenchDeps = { ...deps(listPullFileNames), github: { listPullsForCommit: async () => [{ number: 40, title: "perf", mergedAt: "2026-01-02T10:00:00Z", mergeSha: fx.origin }], listPullFileNames } };
    const out = await runTraceBench(traceInput(fx, { cases: [{ id: "c-50", kind: "control", fixPr: 50, fixCommit: fx.fix, lines: [] }], stateRoot: join(fx.root, "state", "tb2"), traceDir: join(fx.root, "tb2") }), withPr);
    expect(byId(out.summary.cases)["c-50"]).toMatchObject({ controlPassed: false, originFiles: ["docs/other.md"], origin: { pr: 40 } });
    expect(listPullFileNames).toHaveBeenCalledWith({ owner: "acme", repo: "patient" }, 40);
  });

  it("reports a missing fix commit as not run and a thrown trace as an error", async () => {
    const out = await runTraceBench(
      traceInput(fx, {
        cases: [
          { id: "ghsa-gone", kind: "advisory", fixPr: 9, fixCommit: "0123456789abcdef0123456789abcdef01234567", lines: [] },
          { id: "c-9", kind: "control", fixPr: 50, fixCommit: fx.fix, lines: [] },
        ],
        traceDir: join(fx.root, "tb3"),
      }),
      { ...deps(), traceFix: vi.fn(async () => Promise.reject(new Error("bisect broke"))) },
    );
    const results = byId(out.summary.cases);
    expect(results["ghsa-gone"]).toMatchObject({ status: "not_run", reason: expect.stringContaining("missing SHA") });
    expect(results["c-9"]).toMatchObject({ status: "error", reason: "bisect broke", controlPassed: false });
  });

  it("runs through the CLI handler", async () => {
    const traceDir = join(fx.root, "tracebench");
    await writeCases(join(traceDir, "cases.json"), cases, true);
    const setup = async (): Promise<CrewSetup> =>
      ({ config: traceInput(fx).config as unknown as SternwayConfig, sourceRepo: fx.source, repoRef: { owner: "acme", repo: "patient" } }) as unknown as CrewSetup;
    const io = { out: vi.fn<(text: string) => void>(), err: vi.fn<(text: string) => void>() };
    const handler = createBenchHandler({
      stateRoot: join(fx.root, "state"),
      runsRoot: join(fx.root, "runs"),
      benchDir: join(fx.root, "bench"),
      traceDir,
      setup,
      reader: () => deps().github as never,
      now: () => new Date("2026-12-20T12:00:00Z"),
      io,
    });
    await expect(handler({ kind: "bench", action: "trace" })).resolves.toBe(0);
    expect(io.err).not.toHaveBeenCalled();
    expect(io.out).toHaveBeenCalledWith(expect.stringContaining("TraceBench 2026-12-20: 1 exact, 1 tighter (proven), 1 wider (proven), 2 unknown of 5"));
  });
});
