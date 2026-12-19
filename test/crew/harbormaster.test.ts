import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitHubAdapter, type GitHubClient, type MergedPr, type PullFile, type PullSummary } from "../../src/adapters/github.js";
import { parseConfig, type SternwayConfig } from "../../src/config.js";
import {
  HarborStateError,
  cellIdFor,
  readHarborState,
  readQueue,
  runHarbormaster,
  testFilesOf,
  type HarbormasterInput,
} from "../../src/crew/harbormaster.js";
import { writeFileAtomic } from "../../src/durability/fsutil.js";
import { Journal } from "../../src/durability/journal.js";
import { RunLog } from "../../src/durability/runlog.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const repo = { owner: "acme", repo: "fastify" };
const NOW = new Date("2026-12-19T15:00:00.000Z");
const LATER = new Date("2026-12-20T15:00:00.000Z");

function makeConfig(overrides: Record<string, unknown> = {}): SternwayConfig {
  return parseConfig({
    source: "main",
    lines: ["5.x", "4.x"],
    select: { labels: ["backport"], titlePrefixes: ["fix:"] },
    since: "2026-12-01",
    tests: { perCell: "node --test {files}", suite: "npm test" },
    package: { ecosystem: "npm", name: "fastify" },
    sonar: { organization: "o", projectKey: "k" },
    ...overrides,
  });
}

function mergedPr(number: number, files: string[], overrides: Partial<MergedPr> = {}): MergedPr {
  return {
    number,
    title: `fix: bug ${number}`,
    body: "",
    mergeSha: `${number}`.padStart(40, "a"),
    mergedAt: "2026-12-10T00:00:00Z",
    labels: [],
    files,
    additions: 3,
    deletions: 1,
    ...overrides,
  };
}

/** listMergedPrs fake that honours `since` and records each call. */
function fakeGitHub(prs: MergedPr[]): HarbormasterInput["github"] & { sinces: string[] } {
  const sinces: string[] = [];
  return {
    sinces,
    listMergedPrs: async (_repo, _base, since) => {
      sinces.push(since);
      return prs.filter((pr) => Date.parse(pr.mergedAt) >= Date.parse(since));
    },
  };
}

let state: string;
let runs: string;

beforeEach(async () => {
  state = await makeTempDir("harbor-state");
  runs = await makeTempDir("harbor-runs");
});

afterEach(async () => {
  await removeTempDir(state);
  await removeTempDir(runs);
});

function input(github: HarbormasterInput["github"], overrides: Partial<HarbormasterInput> = {}): HarbormasterInput {
  return {
    config: makeConfig(),
    github,
    repo,
    stateRoot: state,
    runLog: new RunLog(runs, { night: "2026-12-19", now: () => NOW }),
    baseShaFor: async (line) => `base-${line}`,
    now: () => NOW,
    ...overrides,
  };
}

async function scanEvents(): Promise<Record<string, unknown>[]> {
  const text = await readFile(join(runs, "2026-12-19", "night.jsonl"), "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("runHarbormaster", () => {
  it("queues one cell per fix and line, then adds nothing on a re-run", async () => {
    const github = fakeGitHub([mergedPr(7, ["lib/a.js", "test/a.test.js"])]);
    const first = await runHarbormaster(input(github));

    expect(first.newCells.map((cell) => cell.id)).toEqual(["sw-7-5.x", "sw-7-4.x"]);
    expect(first.newCells[0]).toMatchObject({
      line: "5.x",
      baseSha: "base-5.x",
      status: "queued",
      evidenceDir: join(runs, "2026-12-19", "evidence", "sw-7-5.x"),
      updatedAt: NOW.toISOString(),
      fix: { pr: 7, files: ["lib/a.js", "test/a.test.js"], testFiles: ["test/a.test.js"] },
    });
    expect(await readQueue(state)).toEqual(first.newCells);
    expect(await readHarborState(state)).toEqual({ lastScanAt: NOW.toISOString(), refusals: [] });

    // same PRs visible again (the scan window is reset): still nothing new
    await writeFileAtomic(join(state, "harbor.json"), JSON.stringify({ refusals: [] }));
    const second = await runHarbormaster(input(github, { now: () => LATER }));
    expect(second.newCells).toEqual([]);
    expect(await readQueue(state)).toEqual(first.newCells);
    expect(github.sinces).toEqual(["2026-12-01", "2026-12-01"]);
  });

  it("scans from lastScanAt after the first run and only adds missing lines", async () => {
    const github = fakeGitHub([mergedPr(8, ["test/b.spec.ts"], { mergedAt: "2026-12-19T15:00:00.000Z" })]);
    await runHarbormaster(input(github, { config: makeConfig({ lines: ["5.x"] }) }));
    const second = await runHarbormaster(input(github, { now: () => LATER }));
    expect(github.sinces).toEqual(["2026-12-01", NOW.toISOString()]);
    expect(second.newCells.map((cell) => cell.id)).toEqual(["sw-8-4.x"]);
    expect((await readQueue(state)).map((cell) => cell.id)).toEqual(["sw-8-5.x", "sw-8-4.x"]);
  });

  it("refuses a fix without a test file once, as NO_TEST_IN_FIX, and never queues it", async () => {
    const github = fakeGitHub([mergedPr(9, ["lib/c.js", "docs/c.md"]), mergedPr(10, ["src/d.test.mjs"])]);
    const first = await runHarbormaster(input(github));
    expect(first.refusals).toEqual([
      { pr: 9, title: "fix: bug 9", code: "NO_TEST_IN_FIX", detail: expect.stringContaining("PR #9 changes no file matching test/**"), at: NOW.toISOString() },
    ]);
    expect(first.newCells.map((cell) => cell.fix.pr)).toEqual([10, 10]);

    // reopen the scan window so both PRs are listed again
    const { refusals } = await readHarborState(state);
    await writeFileAtomic(join(state, "harbor.json"), JSON.stringify({ refusals }));
    const second = await runHarbormaster(input(github, { now: () => LATER }));
    expect(github.sinces).toEqual(["2026-12-01", "2026-12-01"]);
    expect(second.newCells).toEqual([]);
    expect(second.refusals).toEqual([]);
    expect((await readHarborState(state)).refusals).toHaveLength(1);
    expect((await readQueue(state)).some((cell) => cell.fix.pr === 9)).toBe(false);
  });

  it("does not advance lastScanAt when the queue write fails", async () => {
    const github = fakeGitHub([mergedPr(11, ["test/e.js"])]);
    const failing = async (path: string, text: string): Promise<void> => {
      if (path.endsWith("queue.json")) throw new Error("disk full");
      await writeFileAtomic(path, text);
    };
    await expect(runHarbormaster(input(github, { writeFile: failing }))).rejects.toThrow("disk full");
    expect(await readHarborState(state)).toEqual({ refusals: [] });
    expect(await readQueue(state)).toEqual([]);
    expect((await scanEvents()).at(-1)).toMatchObject({ event: "harbormaster.scan", agent: "Harbormaster", data: { status: "failed", error: "disk full" } });

    const retry = await runHarbormaster(input(github));
    expect(retry.newCells).toHaveLength(2);
    expect((await readHarborState(state)).lastScanAt).toBe(NOW.toISOString());
  });

  it("logs a harbormaster.scan event and resolves each line's base once", async () => {
    const calls: string[] = [];
    const github = fakeGitHub([mergedPr(13, ["test/g.js"], { mergedAt: "2026-12-11T00:00:00Z" }), mergedPr(12, ["test/f.js"])]);
    const result = await runHarbormaster(
      input(github, {
        pass: 3,
        baseShaFor: async (line) => {
          calls.push(line);
          return `sha-${line}`;
        },
      }),
    );
    expect(result.newCells.map((cell) => cell.id)).toEqual(["sw-12-5.x", "sw-12-4.x", "sw-13-5.x", "sw-13-4.x"]);
    expect(calls).toEqual(["5.x", "4.x"]);
    expect(await scanEvents()).toEqual([
      expect.objectContaining({
        event: "harbormaster.scan",
        pass: 3,
        step: "scan",
        data: { since: "2026-12-01", scannedAt: NOW.toISOString(), prs: [13, 12], newCells: ["sw-12-5.x", "sw-12-4.x", "sw-13-5.x", "sw-13-4.x"], refused: [], status: "ok" },
      }),
    ]);
  });

  it("selects by label or title prefix through the GitHub adapter", async () => {
    const pull = (number: number, title: string, labels: string[]): PullSummary => ({
      number,
      title,
      body: null,
      html_url: `https://github.com/acme/fastify/pull/${number}`,
      state: "closed",
      updated_at: "2026-12-10T00:00:00Z",
      merged_at: "2026-12-10T00:00:00Z",
      merge_commit_sha: `${number}`.padStart(40, "b"),
      labels: labels.map((name) => ({ name })),
    });
    const files: PullFile[] = [{ filename: "test/x.test.js", additions: 1, deletions: 0 }];
    const client = {
      pulls: {
        list: async () => ({ data: [pull(1, "fix: by title", []), pull(2, "chore: by label", ["backport"]), pull(3, "feat: neither", ["docs"])] }),
        listFiles: async () => ({ data: files }),
      },
    } as unknown as GitHubClient;
    const github = new GitHubAdapter(client, new Journal(state));
    const result = await runHarbormaster(input(github, { config: makeConfig({ lines: ["5.x"] }) }));
    expect(result.newCells.map((cell) => cell.id)).toEqual(["sw-1-5.x", "sw-2-5.x"]);
  });
});

describe("harbor state files", () => {
  it("reject corrupt content", async () => {
    await writeFile(join(state, "harbor.json"), "{oops");
    await expect(readHarborState(state)).rejects.toBeInstanceOf(HarborStateError);
    await writeFile(join(state, "harbor.json"), "42");
    await expect(readHarborState(state)).rejects.toThrow(/not an object/);
    await writeFile(join(state, "harbor.json"), JSON.stringify({ lastScanAt: 5 }));
    await expect(readHarborState(state)).rejects.toThrow(/bad lastScanAt/);
    await writeFile(join(state, "queue.json"), "{}");
    await expect(readQueue(state)).rejects.toThrow(/not an array/);
  });
});

describe("testFilesOf", () => {
  it.each([
    ["test/**", "test/deep/a.js", true],
    ["tests/**", "tests/a.js", true],
    ["**/*.test.*", "lib/a.test.ts", true],
    ["**/*.test.*", "a.test.js", true],
    ["**/*.spec.*", "src\\b.spec.mjs", true],
    ["test/**", "lib/test.js", false],
    ["**/*.test.*", "lib/latest.js", false],
    ["lib/?.js", "lib/a.js", true],
    ["lib/?.js", "lib/ab.js", false],
  ])("%s on %s → %s", (glob, file, matches) => {
    expect(testFilesOf([file], [glob])).toEqual(matches ? [file] : []);
  });

  it("builds cell ids", () => {
    expect(cellIdFor(7343, "5.x")).toBe("sw-7343-5.x");
  });
});
