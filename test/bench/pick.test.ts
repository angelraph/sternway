import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assignSplits, loadBenchCases, loadTraceCases, stableHash } from "../../src/bench/cases.js";
import { createBenchHandler } from "../../src/bench/command.js";
import {
  advisoryLines,
  findFixLinks,
  isBackportTitle,
  isBotAuthor,
  isFixTitle,
  lineForRange,
  pickAdvisoryCases,
  pickBackportCases,
  prReferences,
  sourceReferenceOf,
  type PickOptions,
} from "../../src/bench/pick.js";
import { advisoryOf, fakeReader, shaOf, type FakeReaderData } from "../fixtures/fake-github-reader.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const repo = { owner: "acme", repo: "fastify" };
const options: PickOptions = { repo, line: "5.x", source: "main", hand: 15, bot: 5, none: 5, dev: 2 };

const DATA: FakeReaderData = {
  pulls: [
    { number: 7378, title: "fix: reply (backport #7343)", base: "5.x", author: "mcollina", authorType: "User", mergedAt: "2026-11-12T00:00:00Z" },
    { number: 7337, title: "[Backport 5.x] fix stuff", body: "Backport of #7287 to `5.x`.", base: "5.x", author: "github-actions[bot]", authorType: "Bot", mergedAt: "2026-11-02T00:00:00Z" },
    { number: 7347, title: "Backport: a thing", body: "", base: "5.x", author: "jsumners", mergedAt: "2026-11-03T00:00:00Z" },
    { number: 7384, title: "chore: backport #7380", base: "5.x", author: "renovate[bot]", mergedAt: "2026-11-21T00:00:00Z" },
    { number: 7385, title: "fix: again (backport #7343)", base: "5.x", author: "eomm", mergedAt: "2026-11-22T00:00:00Z" },
    { number: 7390, title: "feat: unrelated", base: "5.x", author: "eomm", mergedAt: "2026-11-23T00:00:00Z" },
    { number: 7391, title: "backport #7350 (closed)", base: "5.x", author: "eomm", mergedAt: null },
    { number: 7343, title: "fix: reply", base: "main", author: "mcollina", mergedAt: "2026-11-10T00:00:00Z" },
    { number: 7287, title: "fix: stuff", base: "main", author: "a", mergedAt: "2026-11-01T00:00:00Z" },
    { number: 7380, title: "fix: thing", base: "main", author: "b", mergedAt: "2026-11-20T00:00:00Z" },
    { number: 7350, title: "fix: a", base: "main", author: "c", mergedAt: "2026-11-05T00:00:00Z", files: ["lib/a.js", "test/a.test.js"] },
    { number: 7360, title: "fix(core): b", base: "main", author: "c", mergedAt: "2026-11-15T00:00:00Z", files: ["lib/b.js"] },
    { number: 7301, title: "feat: x", base: "main", author: "c", mergedAt: "2026-11-06T00:00:00Z" },
    { number: 7400, title: "fix: late", base: "main", author: "c", mergedAt: "2026-12-01T00:00:00Z", files: ["test/late.test.js"] },
    { number: 6990, title: "fix: security", base: "main", author: "c", mergedAt: "2025-06-01T00:00:00Z" },
    { number: 7000, title: "fix: other security", base: "main", author: "c", mergedAt: "2025-07-01T00:00:00Z" },
  ],
  parents: { [shaOf(7378)]: "1111111111111111111111111111111111111111", [shaOf(7337)]: "2222222222222222222222222222222222222222" },
  commitPulls: { abcdef1234567: [6990] },
  repoAdvisories: [
    advisoryOf("GHSA-aaaa", {
      description: "Fixed by https://github.com/ACME/fastify/commit/abcdef1234567 in 4.29.1.",
      vulnerabilities: [
        { package: { ecosystem: "npm", name: "fastify" }, vulnerable_version_range: ">= 5.0.0, < 5.3.2", patched_versions: "5.3.2" },
        { package: { ecosystem: "npm", name: "fastify" }, vulnerable_version_range: ">= 4.0.0, < 4.29.1", patched_versions: "4.29.1" },
      ],
    }),
  ],
  globalAdvisories: [
    advisoryOf("GHSA-aaaa", { references: ["https://github.com/acme/fastify/security/advisories/GHSA-aaaa"] }),
    advisoryOf("GHSA-bbbb", {
      references: ["https://github.com/acme/fastify/pull/7000"],
      vulnerabilities: [{ package: { ecosystem: "npm", name: "fastify" }, vulnerable_version_range: "< 3.29.4", first_patched_version: "3.29.4" }],
    }),
    advisoryOf("GHSA-cccc", { vulnerabilities: [{ package: { ecosystem: "npm", name: "fastify" }, vulnerable_version_range: "< 2.0.0", first_patched_version: "2.0.0" }] }),
    advisoryOf("GHSA-dddd", { vulnerabilities: [{ package: { ecosystem: "npm", name: "light-my-request" }, vulnerable_version_range: "< 2.0.0" }] }),
  ],
};

describe("pick helpers", () => {
  it("finds #NNNN references in titles and bodies, not glued to words", () => {
    expect(prReferences("fix: x (backport #7343) and #12")).toEqual([7343, 12]);
    expect(prReferences("abc#12 #x # 5 #123456789 (#7)")).toEqual([7]);
    expect(sourceReferenceOf({ number: 7378, title: "fix (backport #7343)", body: "see #1" })).toBe(7343);
    expect(sourceReferenceOf({ number: 7337, title: "[Backport 5.x] #7337", body: "Backport of #7287" })).toBe(7287);
    expect(sourceReferenceOf({ number: 1, title: "backport", body: "" })).toBeUndefined();
  });

  it("classifies titles and authors", () => {
    expect(isBackportTitle("[Backport 5.x] fix")).toBe(true);
    expect(isBackportTitle("fix: x")).toBe(false);
    expect(isBotAuthor({ author: "github-actions[bot]" })).toBe(true);
    expect(isBotAuthor({ author: "someone", authorType: "Bot" })).toBe(true);
    expect(isBotAuthor({ author: "mcollina", authorType: "User" })).toBe(false);
    expect(isFixTitle("fix(core): x")).toBe(true);
    expect(isFixTitle("Fix: x")).toBe(true);
    expect(isFixTitle("feat: fix")).toBe(false);
  });

  it("reads fix links of the repo only, and the line of a range", () => {
    const text = "https://github.com/acme/fastify/commit/ABCDEF1 https://github.com/acme/fastify/pull/12 https://github.com/other/fastify/pull/9 https://github.com/acme/fastify/commit/zz";
    expect(findFixLinks(text, repo)).toEqual({ commits: ["abcdef1"], pulls: [12] });
    expect(lineForRange(">= 4.0.0, < 4.29.1")).toBe("4.x");
    expect(lineForRange("< 3.29.4")).toBe("3.x");
    expect(lineForRange("nonsense")).toBeUndefined();
  });

  it("joins two ranges of one line and keeps the first patched version", () => {
    const lines = advisoryLines(
      advisoryOf("GHSA-x", {
        vulnerabilities: [
          { package: { ecosystem: "npm", name: "fastify" }, vulnerable_version_range: ">=4.0.0 <4.1.0", patched_versions: "4.1.0" },
          { package: { ecosystem: "npm", name: "fastify" }, vulnerable_version_range: ">=4.2.0 <4.3.0", patched_versions: "4.3.0" },
          { package: null, vulnerable_version_range: "<1.0.0" },
          { package: { ecosystem: "npm", name: "fastify" }, vulnerable_version_range: null },
        ],
      }),
      "fastify",
    );
    expect(lines).toEqual([{ line: "4.x", vulnerableRange: ">=4.0.0 <4.1.0 || >=4.2.0 <4.3.0", patchedVersions: "4.1.0" }]);
  });
});

describe("pickBackportCases", () => {
  it("splits hand, bot and none cases deterministically, with the source from title or body", async () => {
    const out = await pickBackportCases(fakeReader(DATA), options);
    expect(out.cases.map((item) => ({ ...item, split: undefined }))).toEqual([
      { id: "b-7287", kind: "bot", sourcePr: 7287, sourceMergeSha: shaOf(7287), line: "5.x", humanBackportPr: 7337, humanBackportMergeSha: shaOf(7337), preBackportSha: "2222222222222222222222222222222222222222" },
      { id: "b-7343", kind: "hand", sourcePr: 7343, sourceMergeSha: shaOf(7343), line: "5.x", humanBackportPr: 7378, humanBackportMergeSha: shaOf(7378), preBackportSha: "1111111111111111111111111111111111111111" },
      { id: "n-7350", kind: "none", sourcePr: 7350, sourceMergeSha: shaOf(7350), line: "5.x" },
      { id: "n-7360", kind: "none", sourcePr: 7360, sourceMergeSha: shaOf(7360), line: "5.x" },
      { id: "b-7380", kind: "bot", sourcePr: 7380, sourceMergeSha: shaOf(7380), line: "5.x", humanBackportPr: 7384, humanBackportMergeSha: shaOf(7384) },
    ].map((item) => ({ ...item, split: undefined })));
    expect(out.skipped).toEqual(["#7347: no #NNNN source reference in its title or body"]);
    const devIds = [...out.cases].sort((a, b) => stableHash(a.id).localeCompare(stableHash(b.id))).slice(0, 2).map((item) => item.id);
    expect(out.cases.filter((item) => item.split === "dev").map((item) => item.id).sort((a, b) => a.localeCompare(b))).toEqual(devIds.sort((a, b) => a.localeCompare(b)));
    expect((await pickBackportCases(fakeReader(DATA), options)).cases).toEqual(out.cases);
  });

  it("takes the newest of each kind up to its count, and no none cases without a window", async () => {
    const out = await pickBackportCases(fakeReader(DATA), { ...options, hand: 1, bot: 1, none: 1 });
    expect(out.cases.map((item) => item.id)).toEqual(["b-7343", "n-7360", "b-7380"]);
    const empty = await pickBackportCases(fakeReader({ pulls: [], parents: {} }), options);
    expect(empty).toEqual({ cases: [], skipped: ["no backported case, so no date window for the not-backported cases"] });
  });

  it("skips a backport whose source PR is not merged", async () => {
    const data: FakeReaderData = { pulls: [{ number: 2, title: "backport #1", base: "5.x", author: "a", mergedAt: "2026-01-02T00:00:00Z" }, { number: 1, title: "fix", base: "main", author: "a", mergedAt: null }], parents: {} };
    expect((await pickBackportCases(fakeReader(data), { ...options, none: 0 })).skipped).toEqual(["#2: source PR #1 is not merged"]);
  });
});

describe("assignSplits", () => {
  it("is stable for the same ids whatever their order", () => {
    const ids = ["b-1", "b-2", "b-3", "n-4", "b-5", "b-6"].map((id) => ({ id }));
    const once = assignSplits(ids, 2);
    const reversed = assignSplits([...ids].reverse(), 2);
    expect(once.filter((item) => item.split === "dev")).toHaveLength(2);
    expect(Object.fromEntries(once.map((item) => [item.id, item.split]))).toEqual(Object.fromEntries(reversed.map((item) => [item.id, item.split])));
    expect(assignSplits(ids, -1).every((item) => item.split === "report")).toBe(true);
  });
});

describe("pickAdvisoryCases", () => {
  it("keeps advisories with a linked fix and readable ranges, plus controls with a test", async () => {
    const out = await pickAdvisoryCases(fakeReader(DATA), { repo, packageName: "fastify", source: "main", controls: 5, controlsSince: "2026-10-01T00:00:00Z" });
    expect(out.cases).toEqual([
      {
        id: "ghsa-aaaa",
        kind: "advisory",
        advisoryId: "GHSA-aaaa",
        fixPr: 6990,
        fixCommit: "abcdef1234567",
        lines: [
          { line: "4.x", vulnerableRange: ">= 4.0.0, < 4.29.1", patchedVersions: "4.29.1" },
          { line: "5.x", vulnerableRange: ">= 5.0.0, < 5.3.2", patchedVersions: "5.3.2" },
        ],
      },
      { id: "ghsa-bbbb", kind: "advisory", advisoryId: "GHSA-bbbb", fixPr: 7000, fixCommit: shaOf(7000), lines: [{ line: "3.x", vulnerableRange: "< 3.29.4", patchedVersions: "3.29.4" }] },
      { id: "c-7350", kind: "control", fixPr: 7350, fixCommit: shaOf(7350), lines: [] },
      { id: "c-7400", kind: "control", fixPr: 7400, fixCommit: shaOf(7400), lines: [] },
    ]);
    expect(out.skipped).toEqual(["GHSA-cccc: no linked fix PR or commit", "GHSA-dddd: no readable vulnerable range for fastify"]);
  });

  it("takes the linked pull when no PR owns a linked commit", async () => {
    const data: FakeReaderData = {
      ...DATA,
      commitPulls: {},
      repoAdvisories: [advisoryOf("GHSA-eeee", { description: "https://github.com/acme/fastify/commit/abcdef1234567 https://github.com/acme/fastify/pull/7000", vulnerabilities: DATA.globalAdvisories?.[1]?.vulnerabilities ?? [] })],
      globalAdvisories: [advisoryOf("GHSA-ffff", { description: "https://github.com/acme/fastify/commit/abcdef1234567", vulnerabilities: DATA.globalAdvisories?.[1]?.vulnerabilities ?? [] })],
    };
    const out = await pickAdvisoryCases(fakeReader(data), { repo, packageName: "fastify", source: "main", controls: 0, controlsSince: "2026-10-01T00:00:00Z" });
    expect(out.cases.map((item) => [item.id, item.fixPr, item.fixCommit])).toEqual([["ghsa-eeee", 7000, "abcdef1234567"]]);
    expect(out.skipped).toEqual(["GHSA-ffff: no linked fix PR or commit"]);
  });
});

describe("bench pick commands", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await makeTempDir("bench-pick");
  });
  afterEach(async () => {
    await removeTempDir(dir);
  });

  function handler(io = { out: vi.fn<(text: string) => void>(), err: vi.fn<(text: string) => void>() }) {
    return { io, run: createBenchHandler({ benchDir: join(dir, "bench"), traceDir: join(dir, "tracebench"), stateRoot: join(dir, "state"), reader: () => fakeReader(DATA), now: () => new Date("2026-12-20T00:00:00Z"), io }) };
  }

  it("writes bench/cases.json and never overwrites it without --force", async () => {
    const { io, run } = handler();
    const pick = { kind: "bench", action: "pick", repo: "acme/fastify", line: "5.x", source: "main", hand: 15, bot: 5, none: 5, dev: 2, force: false } as const;
    await expect(run(pick)).resolves.toBe(0);
    expect(io.out).toHaveBeenCalledWith(`wrote 5 cases to ${join(dir, "bench", "cases.json")}\n`);
    expect(io.err).toHaveBeenCalledWith("skipped #7347: no #NNNN source reference in its title or body\n");
    expect(await loadBenchCases(join(dir, "bench", "cases.json"))).toHaveLength(5);

    await writeFile(join(dir, "bench", "cases.json"), "[]\n");
    await expect(run(pick)).resolves.toBe(1);
    expect(io.err).toHaveBeenLastCalledWith(expect.stringContaining("already exists (it may be hand-edited); pass --force"));
    expect(await readFile(join(dir, "bench", "cases.json"), "utf8")).toBe("[]\n");
    await expect(run({ ...pick, force: true })).resolves.toBe(0);
    expect(await loadBenchCases(join(dir, "bench", "cases.json"))).toHaveLength(5);
  });

  it("writes tracebench/cases.json from the advisories", async () => {
    const { io, run } = handler();
    await expect(run({ kind: "bench", action: "pick-advisories", repo: "acme/fastify", source: "main", controls: 1, force: false })).resolves.toBe(0);
    expect(io.out).toHaveBeenCalledWith(`wrote 3 cases to ${join(dir, "tracebench", "cases.json")}\n`);
    expect((await loadTraceCases(join(dir, "tracebench", "cases.json"))).map((item) => item.id)).toEqual(["ghsa-aaaa", "ghsa-bbbb", "c-7400"]);
  });

  it("reports errors: a non-bench command, a missing token, an invalid cases file", async () => {
    const { io, run } = handler();
    await expect(run({ kind: "admit" })).resolves.toBe(1);
    expect(io.err).toHaveBeenLastCalledWith("sternway bench: not a bench command: admit\n");

    const noToken = createBenchHandler({ benchDir: join(dir, "bench"), env: {}, io });
    await expect(noToken({ kind: "bench", action: "pick-advisories", repo: "acme/fastify", source: "main", controls: 1, force: false })).resolves.toBe(1);
    expect(io.err).toHaveBeenLastCalledWith("sternway bench: GITHUB_TOKEN is not set (see .env.example)\n");

    await mkdir(join(dir, "bench"), { recursive: true });
    await writeFile(join(dir, "bench", "cases.json"), JSON.stringify([{ id: "B_1" }]));
    await expect(run({ kind: "bench", action: "run", split: "report" })).resolves.toBe(1);
    expect(io.err).toHaveBeenLastCalledWith(expect.stringContaining("refusing to run"));
  });
});
