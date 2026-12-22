import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitHubAdapter } from "../../src/adapters/github.js";
import {
  POLICY_NOTE,
  assertRegistrable,
  buildPrBody,
  gateReasons,
  parseOmegaRecord,
  prTitle,
  runRegistrar,
  sonarViewUrl,
  sourcePrUrl,
  type RegistrarDeps,
  type RegistrarInput,
} from "../../src/crew/registrar.js";
import { advisoryPaths } from "../../src/advisory/paths.js";
import { CheckpointStore, type CellCheckpoint } from "../../src/durability/checkpoint.js";
import { writeFileAtomic } from "../../src/durability/fsutil.js";
import { Journal } from "../../src/durability/journal.js";
import { RunLog } from "../../src/durability/runlog.js";
import type { Cell, Trace } from "../../src/types.js";
import { makeCell } from "../fixtures/cell.js";
import { FileGitHub, fakeOmega, omegaCalls } from "../fixtures/fake-github.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const HEAD = "1111111111111111111111111111111111111111";
const REPO = { owner: "acme", repo: "patient" };
const NIGHT = "2026-12-19";

function verifiedCell(overrides: Partial<Cell> = {}): Cell {
  return makeCell({
    status: "queued",
    exposure: "affected",
    evidenceDir: "runs/2026-12-19/evidence/sw-7343-5.x",
    pick: { result: "conflict", conflictClass: "semantic", reason: "the limits differ", files: ["lib/headers.js"] },
    wright: { sessionId: "sess_abc", attempts: 1, costUsd: 0.25, exitCode: 0, commitSha: HEAD, subagentSessionId: "subagent_1" },
    verify: {
      headSha: HEAD,
      redBefore: true,
      greenAfter: true,
      suitePassed: true,
      tests: "red_to_green",
      suite: "passed",
      pushed: true,
      evidencePath: "runs/2026-12-19/evidence/sw-7343-5.x/verify.json",
      sonar: { status: "OK", conditions: [], analysedSha: HEAD, target: { branch: "sternway/sw-7343-5.x" }, issues: [] },
    },
    ...overrides,
  });
}

const TRACE: Trace = {
  pr: 7343,
  probes: 6,
  skips: 0,
  origin: { sha: "2222222222222222222222222222222222222222", pr: 17, title: "perf: faster headers", introducedIn: "v5.1.0" },
  ranges: [
    { line: "5.x", introduced: "v5.1.0", fixed: "unreleased", confirmed: true },
    { line: "4.x", introduced: "v4.9.0", fixed: "unreleased", confirmed: false },
  ],
};

const ADVISORY_SUMMARY = [
  "What: fix: reject bad header (#7343, https://github.com/acme/patient/pull/7343).",
  "Origin: 2222222222222222222222222222222222222222 (#17), first released in v5.1.0.",
  "Affected: 5.x >=5.1.0 (fix unreleased); 4.x unconfirmed.",
  "Backports: none yet.",
  "Draft advisory. Sternway never publishes; a maintainer reviews and files it.",
  "",
].join("\n");

describe("buildPrBody", () => {
  const body = (cell: Cell, trace?: Trace) =>
    buildPrBody({
      cell,
      repo: REPO,
      exposeEvidencePath: "runs/2026-12-19/evidence/sw-7343-5.x/expose.json",
      sonarUrl: sonarViewUrl("acme_patient", cell.verify?.sonar?.target),
      ...(trace === undefined ? {} : { trace }),
    });

  it("states the evidence plainly (snapshot)", () => {
    const advisory = { summary: ADVISORY_SUMMARY, osvPath: "runs/2026-12-19/advisories/7343.osv.json" };
    expect(buildPrBody({ cell: verifiedCell(), repo: REPO, exposeEvidencePath: "runs/2026-12-19/evidence/sw-7343-5.x/expose.json", sonarUrl: sonarViewUrl("acme_patient", verifiedCell().verify?.sonar?.target), trace: TRACE, advisory })).toMatchSnapshot();
  });

  it("says clean pick, no Tirion, and leaves out the origin without a trace", () => {
    const text = body(verifiedCell({ pick: { result: "clean", sha: HEAD } }));
    expect(text).toContain("Clean pick, no Tirion.");
    expect(text).toContain("Clean cherry-pick of `0123456789abcdef0123456789abcdef01234567`");
    expect(text).not.toContain("## Origin");
    expect(text.trimEnd().endsWith(POLICY_NOTE)).toBe(true);
  });

  it("reports an unknown origin and an unconfirmed range", () => {
    const text = body(verifiedCell({ line: "4.x", id: "sw-7343-4.x" }), { ...TRACE, origin: "unknown", reason: "more than 3 skips in a row" });
    expect(text).toContain("The commit that introduced the bug is unknown: more than 3 skips in a row.");
    expect(text).toContain("Affected on `4.x`: introduced v4.9.0, fixed unreleased (unconfirmed");
  });

  it("links the Sonar PR view when the gate was read for a PR", () => {
    expect(sonarViewUrl("k", { pullRequest: "42" }, "https://sonar.example/")).toBe("https://sonar.example/summary/new_code?id=k&pullRequest=42");
    expect(sonarViewUrl("k", undefined)).toBe("https://sonarcloud.io/summary/new_code?id=k");
    expect(prTitle(verifiedCell())).toBe("[5.x] fix: reject bad header (backport of #7343)");
  });
});

describe("sourcePrUrl", () => {
  it("links to the patient repo without upstream and to upstream with it", () => {
    expect(sourcePrUrl(REPO, 6929)).toBe("https://github.com/acme/patient/pull/6929");
    expect(sourcePrUrl(REPO, 6929, undefined)).toBe("https://github.com/acme/patient/pull/6929");
    expect(sourcePrUrl(REPO, 6929, "fastify/fastify")).toBe("https://github.com/fastify/fastify/pull/6929");
  });

  it("puts the fix link of a PR body on upstream and names the draft PR's own repo nowhere else", () => {
    const cell = verifiedCell();
    const text = buildPrBody({ cell, repo: REPO, upstream: "fastify/fastify", exposeEvidencePath: "runs/2026-12-19/evidence/sw-7343-5.x/expose.json", sonarUrl: sonarViewUrl("acme_patient", cell.verify?.sonar?.target) });
    expect(text.split("\n")[0]).toContain("(https://github.com/fastify/fastify/pull/7343)");
    expect(text).not.toContain("github.com/acme/patient");
  });
});

describe("Registrar helpers", () => {
  it("refuses to register a cell its verify record does not prove", () => {
    expect(() => assertRegistrable(verifiedCell())).not.toThrow();
    const cell = verifiedCell();
    const bad = { ...cell, verify: { ...cell.verify, suitePassed: false, sonar: { status: "ERROR", conditions: [], analysedSha: HEAD } } } as Cell;
    expect(() => assertRegistrable(bad)).toThrow(/suite did not pass; the SonarQube gate is not OK/);
    const stale = { ...cell, verify: { ...cell.verify, sonar: { status: "OK", conditions: [], analysedSha: "other" } } } as Cell;
    expect(() => assertRegistrable(stale)).toThrow(/another head/);
    expect(() => assertRegistrable(makeCell())).toThrow(/red->green is not proven/);
  });

  it("parses Omega's JSON and the gate's reasons", () => {
    expect(parseOmegaRecord("not json")).toBeUndefined();
    expect(parseOmegaRecord('{"record":{"id":"odw-1"}}')).toEqual({ id: "odw-1" });
    expect(gateReasons({ exitCode: 1, stdout: '{"record":{"summary":{"status":"rejected","blockedReason":"why"}}}', stderr: "" })).toEqual(["why", "gate status rejected"]);
    expect(gateReasons({ exitCode: 3, stdout: "", stderr: "boom\n" })).toEqual(["omega exited 3: boom"]);
  });
});

describe("runRegistrar", { timeout: 60_000 }, () => {
  let root: string;
  let github: FileGitHub;
  let checkpoints: CheckpointStore;
  let omegaLog: string;

  beforeEach(async () => {
    root = await makeTempDir("registrar");
    github = new FileGitHub(root);
    checkpoints = new CheckpointStore(join(root, "state"));
    omegaLog = join(root, "omega-calls.jsonl");
  });

  afterEach(async () => {
    await removeTempDir(root);
  });

  function input(cell = verifiedCell()): RegistrarInput {
    return { cell, worktreePath: join(root, "wt"), runDir: join(root, "runs", NIGHT), stateRoot: join(root, "state"), repo: REPO, sonar: { projectKey: "acme_patient" }, trace: TRACE };
  }

  function deps(extra: Partial<RegistrarDeps> = {}, ...omegaArgs: string[]): RegistrarDeps {
    return {
      github: github.adapter(join(root, "state")),
      omega: fakeOmega(omegaLog, ...omegaArgs),
      checkpoints,
      runLog: new RunLog(join(root, "runs"), { night: NIGHT }),
      ...extra,
    };
  }

  it("creates a draft PR when none exists and records every Omega receipt and the passed gate", async () => {
    const out = await runRegistrar(input(), deps());

    expect(out).toMatchObject({ action: "created", pr: { number: 100, draft: true }, gate: { status: "passed", reasons: [], recordId: "odw-fake-patch-release-gate-6" } });
    const [create, ...more] = github.createCalls();
    expect(more).toEqual([]);
    expect(create).toMatchObject({ head: "sternway/sw-7343-5.x", base: "5.x", draft: true });
    expect(String(create?.body)).toContain(POLICY_NOTE);
    expect(String(create?.body)).toContain("<!-- sternway:gh.pr:registrar:sw-7343-5.x -->");
    expect(String(create?.body)).not.toContain("## Advisory draft");

    expect(omegaCalls(omegaLog).map((call) => call.subcommand)).toEqual(["patch-capture", "from-subagent", "review", "merge", "rest", "patch-release-gate"]);
    const [capture, session, review, merge, rest, gate] = omegaCalls(omegaLog);
    expect(capture?.args).toEqual(expect.arrayContaining(["--workspace", join(root, "wt"), "--patch-base", verifiedCell().baseSha, "--json"]));
    expect(session?.args).toEqual(expect.arrayContaining(["subagent_1", "--subagent-session-store", join(root, "state", "subagents.json")]));
    expect(review?.args.slice(0, 1)).toEqual(["odw-fake-from-subagent-2"]);
    expect(merge?.args).toEqual(expect.arrayContaining(["odw-fake-from-subagent-2", "--review-record-id", "odw-fake-review-3", "--accepted-artifact-ref", out.pr.url]));
    expect(rest?.args).toEqual(expect.arrayContaining(["odw-fake-merge-4", "--archived-transcript-ref", verifiedCell().verify?.evidencePath]));
    expect(gate?.args).toEqual(
      expect.arrayContaining(["odw-fake-patch-capture-1", "--review-record-id", "odw-fake-review-3", "--merge-record-id", "odw-fake-merge-4", "--rest-record-id", "odw-fake-rest-5", "--check"]),
    );

    const saved = await checkpoints.load("sw-7343-5.x");
    expect(saved?.lastDoneStep).toBe("register");
    expect(saved?.cell.status).toBe("backported");
    expect(saved?.cell.pr).toEqual({ number: 100, url: out.pr.url, draft: true });
    expect(saved?.cell.omega).toEqual({
      patchRecordId: "odw-fake-patch-capture-1",
      sessionRecordId: "odw-fake-from-subagent-2",
      reviewRecordId: "odw-fake-review-3",
      mergeRecordId: "odw-fake-merge-4",
      restRecordId: "odw-fake-rest-5",
      gate: { status: "passed", reasons: [], recordId: "odw-fake-patch-release-gate-6" },
    });
  });

  it("updates the body of the PR that already exists for the head, and skips finished sub-steps on a rerun", async () => {
    const client = github.client();
    await client.pulls.create({ ...REPO, head: "sternway/sw-7343-5.x", base: "5.x", title: "old", body: "old body", draft: true });

    const out = await runRegistrar(input(), deps());
    expect(out).toMatchObject({ action: "updated", pr: { number: 100 } });
    expect(github.createCalls()).toHaveLength(1);
    const update = github.read().calls.find((call) => call.method === "pulls.update")?.params;
    expect(update).toMatchObject({ pull_number: 100 });
    expect(update).not.toHaveProperty("draft");
    expect(String(update?.body)).toContain("## Red to green");

    const again = await runRegistrar(input(), deps());
    expect(again.action).toBeUndefined();
    expect(github.read().calls.filter((call) => call.method.startsWith("pulls.")).map((call) => call.method)).toEqual(["pulls.create", "pulls.list", "pulls.update"]);
    expect(omegaCalls(omegaLog)).toHaveLength(6);
  });

  it("opens no second PR after a crash between the create call and the checkpoint write", async () => {
    const crashing = new CheckpointStore(join(root, "state"));
    const save = crashing.save.bind(crashing);
    crashing.save = async (checkpoint: CellCheckpoint) => {
      if (checkpoint.cell.pr !== undefined) throw new Error("killed before the checkpoint");
      return save(checkpoint);
    };
    await expect(runRegistrar(input(), deps({ checkpoints: crashing }))).rejects.toThrow("killed before the checkpoint");
    expect(github.createCalls()).toHaveLength(1);
    expect((await checkpoints.load("sw-7343-5.x"))?.cell.pr).toBeUndefined();

    const out = await runRegistrar(input(), deps());
    expect(out).toMatchObject({ action: "updated", pr: { number: 100 } });
    expect(github.createCalls()).toHaveLength(1);
    const journal = await new Journal(join(root, "state")).entries();
    expect(journal.map((entry) => [entry.kind, entry.phase])).toEqual([
      ["gh.pr.create", "intent"],
      ["gh.pr.create", "done"],
      ["gh.pr.update", "intent"],
      ["gh.pr.update", "done"],
    ]);
  });

  it("puts the Herald's summary and the .osv.json path in the body when the fix has an advisory draft", async () => {
    await writeFileAtomic(advisoryPaths(join(root, "runs", NIGHT), 7343).md, ADVISORY_SUMMARY);
    await runRegistrar(input(), deps());
    const body = String(github.createCalls()[0]?.body);
    expect(body).toContain("## Advisory draft\n\n" + ADVISORY_SUMMARY.trimEnd() + "\n\nOSV record: `runs/" + NIGHT + "/advisories/7343.osv.json`.");
  });

  it("records a failed release gate with its reasons, keeps the draft and does not retry", async () => {
    const out = await runRegistrar(input(), deps({}, "--fake-gate", "fail"));
    expect(out.gate).toEqual({ status: "failed", reasons: ["Rest-cycle consolidation status is needs_review.", "gate status rejected"], recordId: "odw-fake-patch-release-gate-6" });
    expect(out.cell.status).toBe("backported");
    expect(out.pr.draft).toBe(true);

    await runRegistrar(input(), deps({}, "--fake-gate", "pass"));
    expect(omegaCalls(omegaLog).filter((call) => call.subcommand === "patch-release-gate")).toHaveLength(1);
    expect((await checkpoints.load("sw-7343-5.x"))?.cell.omega?.gate?.status).toBe("failed");
    expect(await readFile(join(root, "runs", NIGHT, "night.jsonl"), "utf8")).toContain('"event":"step.gate"');
  });

  it("records a clean pick's session from its evidence, and a failed receipt as a failed gate", async () => {
    const clean = verifiedCell({ pick: { result: "clean", sha: HEAD } });
    delete clean.wright;
    const out = await runRegistrar(input(clean), deps({}, "--fake-fail", "review"));
    expect(out.gate).toEqual({ status: "failed", reasons: ["omega delegated-work review did not return a record"] });
    const [, session] = omegaCalls(omegaLog);
    expect(session?.subcommand).toBe("run");
    expect(session?.args).toEqual(expect.arrayContaining(["--command", process.execPath, "--work-item-id", "sw-7343-5.x"]));
    expect(out.receipts).toMatchObject({ patchRecordId: "odw-fake-patch-capture-1", sessionRecordId: "odw-fake-run-2" });
    expect(out.receipts.reviewRecordId).toBeUndefined();
  });
});

describe("trust policy guard", () => {
  it("the GitHub adapter has no merge or ready call", async () => {
    const methods = Object.getOwnPropertyNames(GitHubAdapter.prototype);
    expect(methods.filter((name) => /merge(?!d)|ready/i.test(name))).toEqual([]);
    const source = await readFile(new URL("../../src/adapters/github.ts", import.meta.url), "utf8");
    for (const forbidden of ["pulls.merge", "merge(", "ready_for_review", "markReady", "draft: false"]) expect(source).not.toContain(forbidden);
  });

  it("the Registrar never sends draft:false and never calls a merge endpoint", async () => {
    const source = await readFile(new URL("../../src/crew/registrar.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/draft:\s*false/);
    expect(source).not.toMatch(/pulls\.merge|ready_for_review|markReady/);
  });
});
