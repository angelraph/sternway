import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GitHubReadClient, PullSummary } from "../../src/adapters/github.js";
import { shellQuote } from "../../src/crew/surveyor.js";
import { createWrightSupervisor } from "../../src/crew/wright.js";
import { DRY_RUN_VERIFY } from "../../src/workflow/backport-cell.js";
import {
  DRY_RUN_GITHUB,
  DRY_RUN_OMEGA,
  DRY_RUN_SONAR,
  RATE_LIMIT_NOTE,
  cellSummary,
  createDryRunHandler,
  dryRunSummary,
  pullsFromSubject,
  runDryRun,
  traceSummary,
  type DryRunDeps,
} from "../../src/workflow/dry-run.js";
import { createExposureRepo, type ExposureRepo } from "../fixtures/exposure-repo.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";
import { git, withoutGlobalGitConfig } from "../helpers/git-repo.js";

let root: string;
let fixture: ExposureRepo;
let configPath: string;

const NODE = shellQuote(process.execPath);

beforeAll(async () => {
  root = await makeTempDir("dry-run");
  fixture = await createExposureRepo(root);
  configPath = join(root, "sternway.yml");
  await writeFile(
    configPath,
    [
      "source: main",
      'lines: ["2.x", "1.x", "0.x"]',
      'since: "2026-12-01"',
      `tests: { perCell: '${NODE} --test {files}', suite: "npm test", setup: "", testGlobs: ["test/**"] }`,
      "package: { ecosystem: npm, name: patient }",
      "sonar: { organization: o, projectKey: p }",
      "",
    ].join("\n"),
  );
}, 60_000);

afterAll(async () => {
  await removeTempDir(root);
});

type Failure = { status: number; message: string; response?: { headers: Record<string, string> } };
const RATE_LIMITED: Failure = { status: 403, message: "API rate limit exceeded for 1.2.3.4.", response: { headers: { "x-ratelimit-remaining": "0" } } };

/** A GitHub that records every call, the write methods the real crew would use included. */
function recordingClient(mergeSha: string, failure?: Failure) {
  const reads: string[] = [];
  const writes: string[] = [];
  const fail = async (): Promise<never> => Promise.reject(Object.assign(new Error(failure?.message ?? "x"), failure));
  const pull: PullSummary = {
    number: 1,
    title: "fix: trim both ends",
    body: "Trims both ends.",
    html_url: "https://github.com/acme/patient/pull/1",
    state: "closed",
    updated_at: "2026-12-18T10:00:00Z",
    merged_at: "2026-12-18T10:00:00Z",
    merge_commit_sha: mergeSha,
    labels: [],
  };
  const write = (name: string) => async (): Promise<never> => {
    writes.push(name);
    return Promise.reject(new Error(`${name} must not be called`));
  };
  const client = {
    pulls: {
      get: async (params: { pull_number: number }) => {
        reads.push(`pulls.get ${params.pull_number}`);
        return failure === undefined ? { data: pull } : fail();
      },
      list: async () => {
        reads.push("pulls.list");
        return { data: [] };
      },
      listFiles: async () => {
        reads.push("pulls.listFiles");
        return { data: [] };
      },
      create: write("pulls.create"),
      update: write("pulls.update"),
    },
    repos: {
      listPullRequestsAssociatedWithCommit: async () => {
        reads.push("repos.listPullRequestsAssociatedWithCommit");
        return failure === undefined ? { data: [] } : fail();
      },
      getCommit: async () => ({ data: { sha: "", parents: [] } }),
    },
    issues: { createComment: write("issues.createComment"), listComments: write("issues.listComments") },
    securityAdvisories: { listRepositoryAdvisories: async () => ({ data: [] }), listGlobalAdvisories: async () => ({ data: [] }) },
  };
  const readClient: GitHubReadClient = client;
  return { client: readClient, reads, writes };
}

let supervisor: DryRunDeps["supervisor"];

function deps(source: string, client: GitHubReadClient, extra: Partial<DryRunDeps> = {}): DryRunDeps {
  const env: NodeJS.ProcessEnv = { PATIENT_REPO: "acme/patient", STERNWAY_SOURCE_REPO: source, STERNWAY_CONFIG: configPath };
  const classifier = async () => ({ classification: "mechanical", reason: "test" });
  supervisor ??= createWrightSupervisor(join(root, "supervisor"));
  return { env, client, classifier, supervisor, now: () => new Date("2026-12-21T02:00:00Z"), ...extra };
}

describe("runDryRun", { timeout: 120_000 }, () => {
  it("runs trace, expose, pick and resolve for real, stops at verify, and makes no GitHub write at all", async () => {
    const { client, reads, writes } = recordingClient(fixture.fixSha);
    const stateRoot = join(root, "state-a");
    const progress: string[] = [];
    const result = await runDryRun({ pr: 1, stateRoot }, deps(fixture.dir, client, { progress: (line) => progress.push(line) }));

    expect(writes).toEqual([]);
    expect(reads).toEqual(["pulls.get 1"]);
    expect(result).toMatchObject({ stateRoot, fixFrom: "api", fix: { pr: 1, mergeSha: fixture.fixSha, title: "fix: trim both ends", body: "Trims both ends.", testFiles: ["test/parse.test.mjs"] } });
    expect(result.trace).toMatchObject({ origin: "unknown", reason: "NO_GOOD_TAG" });
    expect(result.cells).toEqual([
      expect.objectContaining({ id: "sw-1-2.x", exposure: "affected", exposeReason: expect.stringMatching(/^assertion: /), pick: expect.objectContaining({ result: "clean" }), outcome: "dry_run", step: "verify", reason: DRY_RUN_VERIFY }),
      expect.objectContaining({ id: "sw-1-1.x", exposure: "not_affected", outcome: "ended", step: "expose", refusal: expect.objectContaining({ code: "NOT_AFFECTED" }) }),
      expect.objectContaining({ id: "sw-1-0.x", exposure: "unknown", outcome: "ended", refusal: expect.objectContaining({ code: "EXPOSURE_UNKNOWN" }) }),
    ]);
    expect(result.notes).toEqual([expect.stringContaining("GITHUB_TOKEN is not set"), expect.stringContaining("Tirion was not found")]);
    expect(progress.join("")).toContain("cell sw-1-2.x");

    // Nothing reached the patient's remote, and the logs are under the dry run's own state folder.
    expect(await git(fixture.dir, "branch", "--list", "sternway/*")).toBe("");
    expect(result.runDir.startsWith(join(stateRoot, "runs"))).toBe(true);
    const log = await readFile(join(result.runDir, "night.jsonl"), "utf8");
    expect(log).toContain('"command":"once --dry-run"');
    expect(log).not.toContain('"agent":"Registrar"');
    // verify's own start/done lines name the Assayer; none of its work (tests, push, gate wait) happened.
    for (const event of ['"event":"step.tests"', '"event":"step.pushed"', '"event":"assayer.wait"', '"event":"step.gate"']) expect(log).not.toContain(event);

    const summary = dryRunSummary(result);
    expect(summary).toContain("nothing was pushed");
    expect(summary).toContain("sw-1-2.x (2.x at");
    expect(summary).toContain(`end: dry_run at verify: ${DRY_RUN_VERIFY}`);
    expect(summary).toContain("trace: origin unknown (NO_GOOD_TAG)");
  });

  it("picks with no global git identity (empty HOME and global config), committing as Sternway", async () => {
    const { client, writes } = recordingClient(fixture.fixSha);
    const stateRoot = join(root, "state-no-identity");
    const result = await withoutGlobalGitConfig(join(root, "empty-home"), () => runDryRun({ pr: 1, line: "2.x", stateRoot }, deps(fixture.dir, client)));
    expect(writes).toEqual([]);
    expect(result.cells).toEqual([expect.objectContaining({ id: "sw-1-2.x", pick: expect.objectContaining({ result: "clean" }), outcome: "dry_run", step: "verify" })]);
    const picked = join(stateRoot, "worktrees", "sw-1-2.x");
    expect(await git(picked, "log", "-1", "--format=%cn <%ce>")).toBe("Sternway <sternway@users.noreply.github.com>");
  });

  it("reads the fix from git history when the rate limit is hit, says so, and keeps to one line", async () => {
    const amended = await createExposureRepo(join(root, "amended"));
    await git(amended.dir, "commit", "-q", "--amend", "-m", "fix: trim both ends (#1)");
    const fixSha = await git(amended.dir, "rev-parse", "HEAD");
    const { client, reads, writes } = recordingClient(fixSha, RATE_LIMITED);
    const result = await runDryRun({ pr: 1, line: "1.x", stateRoot: join(root, "state-b") }, deps(amended.dir, client, { env: { PATIENT_REPO: "acme/patient", STERNWAY_SOURCE_REPO: amended.dir, STERNWAY_CONFIG: configPath, GITHUB_TOKEN: "t" } }));
    expect(result).toMatchObject({ fixFrom: "git", fix: { mergeSha: fixSha, title: "fix: trim both ends (#1)" } });
    expect(result.cells.map((cell) => cell.id)).toEqual(["sw-1-1.x"]);
    expect(result.notes[0]).toBe(`${RATE_LIMIT_NOTE}; PR #1 came from the clone's git history instead`);
    expect(reads).toEqual(["pulls.get 1"]);
    expect(writes).toEqual([]);
    expect(await pullsFromSubject(join(root, "state-b", "clones", "source"), fixSha)).toEqual([{ number: 1, title: "fix: trim both ends (#1)", mergedAt: expect.any(String), mergeSha: fixSha }]);
    expect(await pullsFromSubject(join(root, "state-b", "clones", "source"), amended.lines["2.x"])).toEqual([]);
  });

  it("falls back to git history when the fork has no such PR (404), and fails clearly when no commit names it", async () => {
    const amended = await createExposureRepo(join(root, "fork"));
    await git(amended.dir, "commit", "-q", "--amend", "-m", "fix: trim both ends (#1)");
    const notFound = recordingClient("", { status: 404, message: "Not Found" });
    const result = await runDryRun({ pr: 1, line: "0.x", stateRoot: join(root, "state-c") }, deps(amended.dir, notFound.client));
    expect(result.fixFrom).toBe("git");
    expect(result.notes).toContain("PR #1 is not on GitHub as acme/patient's (a fork has none of its upstream's PRs); it came from the clone's git history");

    const missing = recordingClient("", RATE_LIMITED);
    await expect(runDryRun({ pr: 99, stateRoot: join(root, "state-c") }, deps(amended.dir, missing.client))).rejects.toThrow(/no commit on origin\/main has a subject ending with "\(#99\)"/);
  });

  it("refuses a line that is not configured, a fix that is not on the source line, and passes other GitHub errors on", async () => {
    const ok = recordingClient(fixture.fixSha);
    await expect(runDryRun({ pr: 1, line: "9.x", stateRoot: join(root, "state-d") }, deps(fixture.dir, ok.client))).rejects.toThrow(/--line 9.x is not one of the configured lines/);
    const offLine = recordingClient(fixture.lines["2.x"]);
    const branchOnly = await git(fixture.dir, "rev-parse", "2.x");
    expect(branchOnly).toBe(fixture.lines["2.x"]);
    await git(fixture.dir, "checkout", "-q", "2.x");
    try {
      const { commitFile } = await import("../helpers/git-repo.js");
      const onLine = await commitFile(fixture.dir, "src/line-only.mjs", "export const x = 1;\n", "fix: only on 2.x");
      const lineOnly = recordingClient(onLine);
      await expect(runDryRun({ pr: 1, stateRoot: join(root, "state-e") }, deps(fixture.dir, lineOnly.client))).rejects.toThrow(/is not on origin\/main/);
    } finally {
      await git(fixture.dir, "checkout", "-q", "main");
    }
    expect(offLine.writes).toEqual([]);
    const broken = recordingClient("", { status: 500, message: "Server Error" });
    await expect(runDryRun({ pr: 1, stateRoot: join(root, "state-e") }, deps(fixture.dir, broken.client))).rejects.toThrow("Server Error");
  });
});

describe("dry-run guards and summary", () => {
  it("refuses every write the crew could reach", async () => {
    await expect(DRY_RUN_GITHUB.createOrUpdateDraftPr({ owner: "a", repo: "b" }, { head: "sternway/x", base: "5.x", title: "t", body: "b" }, "k")).rejects.toThrow(/dry run/);
    await expect(DRY_RUN_OMEGA(["delegated-work"])).rejects.toThrow(/Omega/);
    await expect(DRY_RUN_SONAR.waitForAnalysis("p", "sha", { branch: "b" }, 1, 1)).rejects.toThrow(/SonarQube/);
    await expect(DRY_RUN_SONAR.projectStatus("p", { branch: "b" })).rejects.toThrow(/dry run/);
    await expect(DRY_RUN_SONAR.issues("p", { branch: "b" })).rejects.toThrow(/dry run/);
  });

  it("describes a found origin, a conflicted pick and an unreached cell", () => {
    expect(
      traceSummary({ pr: 1, good: "v5.8.0", bad: "b".repeat(40), probes: 6, skips: 1, origin: { sha: "a".repeat(40), pr: 6990, introducedIn: "v5.8.1" }, ranges: [{ line: "5.x", introduced: "v5.8.1", fixed: "unreleased", confirmed: true }, { line: "4.x", introduced: "v4.29.0", fixed: "unreleased", confirmed: false }] }),
    ).toBe("trace: origin aaaaaaaaaaaa from PR #6990, first released in v5.8.1; good v5.8.0, bad bbbbbbbbbbbb; 6 bisect probe(s), 1 skipped; ranges: 5.x since v5.8.1 (confirmed), 4.x since v4.29.0 (not confirmed)");
    expect(traceSummary({ pr: 1, probes: 0, skips: 0, origin: { sha: "c".repeat(40) }, ranges: [] })).toContain("ranges: none");
    expect(cellSummary({ id: "sw-1-4.x", line: "4.x", baseSha: "d".repeat(40), exposure: "affected", pick: { result: "conflict", conflictClass: "semantic", reason: "API moved", files: ["lib/reply.js"] }, outcome: "ended", step: "resolve", reason: "WORKER_NOT_ADMITTED: x" })).toBe(
      ["sw-1-4.x (4.x at dddddddddddd)", "  exposure: affected", "  pick: conflict, semantic (lib/reply.js): API moved", "  end: ended at resolve: WORKER_NOT_ADMITTED: x"].join("\n"),
    );
    expect(cellSummary({ id: "sw-1-4.x", line: "4.x", baseSha: "d".repeat(40), outcome: "error" })).toContain("exposure: not reached\n  pick: not reached\n  end: error");
  });
});

describe("createDryRunHandler", { timeout: 120_000 }, () => {
  it("prints the summary and exits 0, or the error and 1", async () => {
    const io = { out: vi.fn(), err: vi.fn() };
    const { client } = recordingClient(fixture.fixSha);
    const base = deps(fixture.dir, client);
    const handler = createDryRunHandler({ ...base, io });
    await expect(handler({ kind: "once", pr: 1, line: "1.x", dryRun: true, state: join(root, "state-f") })).resolves.toBe(0);
    expect(String(io.out.mock.calls[0]?.[0])).toContain("sw-1-1.x (1.x at");
    await expect(handler({ kind: "once", pr: 1 })).resolves.toBe(1);
    expect(String(io.err.mock.calls.at(-1)?.[0])).toContain("not a dry run");
  });
});
