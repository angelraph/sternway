import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureClone } from "../../src/adapters/git.js";
import type { MergedPr } from "../../src/adapters/github.js";
import { auditPair, localFixLister, namesPr, resolveSince, runAudit, selectFixes, type AuditDeps, type AuditRow } from "../../src/audit/audit.js";
import { apiFixLister, createAuditHandler } from "../../src/audit/command.js";
import { auditHeadline, auditMarkdown, statusCounts } from "../../src/audit/report.js";
import { readQueue } from "../../src/crew/harbormaster.js";
import { runShellCommand, type CommandRunner } from "../../src/crew/surveyor.js";
import type { Fix } from "../../src/types.js";
import { AUDIT_LINES, auditConfig, backportPull, createAuditRepo, type AuditRepo } from "../fixtures/audit-repo.js";
import { killHard, makeTempDir, removeTempDir, spawnUntil } from "../helpers/child.js";

let root: string;
let fixture: AuditRepo;
let counter = 0;

beforeAll(async () => {
  root = await makeTempDir("audit");
  fixture = await createAuditRepo(root);
}, 60_000);

afterAll(async () => {
  await removeTempDir(root);
});

const repoRef = { owner: "acme", repo: "patient" };

/** A fresh state/ and runs/ with the audit's own clone of the patient. */
async function freshDeps(lines: readonly string[] = AUDIT_LINES, extra: Partial<AuditDeps> = {}): Promise<AuditDeps> {
  counter++;
  const base = join(root, `run-${counter}`);
  const stateRoot = join(base, "state");
  const clone = await ensureClone(fixture.dir, join(stateRoot, "audit", "clone"));
  return { config: auditConfig(lines), clone, repoRef, stateRoot, runsRoot: join(base, "runs"), ...extra };
}

function countingRunner(): CommandRunner & { cwds: string[] } {
  const cwds: string[] = [];
  const runner = (async (command, options) => {
    cwds.push(options.cwd);
    return runShellCommand(command, options);
  }) as CommandRunner & { cwds: string[] };
  runner.cwds = cwds;
  return runner;
}

function byLine(rows: readonly AuditRow[]): Record<string, AuditRow> {
  return Object.fromEntries(rows.map((row) => [row.line, row]));
}

describe("runAudit: one status per (fix x line)", { timeout: 120_000 }, () => {
  let rows: Record<string, AuditRow>;
  let deps: AuditDeps;
  let result: Awaited<ReturnType<typeof runAudit>>;

  beforeAll(async () => {
    deps = await freshDeps(AUDIT_LINES, { pullsInto: async (line) => (line === "5.x" ? [backportPull()] : []), now: () => new Date("2026-12-21T03:00:00.000Z") });
    result = await runAudit({ only: 1, queue: true }, deps);
    rows = byLine(result.file.fixes);
  }, 120_000);

  it("finds backports by cherry-pick, by subject, by merged PR and by the fix commit itself", () => {
    expect(rows["3.x"]).toMatchObject({ status: "backported", backportVia: "cherry-pick" });
    expect(rows["4.x"]).toMatchObject({ status: "backported", backportVia: "subject" });
    expect(rows["5.x"]).toMatchObject({ status: "backported", backportVia: "pr", backportRef: "https://github.com/acme/patient/pull/9" });
    expect(rows["7.x"]).toMatchObject({ status: "backported", backportVia: "fix-commit", backportRef: fixture.fixSha });
  });

  it("proves red as affected-not-backported and green as not-affected", () => {
    expect(rows["2.x"]?.status).toBe("affected-not-backported");
    expect(rows["1.x"]?.status).toBe("not-affected");
  });

  it("says unknown on MODULE_NOT_FOUND and on a failed setup, never a guess", () => {
    expect(rows["0.x"]).toMatchObject({ status: "unknown" });
    expect(rows["0.x"]?.reason).toMatch(/^module_not_found/);
    expect(rows["6.x"]?.reason).toMatch(/^setup_failed/);
  });

  it("writes audit.json, audit.md, audit.jsonl and relative evidence", async () => {
    expect(result.dir).toBe(join(deps.runsRoot, "audit-2026-12-21"));
    const file = JSON.parse(await readFile(result.jsonPath, "utf8")) as typeof result.file;
    expect(file).toMatchObject({ repo: "acme/patient", since: "2000-01-01", lines: [...AUDIT_LINES] });
    for (const row of file.fixes) {
      expect(row.evidence).not.toMatch(/^\//);
      await expect(readFile(join(result.dir, row.evidence), "utf8")).resolves.toContain("sw-1-");
    }
    const md = await readFile(result.mdPath, "utf8");
    expect(md).toContain("**1 fix still ships broken on 2.x (proved by their own tests).**");
    expect(md).toContain("| backported | 4 |");
    const log = await readFile(join(result.dir, "audit.jsonl"), "utf8");
    expect(log).toContain('"event":"audit.start"');
    expect(log).toContain('"event":"audit.end"');
    expect(result.ran).toBe(AUDIT_LINES.length);
  });

  it("--queue hands the affected pair to the night queue once", async () => {
    expect(result.queued).toEqual(["sw-1-2.x"]);
    expect((await readQueue(deps.stateRoot)).map((cell) => cell.id)).toEqual(["sw-1-2.x"]);
    const again = await runAudit({ only: 1, queue: true, lines: ["2.x"] }, deps);
    expect(again.queued).toEqual([]);
  });

  it("does not resume a finished plan: the same options start a new audit", async () => {
    const next = await runAudit({ only: 1, lines: ["1.x"] }, deps);
    expect(next.resumed).toBe(false);
  });
});

describe("runAudit: resume after a kill", { timeout: 120_000 }, () => {
  it("restarts at the next undone pair and never re-runs a finished one", async () => {
    const lines = ["0.x", "1.x", "2.x", "3.x"];
    const deps = await freshDeps(lines);
    const argsPath = join(root, `crash-${counter}.json`);
    await writeFile(argsPath, JSON.stringify({ clone: deps.clone, stateRoot: deps.stateRoot, runsRoot: deps.runsRoot, lines, hangOn: "2.x" }));
    const child = await spawnUntil("audit-crash-child.ts", [argsPath], "HANGING");
    await killHard(child);

    const runner = countingRunner();
    const result = await runAudit({ only: 1, lines }, { ...deps, runner });
    expect(result.resumed).toBe(true);
    expect(result.reused).toBe(2);
    expect(result.ran).toBe(2);
    expect(runner.cwds).toHaveLength(1);
    expect(runner.cwds[0]).toContain("sw-1-2.x");
    expect(result.file.fixes.map((row) => row.status)).toEqual(["unknown", "not-affected", "affected-not-backported", "backported"]);
    const log = await readFile(join(result.dir, "audit.jsonl"), "utf8");
    expect(log).toContain('"event":"process.resumed"');
  });
});

describe("audit pieces", { timeout: 60_000 }, () => {
  it("lists fixes from the clone's \"(#N)\" subjects, selected by title", async () => {
    const deps = await freshDeps();
    const listed = await localFixLister(deps.clone, deps.config)("2000-01-01T00:00:00.000Z");
    expect(listed.fixes.map((fix) => fix.pr)).toEqual([1, 3]);
    expect(listed.fixes[1]?.testFiles).toEqual([]);
    expect(listed.from).toBe("git");
  });

  it("says unknown with NO_TEST_IN_FIX for a fix without a test", async () => {
    const deps = await freshDeps(["2.x"]);
    const result = await runAudit({ only: 3 }, deps);
    expect(result.file.fixes[0]).toMatchObject({ pr: 3, status: "unknown" });
    expect(result.file.fixes[0]?.reason).toMatch(/^NO_TEST_IN_FIX/);
  });

  it("resolves --since from an ISO date or a ref, and refuses anything else", async () => {
    const deps = await freshDeps();
    expect(await resolveSince(deps.clone, "2026-01-02")).toBe("2026-01-02T00:00:00.000Z");
    expect(await resolveSince(deps.clone, "1.x")).toMatch(/^\d{4}-/);
    await expect(resolveSince(deps.clone, "no-such-ref")).rejects.toThrow(/neither an ISO date nor a ref/);
  });

  it("refuses a missing line and a PR that is not a selected fix", async () => {
    await expect(runAudit({ lines: ["9.x"] }, await freshDeps(["9.x"]))).rejects.toThrow(/no branch origin\/9.x/);
    await expect(runAudit({ only: 2 }, await freshDeps(["1.x"]))).rejects.toThrow(/PR #2 is not a selected fix/);
  });

  it("notes a failed GitHub read and keeps the git evidence", async () => {
    const deps = await freshDeps(["3.x"], { pullsInto: () => Promise.reject(new Error("offline")) });
    const result = await runAudit({ only: 1 }, deps);
    expect(result.file.notes.join()).toContain("merged PRs into 3.x could not be read (offline)");
    expect(result.file.fixes[0]?.status).toBe("backported");
  });

  it("auditPair writes the backport evidence", async () => {
    const deps = await freshDeps(["3.x"]);
    const [fix] = (await localFixLister(deps.clone, deps.config)("2000-01-01T00:00:00.000Z")).fixes;
    if (fix === undefined) throw new Error("no fix");
    const { RunLog } = await import("../../src/durability/runlog.js");
    const runLog = new RunLog(deps.runsRoot, { night: "audit-x", stem: "audit" });
    const row = await auditPair({ fix, line: "3.x", baseSha: "", clone: deps.clone, auditRoot: join(deps.stateRoot, "audit"), runLog, config: deps.config, repoRef, pulls: [], now: () => new Date() });
    expect(row.evidence).toBe("evidence/sw-1-3.x/backport.json");
  });

  it("namesPr matches #N and /pull/N but not #N0", () => {
    expect(namesPr("Backport of #12", 12)).toBe(true);
    expect(namesPr("see https://github.com/a/b/pull/12.", 12)).toBe(true);
    expect(namesPr("Backport of #120", 12)).toBe(false);
    expect(namesPr("#120 and #12", 12)).toBe(true);
  });

  it("selectFixes keeps merge order, --only and the newest --limit", () => {
    const fix = (pr: number, mergedAt: string) => ({ pr, mergedAt }) as Fix;
    const fixes = [fix(3, "2026-01-03"), fix(1, "2026-01-01"), fix(2, "2026-01-02")];
    expect(selectFixes(fixes, {}).map((item) => item.pr)).toEqual([1, 2, 3]);
    expect(selectFixes(fixes, { limit: 2 }).map((item) => item.pr)).toEqual([2, 3]);
    expect(selectFixes(fixes, { only: 2 }).map((item) => item.pr)).toEqual([2]);
  });
});

describe("audit report", () => {
  const row = (pr: number, line: string, status: AuditRow["status"], extra: Partial<AuditRow> = {}): AuditRow => ({ pr, title: `fix: ${pr} | pipe`, mergedAt: "2026-01-01", line, status, evidence: `evidence/sw-${pr}-${line}/expose.json`, ...extra });

  it("counts only from the rows and orders lines by version", () => {
    const fixes = [row(1, "10.x", "affected-not-backported"), row(1, "9.x", "affected-not-backported"), row(2, "9.x", "affected-not-backported"), row(2, "10.x", "backported", { backportRef: "abcdef0123456789" })];
    expect(auditHeadline({ fixes, lines: ["10.x", "9.x"] })).toBe("2 fixes still ship broken on 9.x/10.x (proved by their own tests)");
    expect(auditHeadline({ fixes: [], lines: ["10.x", "9.x"] })).toBe("No fix still ships broken on 9.x/10.x (proved by their own tests)");
    expect(statusCounts(fixes)).toEqual({ "affected-not-backported": 3, backported: 1, "not-affected": 0, unknown: 0 });
    const md = auditMarkdown({ generatedAt: "g", repo: "a/b", since: "s", sinceIso: "i", lines: ["9.x", "10.x", "11.x"], fixesFrom: "git", notes: ["a note"], fixes: [...fixes, row(3, "9.x", "unknown")] });
    expect(md).toContain("`abcdef012345`");
    expect(md).toContain(String.raw`fix: 1 \| pipe`);
    expect(md).toContain("1 pair could not be proven either way");
    expect(md).toContain("- a note");
    expect(md).toContain("| - |");
  });
});

describe("sternway audit (handler)", { timeout: 120_000 }, () => {
  function io() {
    return { out: vi.fn<(text: string) => void>(), err: vi.fn<(text: string) => void>() };
  }

  it("clones the patient, audits offline from git history and prints the headline", async () => {
    counter++;
    const base = join(root, `cli-${counter}`);
    const out = io();
    const env = { PATIENT_REPO: "acme/patient", STERNWAY_SOURCE_REPO: fixture.dir, STERNWAY_CONFIG: fixture.configPath };
    const handler = createAuditHandler({ io: out, env, stateRoot: join(base, "state"), runsRoot: join(base, "runs") });
    expect(await handler({ kind: "audit", lines: ["1.x", "2.x"], only: 1, limit: 5 })).toBe(0);
    expect(out.out.mock.calls[0]?.[0]).toContain("1 fix still ships broken on 2.x");
    expect(out.err.mock.calls.map((call) => call[0]).join("")).toContain("GITHUB_TOKEN is not set");
  });

  it("exits 1 with the reason on an error", async () => {
    const out = io();
    expect(await createAuditHandler({ io: out, env: {} })({ kind: "audit" })).toBe(1);
    expect(await createAuditHandler({ io: out, env: {} })({ kind: "admit" })).toBe(1);
    expect(out.err.mock.calls[0]?.[0]).toContain("PATIENT_REPO");
  });

  it("apiFixLister keeps PRs the clone has and notes the others", async () => {
    const deps = await freshDeps();
    const pr = (number: number, mergeSha: string): MergedPr => ({ number, title: "fix: x", body: "", labels: [], mergeSha, mergedAt: "2026-01-01T00:00:00Z", files: ["src/parse.mjs", "test/parse.test.mjs"], additions: 1, deletions: 1 }) as MergedPr;
    const github = { listMergedPrs: async () => [pr(1, fixture.fixSha), pr(4, "e".repeat(40))] };
    const listed = await apiFixLister(github, repoRef, deps.config, deps.clone)("2000-01-01T00:00:00.000Z");
    expect(listed.fixes.map((fix) => fix.testFiles)).toEqual([["test/parse.test.mjs"]]);
    expect(listed.notes?.[0]).toContain("PR #4");
  });
});
