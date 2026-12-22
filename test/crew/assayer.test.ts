import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { remoteSha } from "../../src/adapters/git.js";
import { SonarClient, type SonarTarget } from "../../src/adapters/sonarcloud.js";
import {
  failedConditions,
  issueRecord,
  runAssayer,
  sonarTargetFor,
  type AssayerDeps,
  type AssayerInput,
  type NoChangeEvidence,
  type VerifyEvidence,
} from "../../src/crew/assayer.js";
import { runShellCommand, type CommandRunner } from "../../src/crew/surveyor.js";
import { buildTaskFile } from "../../src/crew/wright.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { Journal } from "../../src/durability/journal.js";
import { RunLog } from "../../src/durability/runlog.js";
import { makeCell } from "../fixtures/cell.js";
import { FileGitHub } from "../fixtures/fake-github.js";
import { BROKEN_SUITE, NIGHT, TESTS, createAssayerRepo, prepareCell, wrightRetryCommit, type AssayerRepo, type PreparedCell } from "../fixtures/assayer-repo.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";
import { git } from "../helpers/git-repo.js";

let root: string;
let fx: AssayerRepo;

beforeAll(async () => {
  root = await makeTempDir("assayer");
  fx = await createAssayerRepo(root);
}, 60_000);

afterAll(async () => {
  await removeTempDir(root);
});

// ---------------------------------------------------------------- a fake SonarQube Cloud behind the real client

interface GateReply {
  status: string;
  conditions?: unknown[];
}

interface FakeSonarOptions {
  /** SHAs whose analysis has finished. */
  analysed?: string[];
  /** One reply per project_status call; the last one repeats. */
  gates?: GateReply[];
  issues?: unknown[];
  unreachable?: boolean;
}

function fakeSonar(options: FakeSonarOptions): { client: SonarClient; calls: URL[] } {
  const calls: URL[] = [];
  let gateCalls = 0;
  let time = 0;
  let waiting: SonarTarget | undefined;
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const fetchFn = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url);
    if (options.unreachable === true) throw new TypeError("fetch failed");
    // The list endpoints carry no target in the query, so answer for the target waitForAnalysis was given.
    const analysisDate = "2025-12-22T00:00:00+0000";
    if (url.pathname === "/api/project_pull_requests/list") {
      const key = waiting !== undefined && "pullRequest" in waiting ? waiting.pullRequest : "";
      return reply({ pullRequests: (options.analysed ?? []).map((sha) => ({ key, analysisDate, commit: { sha } })) });
    }
    if (url.pathname === "/api/project_branches/list") {
      const name = waiting !== undefined && "branch" in waiting ? waiting.branch : "";
      return reply({ branches: (options.analysed ?? []).map((sha) => ({ name, analysisDate, commit: { sha } })) });
    }
    if (url.pathname === "/api/qualitygates/project_status") {
      const gates = options.gates ?? [{ status: "OK" }];
      const gate = gates[Math.min(gateCalls++, gates.length - 1)] ?? { status: "OK" };
      return reply({ projectStatus: { status: gate.status, conditions: gate.conditions ?? [] } });
    }
    const issues = options.issues ?? [];
    return reply({ issues, paging: { total: issues.length } });
  };
  const client = new SonarClient({
    fetch: fetchFn as typeof fetch,
    token: "t",
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
  });
  const wait = client.waitForAnalysis.bind(client);
  client.waitForAnalysis = async (projectKey, sha, target, timeoutSec, pollSec) => {
    waiting = target;
    return wait(projectKey, sha, target, timeoutSec, pollSec);
  };
  return { client, calls };
}

/** The calls that name their target in the query; the list endpoints take the project only. */
const isGateRead = (url: URL): boolean => url.pathname === "/api/qualitygates/project_status" || url.pathname === "/api/issues/search";

// ---------------------------------------------------------------- harness

const sonarConfig = { organization: "o", projectKey: "p", analysisTimeoutSec: 30, pollSec: 10, gateOn: "branch" as const };
const prSonarConfig = { ...sonarConfig, gateOn: "pull_request" as const };
const REPO = { owner: "acme", repo: "patient" };

function makeInput(prepared: PreparedCell, extra: Partial<AssayerInput> = {}): AssayerInput {
  return { cell: prepared.cell, worktreePath: prepared.worktreePath, runDir: fx.runDir, repo: REPO, config: { tests: TESTS, sonar: sonarConfig }, ...extra };
}

/** The input of a cell whose gate is read on its draft PR. */
function makePrInput(prepared: PreparedCell, extra: Partial<AssayerInput> = {}): AssayerInput {
  return makeInput(prepared, { config: { tests: TESTS, sonar: prSonarConfig }, ...extra });
}

const fakeGithub = () => new FileGitHub(fx.root);

function createsFor(prepared: PreparedCell): Record<string, unknown>[] {
  return fakeGithub()
    .createCalls()
    .filter((call) => call.head === `sternway/${prepared.cell.id}`);
}

function counting(): { runner: CommandRunner; commands: string[] } {
  const commands: string[] = [];
  return {
    commands,
    runner: (command, options) => {
      commands.push(command);
      return runShellCommand(command, options);
    },
  };
}

const checkpoints = () => new CheckpointStore(fx.stateRoot);
const journal = () => new Journal(fx.stateRoot);
const runLog = () => new RunLog(join(root, "runs"), { night: NIGHT });

function makeDeps(sonar: SonarClient, extra: Partial<AssayerDeps> = {}): AssayerDeps {
  return { checkpoints: checkpoints(), journal: journal(), runLog: runLog(), sonar, github: fakeGithub().adapter(fx.stateRoot), ...extra };
}

async function pushEntries(cellId: string): Promise<{ phase: string; data?: Record<string, unknown> }[]> {
  return (await journal().entries()).filter((entry) => entry.kind === "git-push" && entry.key.startsWith(`assayer.push:${cellId}:`));
}

async function readVerify(path: string | undefined): Promise<VerifyEvidence> {
  return JSON.parse(await readFile(path ?? "", "utf8")) as VerifyEvidence;
}

const branchOf = (prepared: PreparedCell) => `sternway/${prepared.cell.id}`;

const OK_GATE = { status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK", actualValue: "92" }] };
const ERROR_GATE = {
  status: "ERROR",
  conditions: [
    { metricKey: "new_coverage", status: "ERROR", actualValue: "50", errorThreshold: "80" },
    { metricKey: "new_duplicated_lines_density", status: "OK", actualValue: "0" },
  ],
};
const ISSUE = { key: "AX-1", rule: "javascript:S1481", severity: "MAJOR", component: "p:src/parse.mjs", line: 1, message: "Remove the unused variable", status: "OPEN" };

// ---------------------------------------------------------------- the step

describe("runAssayer", { timeout: 90_000 }, () => {
  it("passes a clean pick: red from the Surveyor's evidence, green, suite, push, gate OK", async () => {
    const prepared = await prepareCell(fx, 11, "clean", true);
    const sonar = fakeSonar({ analysed: [prepared.head], gates: [OK_GATE], issues: [ISSUE] });
    const { runner, commands } = counting();

    const out = await runAssayer(makeInput(prepared), makeDeps(sonar.client, { runner }));

    expect(out).toMatchObject({ result: "passed", next: "Registrar", tests: "red_to_green", headSha: prepared.head, push: "pushed" });
    expect(commands).toHaveLength(2); // green + suite; red came from expose.json
    expect(await remoteSha(fx.dir, "origin", branchOf(prepared))).toBe(prepared.head);

    const saved = await checkpoints().load(prepared.cell.id);
    expect(saved?.lastDoneStep).toBe("verify");
    expect(saved?.cell.verify).toMatchObject({ headSha: prepared.head, redBefore: true, greenAfter: true, suitePassed: true, suite: "passed", pushed: true });
    expect(saved?.cell.verify?.sonar).toEqual({
      status: "OK",
      conditions: [],
      analysedSha: prepared.head,
      target: { branch: branchOf(prepared) },
      issues: [{ key: "AX-1", rule: "javascript:S1481", severity: "MAJOR", component: "p:src/parse.mjs", file: "src/parse.mjs", line: 1, message: "Remove the unused variable" }],
    });

    const evidence = await readVerify(saved?.cell.verify?.evidencePath);
    expect(saved?.cell.verify?.evidencePath).toBe(join(fx.runDir, "evidence", prepared.cell.id, "verify.json"));
    expect(evidence).toMatchObject({ cellId: prepared.cell.id, headSha: prepared.head, baseSha: fx.lines["2.x"], tests: "red_to_green", exitCode: 0, red: { source: "expose", classification: "affected" }, suite: { passed: true, exitCode: 0 } });
    expect(evidence.testVersions).toEqual([{ path: "test/parse.test.mjs", version: "fix_merge", sha: fx.fixSha }]);

    const status = sonar.calls.find((url) => url.pathname === "/api/qualitygates/project_status");
    expect(status?.searchParams.get("branch")).toBe(branchOf(prepared));
    expect(status?.searchParams.has("pullRequest")).toBe(false);
    expect(await git(prepared.worktreePath, "status", "--porcelain")).toBe("");
    expect(await readFile(runLog().jsonlPath, "utf8")).toContain('"agent":"Assayer"');
  });

  it("runs the red check itself without stored exposure, and reads the PR's gate when a PR exists", async () => {
    const prepared = await prepareCell(fx, 12, "resolved");
    const sonar = fakeSonar({ analysed: [prepared.head], gates: [OK_GATE] });
    const { runner, commands } = counting();

    const out = await runAssayer(makeInput(prepared, { pullRequest: 42 }), makeDeps(sonar.client, { runner }));

    expect(out).toMatchObject({ result: "passed", tests: "red_to_green", sonar: { target: { pullRequest: "42" } } });
    expect(commands).toHaveLength(3);
    expect((await readVerify(out.cell.verify?.evidencePath)).red).toMatchObject({ source: "run", classification: "affected", reason: { rule: "assertion" } });
    for (const url of sonar.calls.filter(isGateRead)) {
      expect(url.searchParams.get("pullRequest")).toBe("42");
      expect(url.searchParams.has("branch")).toBe(false);
    }
    // The red run went to the base and came back: on the branch, at the head, nothing left over.
    expect(await git(prepared.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branchOf(prepared));
    expect(await git(prepared.worktreePath, "rev-parse", "HEAD")).toBe(prepared.head);
    expect(await git(prepared.worktreePath, "status", "--porcelain")).toBe("");
  });

  it("sends a gate ERROR back to the Wright with the failures, then passes the retried head", async () => {
    const first = await prepareCell(fx, 13, "resolved", true);
    const sonar = fakeSonar({ analysed: [first.head], gates: [ERROR_GATE], issues: [ISSUE] });

    const retry = await runAssayer(makeInput(first), makeDeps(sonar.client));

    expect(retry).toMatchObject({ result: "retry", retry: true, next: "Wright", tests: "red_to_green" });
    expect(retry.sonarFeedback).toEqual({
      conditions: [{ metricKey: "new_coverage", status: "ERROR", actualValue: "50", errorThreshold: "80" }],
      issues: [{ key: "AX-1", rule: "javascript:S1481", severity: "MAJOR", component: "p:src/parse.mjs", line: 1, message: "Remove the unused variable" }],
    });
    const task = buildTaskFile({
      cell: retry.cell,
      diff: "",
      conflict: {},
      targetFiles: {},
      allowed: { files: [], globs: [] },
      maxDiffRatio: 3,
      ...(retry.sonarFeedback === undefined ? {} : { sonar: retry.sonarFeedback }),
    });
    expect(task).toContain("quality gate failed");
    expect(task).toContain("`AX-1` javascript:S1481 in `p:src/parse.mjs:1`: Remove the unused variable");
    expect(retry.cell.status).toBe("running");

    const second = await wrightRetryCommit(first);
    const ok = fakeSonar({ analysed: [second.head], gates: [OK_GATE] });
    const out = await runAssayer(makeInput(second), makeDeps(ok.client));
    expect(out).toMatchObject({ result: "passed", headSha: second.head, push: "pushed" });
    expect(await remoteSha(fx.dir, "origin", branchOf(second))).toBe(second.head);
  });

  it("refuses GATE_FAILED_TWICE when the retried head fails the gate again", async () => {
    const first = await prepareCell(fx, 14, "resolved", true);
    expect((await runAssayer(makeInput(first), makeDeps(fakeSonar({ analysed: [first.head], gates: [ERROR_GATE] }).client))).result).toBe("retry");

    const second = await wrightRetryCommit(first);
    const out = await runAssayer(makeInput(second), makeDeps(fakeSonar({ analysed: [second.head], gates: [ERROR_GATE] }).client));

    expect(out).toMatchObject({ result: "refused", refusal: { code: "GATE_FAILED_TWICE" }, cell: { status: "refused" } });
    expect(out.refusal?.detail).toContain("after 2 Wright attempts");
    expect((await checkpoints().load(first.cell.id))?.cell.refusal?.code).toBe("GATE_FAILED_TWICE");
  });

  it("refuses a clean pick's failed gate at once: the Wright cannot rework it", async () => {
    const prepared = await prepareCell(fx, 15, "clean", true);
    const out = await runAssayer(makeInput(prepared), makeDeps(fakeSonar({ analysed: [prepared.head], gates: [ERROR_GATE] }).client));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "GATE_FAILED_TWICE" } });
    expect(out.refusal?.detail).toContain("clean pick");
  });

  it("sends still_red back to the Wright with the failing output, before any push or Sonar call", async () => {
    const prepared = await prepareCell(fx, 16, "unfixed", true);
    const sonar = fakeSonar({ analysed: [prepared.head] });

    const out = await runAssayer(makeInput(prepared), makeDeps(sonar.client));

    expect(out).toMatchObject({ result: "retry", retry: true, tests: "still_red" });
    expect(out.sonarFeedback).toMatchObject({ conditions: [], issues: [], tests: { verdict: "still_red", timedOut: false } });
    expect(out.sonarFeedback?.tests?.outputTail.join("\n")).toContain("parse trims both ends");
    expect(sonar.calls).toEqual([]);
    expect(await remoteSha(fx.dir, "origin", branchOf(prepared))).toBeUndefined();
    expect(out.cell.verify).toMatchObject({ redBefore: true, greenAfter: false, tests: "still_red" });

    const task = buildTaskFile({ cell: out.cell, diff: "", conflict: {}, targetFiles: {}, allowed: { files: [], globs: [] }, maxDiffRatio: 3, ...(out.sonarFeedback === undefined ? {} : { sonar: out.sonarFeedback }) });
    expect(task).toContain("the fix's tests still fail on this branch");
    expect(task).not.toContain("quality gate failed");
  });

  it("refuses SUITE_BROKEN with the suite's last lines as evidence once no retry is left", async () => {
    const prepared = await prepareCell(fx, 17, "clean", true);
    const sonar = fakeSonar({ analysed: [prepared.head] });
    const input = makeInput(prepared, { config: { tests: { ...TESTS, suite: BROKEN_SUITE }, sonar: sonarConfig } });

    const out = await runAssayer(input, makeDeps(sonar.client));

    expect(out).toMatchObject({ result: "refused", tests: "broke_suite", refusal: { code: "SUITE_BROKEN" } });
    expect(out.refusal?.detail).toContain("exit 3");
    expect(out.cell.verify).toMatchObject({ redBefore: true, greenAfter: true, suitePassed: false, suite: "failed", failure: { verdict: "broke_suite", exitCode: 3 } });
    const evidence = await readVerify(out.cell.verify?.evidencePath);
    expect(evidence).toMatchObject({ tests: "broke_suite", suite: { passed: false, exitCode: 3 } });
    expect(evidence.suite?.outputTail).toContain("suite says no");
    expect(sonar.calls).toEqual([]);
  });

  it("retries a broken suite while the Wright has attempts left", async () => {
    const prepared = await prepareCell(fx, 18, "resolved", true);
    const input = makeInput(prepared, { config: { tests: { ...TESTS, suite: BROKEN_SUITE }, sonar: sonarConfig } });
    const out = await runAssayer(input, makeDeps(fakeSonar({}).client));
    expect(out).toMatchObject({ result: "retry", sonarFeedback: { tests: { verdict: "broke_suite", exitCode: 3 } } });
  });

  it("skips the push when the remote branch already has the head", async () => {
    const prepared = await prepareCell(fx, 19, "clean", true);
    await git(prepared.worktreePath, "push", "-q", "origin", `HEAD:refs/heads/${branchOf(prepared)}`);

    const out = await runAssayer(makeInput(prepared), makeDeps(fakeSonar({ analysed: [prepared.head] }).client));

    expect(out).toMatchObject({ result: "passed", push: "skipped" });
    expect((await pushEntries(prepared.cell.id)).map((entry) => [entry.phase, entry.data?.result])).toEqual([
      ["intent", undefined],
      ["done", "skipped"],
    ]);
  });

  it("waits, neither passing nor refusing, while SonarQube is unreachable or has no result", async () => {
    const prepared = await prepareCell(fx, 20, "clean", true);
    const { runner, commands } = counting();

    const unreachable = await runAssayer(makeInput(prepared), makeDeps(fakeSonar({ unreachable: true }).client, { runner }));
    expect(unreachable).toMatchObject({ result: "waiting", waiting: true, push: "pushed" });
    expect(unreachable.reason).toContain("fetch failed");
    expect(unreachable.next).toBeUndefined();

    const notYet = await runAssayer(makeInput(prepared), makeDeps(fakeSonar({ analysed: [] }).client, { runner }));
    expect(notYet).toMatchObject({ result: "waiting", waiting: true });
    expect(notYet.reason).toContain("timed out after 30s");

    const noGate = await runAssayer(makeInput(prepared), makeDeps(fakeSonar({ analysed: [prepared.head], gates: [{ status: "NONE" }] }).client, { runner }));
    expect(noGate).toMatchObject({ result: "waiting", reason: expect.stringContaining("status NONE") as unknown });

    const saved = await checkpoints().load(prepared.cell.id);
    expect(saved?.lastDoneStep).not.toBe("verify");
    expect(saved?.cell.status).toBe("running");
    expect(saved?.cell.verify?.sonar).toBeUndefined();
    expect(commands).toHaveLength(2); // tests and suite ran once; the waits re-ran nothing
    expect(await readFile(runLog().jsonlPath, "utf8")).toContain('"event":"assayer.wait"');
  });

  it("resumes after a crash between push and gate read without pushing or waiting again", async () => {
    const prepared = await prepareCell(fx, 21, "clean", true);
    const { runner, commands } = counting();

    // The gate read fails after the push: the pass ends waiting, the push is recorded.
    expect((await runAssayer(makeInput(prepared), makeDeps(fakeSonar({ unreachable: true }).client, { runner }))).result).toBe("waiting");
    // A crash after the journal's done but before the checkpoint recorded the push.
    const store = checkpoints();
    const saved = await store.load(prepared.cell.id);
    if (saved?.cell.verify === undefined) throw new Error("expected a verify record");
    const withoutPush = { ...saved.cell.verify };
    delete withoutPush.pushed;
    await store.save({ ...saved, cell: { ...saved.cell, verify: withoutPush } });

    const resumed = await runAssayer(makeInput(prepared), makeDeps(fakeSonar({ analysed: [prepared.head], gates: [OK_GATE] }).client, { runner }));
    expect(resumed).toMatchObject({ result: "passed" });
    expect(resumed.push).toBeUndefined();
    expect((await pushEntries(prepared.cell.id)).map((entry) => entry.phase)).toEqual(["intent", "done"]);

    // The gate result for this head is stored: no Sonar call at all, no test re-run.
    const silent = fakeSonar({ unreachable: true });
    const again = await runAssayer(makeInput(prepared), makeDeps(silent.client, { runner }));
    expect(again).toMatchObject({ result: "passed", sonar: { status: "OK", analysedSha: prepared.head } });
    expect(silent.calls).toEqual([]);
    expect(commands).toHaveLength(2);
  });

  it("gateOn pull_request: opens one draft PR after the push, then reads the gate for the PR", async () => {
    const prepared = await prepareCell(fx, 71, "clean", true);
    const sonar = fakeSonar({ analysed: [prepared.head], gates: [OK_GATE] });

    const out = await runAssayer(makePrInput(prepared), makeDeps(sonar.client));

    expect(out).toMatchObject({ result: "passed", push: "pushed" });
    const [create, ...more] = createsFor(prepared);
    expect(more).toEqual([]);
    expect(create).toMatchObject({ head: branchOf(prepared), base: "2.x", draft: true, title: `[2.x] ${prepared.cell.fix.title} (backport of #${prepared.cell.fix.pr})` });
    expect(String(create?.body)).toContain("Quality gate: not read yet.");
    expect(String(create?.body)).toContain("<!-- sternway:gh.pr:registrar:" + prepared.cell.id + " -->");
    const number = out.cell.pr?.number;
    expect(out.cell.pr).toMatchObject({ draft: true, early: true });
    expect(out.sonar?.target).toEqual({ pullRequest: String(number) });
    for (const url of sonar.calls.filter(isGateRead)) expect(url.searchParams.get("pullRequest")).toBe(String(number));
    const saved = await checkpoints().load(prepared.cell.id);
    expect(saved?.cell.pr?.number).toBe(number);
    expect(await readFile(runLog().jsonlPath, "utf8")).toContain('"event":"pr.opened"');
    const entries = (await journal().entries()).filter((entry) => entry.key === `assayer.pr:${prepared.cell.id}`);
    expect(entries.map((entry) => entry.phase)).toEqual(["intent", "done"]);
  });

  it("gateOn pull_request: a PR opened before the push sequence finished is checkpointed before the gate wait, and a second pass opens nothing", async () => {
    const prepared = await prepareCell(fx, 72, "clean", true);
    const first = await runAssayer(makePrInput(prepared), makeDeps(fakeSonar({ unreachable: true }).client));
    expect(first).toMatchObject({ result: "waiting", cell: { pr: { draft: true } } });
    expect((await checkpoints().load(prepared.cell.id))?.cell.pr?.number).toBe(first.cell.pr?.number);

    const second = await runAssayer(makePrInput(prepared), makeDeps(fakeSonar({ analysed: [prepared.head], gates: [OK_GATE] }).client));
    expect(second).toMatchObject({ result: "passed", sonar: { target: { pullRequest: String(first.cell.pr?.number) } } });
    expect(createsFor(prepared)).toHaveLength(1);
  });

  it("gateOn pull_request: a kill between the PR intent and done opens no second PR", async () => {
    const prepared = await prepareCell(fx, 73, "clean", true);
    const real = fakeGithub().adapter(fx.stateRoot);
    const killed: AssayerDeps["github"] = {
      createOrUpdateDraftPr: async (...args) => {
        await real.createOrUpdateDraftPr(...args);
        throw new Error("killed before the journal's done");
      },
    };
    await expect(runAssayer(makePrInput(prepared), makeDeps(fakeSonar({}).client, { github: killed }))).rejects.toThrow("killed");
    expect(createsFor(prepared)).toHaveLength(1);
    expect((await checkpoints().load(prepared.cell.id))?.cell.pr).toBeUndefined();
    const phases = (await journal().entries()).filter((entry) => entry.key === `assayer.pr:${prepared.cell.id}`).map((entry) => entry.phase);
    expect(phases).toEqual(["intent"]);

    const out = await runAssayer(makePrInput(prepared), makeDeps(fakeSonar({ analysed: [prepared.head], gates: [OK_GATE] }).client));
    expect(out).toMatchObject({ result: "passed", cell: { pr: { draft: true } } });
    expect(createsFor(prepared)).toHaveLength(1);
    expect(fakeGithub().read().calls.filter((call) => call.method === "pulls.update" && call.params.pull_number === out.cell.pr?.number)).toHaveLength(1);
  });

  it("gateOn pull_request: the PR opens only after the push, as a draft from the cell's branch", async () => {
    const prepared = await prepareCell(fx, 79, "clean", true);
    const real = fakeGithub().adapter(fx.stateRoot);
    const seen: { remote: string | undefined; draft: boolean | undefined }[] = [];
    const github: AssayerDeps["github"] = {
      createOrUpdateDraftPr: async (...args) => {
        const pr = await real.createOrUpdateDraftPr(...args);
        seen.push({ remote: await remoteSha(fx.dir, "origin", branchOf(prepared)), draft: pr.draft });
        return pr;
      },
    };
    const out = await runAssayer(makePrInput(prepared), makeDeps(fakeSonar({ analysed: [prepared.head], gates: [OK_GATE] }).client, { github }));
    expect(out.result).toBe("passed");
    expect(seen).toEqual([{ remote: prepared.head, draft: true }]);
    expect(out.cell.pr?.draft).toBe(true);
    // The adapter refuses any head outside sternway/*, so the early PR cannot come from another branch.
    await expect(real.createOrUpdateDraftPr(REPO, { head: "main", base: "2.x", title: "t", body: "b" }, "k")).rejects.toThrow();
  });

  it("gateOn pull_request: a cell that already has a PR opens nothing new", async () => {
    const prepared = await prepareCell(fx, 74, "clean", true);
    const cell = { ...prepared.cell, pr: { number: 555, url: "https://github.com/acme/patient/pull/555", draft: true as const } };
    const sonar = fakeSonar({ analysed: [prepared.head], gates: [OK_GATE] });
    const out = await runAssayer(makePrInput({ ...prepared, cell }), makeDeps(sonar.client));
    expect(out).toMatchObject({ result: "passed", sonar: { target: { pullRequest: "555" } } });
    expect(createsFor(prepared)).toEqual([]);
  });

  it("gateOn branch: no PR from the Assayer, the gate is read for the branch", async () => {
    const prepared = await prepareCell(fx, 75, "clean", true);
    const sonar = fakeSonar({ analysed: [prepared.head], gates: [OK_GATE] });
    const out = await runAssayer(makeInput(prepared), makeDeps(sonar.client));
    expect(out).toMatchObject({ result: "passed", sonar: { target: { branch: branchOf(prepared) } } });
    expect(out.cell.pr).toBeUndefined();
    expect(createsFor(prepared)).toEqual([]);
  });

  it("gateOn pull_request: opens no PR when the fix's tests stay red or the suite fails", async () => {
    const unfixed = await prepareCell(fx, 76, "unfixed", true);
    expect(await runAssayer(makePrInput(unfixed), makeDeps(fakeSonar({}).client))).toMatchObject({ result: "retry", tests: "still_red" });
    expect(createsFor(unfixed)).toEqual([]);

    const broken = await prepareCell(fx, 77, "clean", true);
    const input = makePrInput(broken, { config: { tests: { ...TESTS, suite: BROKEN_SUITE }, sonar: prSonarConfig } });
    expect(await runAssayer(input, makeDeps(fakeSonar({}).client))).toMatchObject({ result: "refused", refusal: { code: "SUITE_BROKEN" } });
    expect(createsFor(broken)).toEqual([]);
  });

  it("gateOn pull_request: a replay (publish false) opens no PR", async () => {
    const prepared = await prepareCell(fx, 78, "clean", true);
    const out = await runAssayer(makePrInput(prepared, { publish: false }), makeDeps(fakeSonar({}).client));
    expect(out).toMatchObject({ result: "passed" });
    expect(out.cell.pr).toBeUndefined();
    expect(createsFor(prepared)).toEqual([]);
  });

  it("ends NO_CHANGE for an empty head: no test run, no push, no PR, Tirion's message kept as the explanation", async () => {
    const prepared = await prepareCell(fx, 90, "empty", true);
    const sonar = fakeSonar({ analysed: [prepared.head] });
    const { runner, commands } = counting();

    const out = await runAssayer(makePrInput(prepared), makeDeps(sonar.client, { runner }));

    expect(out).toMatchObject({ result: "refused", refusal: { code: "NO_CHANGE" }, cell: { status: "needs_human", refusal: { code: "NO_CHANGE" } } });
    expect(out.refusal?.detail).toContain("Tirion found the line already handles this and made no change; a person should confirm.");
    expect(out.refusal?.detail).toContain("No change: 2.x already handles this");
    expect(commands).toEqual([]);
    expect(sonar.calls).toEqual([]);
    expect(createsFor(prepared)).toEqual([]);
    expect(await remoteSha(fx.dir, "origin", branchOf(prepared))).toBeUndefined();
    expect(await pushEntries(prepared.cell.id)).toEqual([]);
    expect((await checkpoints().load(prepared.cell.id))?.cell).toMatchObject({ status: "needs_human", refusal: { code: "NO_CHANGE" } });

    const evidence = JSON.parse(await readFile(join(fx.runDir, "evidence", prepared.cell.id, "no-change.json"), "utf8")) as NoChangeEvidence;
    expect(evidence).toMatchObject({ cellId: prepared.cell.id, baseSha: fx.lines["2.x"], headSha: prepared.head, subject: "No change: 2.x already handles this" });
    expect(evidence.message).toContain("so nothing to backport");
    expect(await readFile(runLog().jsonlPath, "utf8")).toContain('"code":"NO_CHANGE"');
  });

  it("runs the fix's version of the test on the head: the line's own copy of the test file proves nothing", async () => {
    const prepared = await prepareCell(fx, 91, "own_test", true);
    const sonar = fakeSonar({ analysed: [prepared.head] });

    const out = await runAssayer(makeInput(prepared), makeDeps(sonar.client));

    expect(out).toMatchObject({ result: "retry", tests: "still_red" });
    expect(out.sonarFeedback?.tests?.outputTail.join("\n")).toContain("parse trims both ends");
    expect(sonar.calls).toEqual([]);
    expect(await remoteSha(fx.dir, "origin", branchOf(prepared))).toBeUndefined();
    const evidence = await readVerify(out.cell.verify?.evidencePath);
    expect(evidence.testVersions).toEqual([{ path: "test/parse.test.mjs", version: "fix_merge", sha: fx.fixSha }]);
    // The worktree is back on the head with the line's own copy, nothing left over.
    expect(await git(prepared.worktreePath, "rev-parse", "HEAD")).toBe(prepared.head);
    expect(await git(prepared.worktreePath, "status", "--porcelain")).toBe("");
  });

  it("refuses EXPOSURE_UNKNOWN when the stored exposure for the base is not red", async () => {
    const prepared = await prepareCell(fx, 22, "clean");
    const dir = join(fx.runDir, "evidence", prepared.cell.id);
    await mkdir(dir, { recursive: true });
    const reason = { exposure: "not_affected", rule: "exit_zero", match: "exit code 0" };
    await writeFile(
      join(dir, "expose.json"),
      JSON.stringify({ baseSha: fx.lines["2.x"], fixMergeSha: fx.fixSha, command: "x", exitCode: 0, timedOut: false, classification: "not_affected", reason, outputTail: [] }),
    );
    const sonar = fakeSonar({});
    const out = await runAssayer(makeInput(prepared), makeDeps(sonar.client));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "EXPOSURE_UNKNOWN" } });
    expect(sonar.calls).toEqual([]);
  });

  it("refuses EXPOSURE_UNKNOWN with setup.json when the dependency setup fails before the red run", async () => {
    const prepared = await prepareCell(fx, 61, "clean");
    const commands: string[] = [];
    const runner: CommandRunner = async (command, options) => {
      commands.push(command);
      if (command === "install") return { exitCode: 1, timedOut: false, output: "npm error code ETARGET\nnpm error notarget find-my-way\n", durationMs: 4 };
      return runShellCommand(command, options);
    };
    const sonar = fakeSonar({});
    const input = makeInput(prepared, { config: { tests: { ...TESTS, setup: "install" }, sonar: sonarConfig } });
    const out = await runAssayer(input, makeDeps(sonar.client, { runner }));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "EXPOSURE_UNKNOWN" }, cell: { status: "refused" } });
    expect(out.refusal?.detail).toContain("tests.setup `install` failed before the red run");
    expect(commands).toEqual(["install"]);
    const setup = JSON.parse(await readFile(join(fx.runDir, "evidence", prepared.cell.id, "setup.json"), "utf8")) as { outputTail: string[] };
    expect(setup.outputTail).toEqual(["npm error code ETARGET", "npm error notarget find-my-way"]);
    expect(sonar.calls).toEqual([]);
    expect(await git(prepared.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branchOf(prepared));
  });

  it("refuses EXPOSURE_UNKNOWN, not still_red, when the setup fails before the green run", async () => {
    const prepared = await prepareCell(fx, 62, "clean", true);
    const runner: CommandRunner = async (command, options) =>
      command === "install" ? { exitCode: null, timedOut: true, output: "", durationMs: 4 } : runShellCommand(command, options);
    const logged: boolean[] = [];
    const input = makeInput(prepared, { config: { tests: { ...TESTS, setup: "install" }, sonar: sonarConfig } });
    const out = await runAssayer(input, makeDeps(fakeSonar({}).client, { runner, setupLog: async (_cwd, setup) => logged.push(setup.ok) }));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "EXPOSURE_UNKNOWN" } });
    expect(out.refusal?.detail).toContain("before the green run");
    expect(out.refusal?.detail).toContain("timed out");
    expect(logged).toEqual([false]);
  });

  it("installs before the suite and refuses EXPOSURE_UNKNOWN when that install fails", async () => {
    const prepared = await prepareCell(fx, 63, "clean", true);
    let installs = 0;
    const runner: CommandRunner = async (command, options) => {
      if (command !== "install") {
        const result = await runShellCommand(command, options);
        // node_modules goes away after the green run, so the suite's install is not cached and runs (and fails).
        await rm(join(options.cwd, "node_modules"), { recursive: true, force: true });
        return result;
      }
      installs++;
      return installs === 1 ? { exitCode: 0, timedOut: false, output: "", durationMs: 1 } : { exitCode: 1, timedOut: false, output: "npm error E404", durationMs: 1 };
    };
    const input = makeInput(prepared, { config: { tests: { ...TESTS, setup: "install" }, sonar: sonarConfig } });
    const out = await runAssayer(input, makeDeps(fakeSonar({}).client, { runner }));
    expect(out).toMatchObject({ result: "refused", refusal: { code: "EXPOSURE_UNKNOWN" } });
    expect(out.refusal?.detail).toContain("before the suite");
    expect(installs).toBe(2);
  });

  it("refuses to verify a branch that is not at the commit it was given, and comes back from a detached HEAD", async () => {
    const prepared = await prepareCell(fx, 23, "clean");
    await git(prepared.worktreePath, "checkout", "-q", "--detach", fx.lines["2.x"]);
    const wrong = { ...prepared, cell: { ...prepared.cell, pick: { result: "clean" as const, sha: fx.lines["2.x"] } } };
    await expect(runAssayer(makeInput(wrong), makeDeps(fakeSonar({}).client))).rejects.toThrow(/not at the commit to verify/);
    expect(await git(prepared.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branchOf(prepared));
  });
});

describe("Assayer helpers", () => {
  it("targets the PR when one exists, the cell branch otherwise", () => {
    const cell = makeCell();
    expect(sonarTargetFor(cell)).toEqual({ branch: "sternway/sw-7343-5.x" });
    expect(sonarTargetFor(cell, 7)).toEqual({ pullRequest: "7" });
  });

  it("keeps only failed conditions and maps issue components to files", () => {
    expect(failedConditions([{ status: "OK" }, { status: "ERROR", metricKey: "m" }, null, "x"])).toEqual([{ status: "ERROR", metricKey: "m" }]);
    expect(issueRecord({ key: "k", rule: "r", message: "m", component: "plain.js" })).toEqual({ key: "k", rule: "r", message: "m", component: "plain.js", file: "plain.js" });
  });
});
