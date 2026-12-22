import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider, ModelRequest } from "@future-agi/omega-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cherryPickInProgress } from "../../src/adapters/git.js";
import {
  CONFLICT_FILE,
  askClassifier,
  classifierAgent,
  classifierPrompt,
  classifyByRules,
  createOmegaClassifier,
  isContextOnlyHunk,
  lineEdits,
  parseClassifierVerdict,
  providerFromEnvironment,
  runPilot,
  type ClassifierRequest,
  type ConflictClassifier,
  type ConflictReport,
  type PilotInput,
  type RuleInput,
} from "../../src/crew/pilot.js";
import { Journal } from "../../src/durability/journal.js";
import { RunLog } from "../../src/durability/runlog.js";
import type { Cell, NightLogLine } from "../../src/types.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";
import { commitFile, git } from "../helpers/git-repo.js";
import { createPilotRepo, pilotCell, type PilotLine, type PilotRepo } from "../fixtures/pilot-repo.js";

let root: string;
let fixture: PilotRepo;
let runLog: RunLog;

beforeAll(async () => {
  root = await makeTempDir("pilot");
  fixture = await createPilotRepo(root);
  runLog = new RunLog(join(root, "runs"), { night: "2026-12-19", now: () => new Date("2026-12-19T15:00:00.000Z") });
}, 60_000);

afterAll(async () => {
  await removeTempDir(root);
});

const config = {
  sensitivePaths: ["lib/security/**"],
  tests: { testGlobs: ["test/**"] },
  pilot: { classifierModel: "anthropic:claude-haiku-4-5", classifierTimeoutSec: 5 },
};

/** A classifier that records its requests and answers with `answer` (or throws it, when an Error). */
function fakeClassifier(answer: unknown): ConflictClassifier & { requests: ClassifierRequest[] } {
  const requests: ClassifierRequest[] = [];
  const classifier = async (request: ClassifierRequest): Promise<unknown> => {
    requests.push(request);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return Object.assign(classifier, { requests });
}

const mustNotAsk = () => fakeClassifier(new Error("the model must not be asked"));

function pilotInput(cell: Cell, classifier: ConflictClassifier, extra: Partial<PilotInput> = {}): PilotInput {
  return { cell, repo: fixture.dir, stateRoot: join(root, "state"), config, runLog, pass: 3, classifier, now: () => new Date("2026-12-19T15:00:00.000Z"), ...extra };
}

async function logLines(): Promise<NightLogLine[]> {
  const text = await readFile(runLog.jsonlPath, "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as NightLogLine);
}

async function lastLogFor(cellId: string): Promise<NightLogLine | undefined> {
  return (await logLines()).findLast((line) => line.cell === cellId);
}

/** After a conflict the worktree is back at the base with nothing stopped, changed or left over. */
async function expectCleanWorktree(path: string, line: PilotLine): Promise<void> {
  expect(await cherryPickInProgress(path)).toBe(false);
  expect(await git(path, "rev-parse", "HEAD")).toBe(fixture.lines[line]);
  expect(await git(path, "status", "--porcelain", "--untracked-files=all")).toBe("");
}

async function readReport(path: string | undefined): Promise<ConflictReport> {
  expect(path).toBeDefined();
  return JSON.parse(await readFile(path ?? "", "utf8")) as ConflictReport;
}

describe("runPilot", { timeout: 60_000 }, () => {
  it("picks a merge commit cleanly with -x, sends the cell to the Assayer, then reuses the pick on a re-run", async () => {
    const classifier = mustNotAsk();
    const cell = pilotCell(fixture, "1.x", 1);
    const journal = new Journal(join(root, "state"));
    const first = await runPilot(pilotInput(cell, classifier, { journal }));

    const head = await git(first.worktreePath, "rev-parse", "HEAD");
    expect(first).toMatchObject({ pick: "clean", files: [], next: "Assayer", reused: false });
    expect(first.cell.pick).toEqual({ result: "clean", sha: head });
    expect(first.cell.updatedAt).toBe("2026-12-19T15:00:00.000Z");
    expect(await git(first.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).toBe("sternway/sw-1-1.x");
    expect(await git(first.worktreePath, "log", "-1", "--format=%B")).toContain(`(cherry picked from commit ${fixture.fixes["1.x"].sha})`);
    expect(await readFile(join(first.worktreePath, "src/clean.js"), "utf8")).toBe("export const clean = 2;\n");
    expect(await lastLogFor("sw-1-1.x")).toMatchObject({ event: "pilot.pick", agent: "Pilot", step: "pick", pass: 3, data: { result: "clean", sha: head, reused: false } });
    expect((await journal.entries()).map((entry) => [entry.key, entry.phase])).toEqual([
      ["pilot.pick:sw-1-1.x", "intent"],
      ["pilot.pick:sw-1-1.x", "done"],
    ]);

    const second = await runPilot(pilotInput(cell, classifier, { journal }));
    expect(second).toMatchObject({ pick: "clean", next: "Assayer", reused: true });
    expect(second.cell.pick).toEqual({ result: "clean", sha: head });
    expect(await git(second.worktreePath, "rev-list", "--count", `${fixture.lines["1.x"]}..HEAD`)).toBe("1");
    expect(await lastLogFor("sw-1-1.x")).toMatchObject({ event: "pilot.pick", data: { reused: true } });
    expect(await journal.pendingIntents()).toEqual([]);
    expect(classifier.requests).toEqual([]);
  });

  it("classifies a context-only conflict as mechanical, writes the report and leaves the worktree clean", async () => {
    const classifier = mustNotAsk();
    const result = await runPilot(pilotInput(pilotCell(fixture, "2.x", 2), classifier));

    expect(result).toMatchObject({ pick: "conflict", files: ["src/ctx.js"], next: "Wright", verdict: { conflictClass: "mechanical", decidedBy: "rule1" } });
    expect(result.cell.pick).toMatchObject({ result: "conflict", conflictClass: "mechanical", files: ["src/ctx.js"] });
    expect(result.cell.refusal).toBeUndefined();
    expect(classifier.requests).toEqual([]);
    await expectCleanWorktree(result.worktreePath, "2.x");

    expect(result.conflictPath).toBe(join(result.worktreePath, CONFLICT_FILE));
    const report = await readReport(result.conflictPath);
    expect(report).toMatchObject({ cellId: "sw-2-2.x", line: "2.x", baseSha: fixture.lines["2.x"], conflictedFiles: ["src/ctx.js"], at: "2026-12-19T15:00:00.000Z" });
    expect(report.fix).toEqual({ pr: 2, mergeSha: fixture.fixes["2.x"].sha, title: "fix: 2.x", files: fixture.fixes["2.x"].files });
    expect(report.hunks["src/ctx.js"]).toEqual([{ ours: "TWO\nthree", base: "two\nthree", theirs: "two\nTHREE" }]);
    expect(report.targetFiles).toEqual({ "src/ctx.js": { content: "one\nTWO\nthree\nfour\nfive\n" }, "test/fix-2.x.test.js": "absent" });
    expect(await lastLogFor("sw-2-2.x")).toMatchObject({ event: "pilot.pick", data: { result: "conflict", conflictClass: "mechanical", decidedBy: "rule1" } });
  });

  it("ends the cell as PICK_EMPTY when the fix's change is already on the line, with a clean worktree", async () => {
    const classifier = mustNotAsk();
    const journal = new Journal(join(root, "state-empty"));
    const cell: Cell = { ...pilotCell(fixture, "2.x", 30), baseSha: fixture.fixes["2.x"].sha };
    const result = await runPilot(pilotInput(cell, classifier, { journal, stateRoot: join(root, "state-empty") }));

    const detail = "the fix's change is already on 2.x, but its test fails there; needs a person";
    expect(result).toMatchObject({ pick: "empty", files: [], next: "none", reused: false });
    expect(result.verdict).toBeUndefined();
    expect(result.cell.status).toBe("needs_human");
    expect(result.cell.refusal).toEqual({ code: "PICK_EMPTY", detail });
    expect(classifier.requests).toEqual([]);
    expect(await cherryPickInProgress(result.worktreePath)).toBe(false);
    expect(await git(result.worktreePath, "rev-parse", "HEAD")).toBe(fixture.fixes["2.x"].sha);
    expect(await git(result.worktreePath, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(await lastLogFor("sw-30-2.x")).toMatchObject({ event: "pilot.refuse", agent: "Pilot", step: "pick", data: { code: "PICK_EMPTY", detail } });
    expect((await journal.entries()).map((entry) => [entry.key, entry.phase])).toEqual([
      ["pilot.pick:sw-30-2.x", "intent"],
      ["pilot.pick:sw-30-2.x", "done"],
    ]);
    expect(await journal.pendingIntents()).toEqual([]);
  });

  it("refuses FEATURE_ABSENT when the line deleted a file the fix changes", async () => {
    const classifier = mustNotAsk();
    const result = await runPilot(pilotInput(pilotCell(fixture, "3.x", 3), classifier));

    expect(result).toMatchObject({ pick: "conflict", next: "none", verdict: { conflictClass: "refuse", refusal: "FEATURE_ABSENT", decidedBy: "rule2" } });
    expect(result.cell.status).toBe("refused");
    expect(result.cell.refusal).toEqual({ code: "FEATURE_ABSENT", detail: "the line has no src/feature.js, which the fix changes" });
    expect(result.cell.pick).toMatchObject({ result: "conflict", conflictClass: "refuse", files: ["src/feature.js"] });
    expect(classifier.requests).toEqual([]);
    await expectCleanWorktree(result.worktreePath, "3.x");
    expect((await readReport(result.conflictPath)).targetFiles["src/feature.js"]).toBe("absent");
    expect(await lastLogFor("sw-3-3.x")).toMatchObject({ event: "pilot.refuse", agent: "Pilot", data: { code: "FEATURE_ABSENT", decidedBy: "rule2" } });
  });

  it("refuses SECURITY_SENSITIVE for a conflict in a sensitive path", async () => {
    const classifier = mustNotAsk();
    const result = await runPilot(pilotInput(pilotCell(fixture, "4.x", 4), classifier));

    expect(result).toMatchObject({ next: "none", verdict: { conflictClass: "refuse", refusal: "SECURITY_SENSITIVE", decidedBy: "rule3" } });
    expect(result.cell.refusal).toEqual({ code: "SECURITY_SENSITIVE", detail: "PR #4 touches lib/security/auth.js, a sensitive path" });
    expect(classifier.requests).toEqual([]);
    await expectCleanWorktree(result.worktreePath, "4.x");
    expect(await lastLogFor("sw-4-4.x")).toMatchObject({ event: "pilot.refuse", data: { code: "SECURITY_SENSITIVE" } });
  });

  it("refuses a security-labelled fix even when its conflict is context-only (rule 3 before rule 1)", async () => {
    const result = await runPilot(pilotInput(pilotCell(fixture, "2.x", 22, ["Security"]), mustNotAsk()));
    expect(result.verdict).toMatchObject({ conflictClass: "refuse", refusal: "SECURITY_SENSITIVE", reason: 'PR #22 has the "security" label' });
    await expectCleanWorktree(result.worktreePath, "2.x");
  });

  it("sends a real semantic conflict to the classifier with the hunks", async () => {
    const classifier = fakeClassifier({ classification: "semantic", reason: "both sides set a different limit\nsecond line dropped" });
    const result = await runPilot(pilotInput(pilotCell(fixture, "5.x", 5), classifier));

    expect(classifier.requests).toEqual([
      {
        pr: 5,
        title: "fix: 5.x",
        line: "5.x",
        files: fixture.fixes["5.x"].files,
        conflicts: [{ path: "src/sem.js", hunks: [{ ours: "export const limit = 20;", base: "export const limit = 10;", theirs: "export const limit = 5;" }] }],
      },
    ]);
    expect(result).toMatchObject({ next: "Wright", verdict: { conflictClass: "semantic", decidedBy: "model", reason: "both sides set a different limit" } });
    expect(result.cell.pick).toMatchObject({ result: "conflict", conflictClass: "semantic", reason: "both sides set a different limit" });
    await expectCleanWorktree(result.worktreePath, "5.x");
    expect(await lastLogFor("sw-5-5.x")).toMatchObject({ event: "pilot.pick", data: { conflictClass: "semantic", decidedBy: "model" } });
  });

  it("records junk from the classifier as semantic, with the reason", async () => {
    const result = await runPilot(pilotInput(pilotCell(fixture, "5.x", 6), fakeClassifier("I think it is fine")));
    expect(result.verdict).toEqual({ conflictClass: "semantic", decidedBy: "fallback", reason: "classifier gave no usable answer (the answer is not an object); treated as semantic" });
    expect(result.cell.pick?.reason).toContain("no usable answer");
    expect(result.cell.refusal).toBeUndefined();
    await expectCleanWorktree(result.worktreePath, "5.x");
  });

  it("never lets the model refuse: a refuse answer becomes semantic", async () => {
    const result = await runPilot(pilotInput(pilotCell(fixture, "5.x", 7), fakeClassifier({ classification: "refuse", reason: "risky" })));
    expect(result).toMatchObject({ next: "Wright", verdict: { conflictClass: "semantic", decidedBy: "fallback" } });
    expect(result.cell.status).toBe("running");
  });

  it("uses the Omega classifier by default, which falls back to semantic without a provider key", async () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const result = await runPilot({ ...pilotInput(pilotCell(fixture, "5.x", 8), mustNotAsk()), classifier: undefined as unknown as ConflictClassifier });
      expect(result.verdict).toMatchObject({ conflictClass: "semantic", decidedBy: "fallback" });
      expect(result.verdict?.reason).toContain("missing provider configuration for anthropic:claude-haiku-4-5");
    } finally {
      if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  it("refuses to pick a cell that is not affected, or a branch that moved past the base", async () => {
    const unknown = { ...pilotCell(fixture, "1.x", 9), exposure: "unknown" as const };
    await expect(runPilot(pilotInput(unknown, mustNotAsk()))).rejects.toThrow(/only picks affected cells/);
    const unset: Cell = pilotCell(fixture, "1.x", 9);
    delete unset.exposure;
    await expect(runPilot(pilotInput(unset, mustNotAsk()))).rejects.toThrow(/exposure "unset"/);

    const cell = pilotCell(fixture, "1.x", 10);
    const first = await runPilot(pilotInput(cell, mustNotAsk()));
    await git(first.worktreePath, "reset", "-q", "--hard", fixture.lines["1.x"]);
    await commitFile(first.worktreePath, "other.txt", "x\n", "someone else's commit");
    await expect(runPilot(pilotInput(cell, mustNotAsk()))).rejects.toThrow(/past the base/);
  });
});

describe("isContextOnlyHunk", () => {
  it.each([
    ["adjacent changes", { ours: "TWO\nthree", base: "two\nthree", theirs: "two\nTHREE" }, true],
    ["one side inserts next to the other's change", { ours: "a\nnew\nb", base: "a\nb", theirs: "a\nB" }, true],
    ["both sides made the same change", { ours: "x", base: "o", theirs: "x" }, true],
    ["the same line changed two ways", { ours: "x", base: "o", theirs: "y" }, false],
    ["two insertions at one place", { ours: "a\nX\nb", base: "a\nb", theirs: "a\nY\nb" }, false],
    ["an insertion inside the other side's replaced range", { ours: "a\nX\nb\nc", base: "a\nb\nc", theirs: "Z" }, false],
    ["no base (merge-style markers)", { ours: "x", theirs: "y" }, false],
  ])("%s → %s", (_label, hunk, expected) => {
    expect(isContextOnlyHunk(hunk)).toBe(expected);
  });

  it("does not judge a hunk too large to compare", () => {
    const big = Array.from({ length: 600 }, (_, i) => `l${i}`).join("\n");
    expect(isContextOnlyHunk({ ours: `${big}\nx`, base: big, theirs: `y\n${big}` })).toBe(false);
  });

  it("lists the replaced base ranges", () => {
    expect(lineEdits(["a", "b", "c"], ["a", "B", "c", "d"])).toEqual([
      { start: 1, end: 2 },
      { start: 3, end: 3 },
    ]);
    expect(lineEdits([], [])).toEqual([]);
  });
});

describe("classifyByRules", () => {
  const fix = pilotCell({ dir: "", lines: {} as PilotRepo["lines"], fixes: { "1.x": { sha: "f", files: ["src/a.js", "test/a.test.js"], testFiles: ["test/a.test.js"] } } as PilotRepo["fixes"] }, "1.x", 11).fix;
  const rules = (overrides: Partial<RuleInput>): RuleInput => ({
    fix,
    conflictedFiles: ["src/a.js"],
    hunks: { "src/a.js": [{ ours: "x", base: "o", theirs: "y" }] },
    onTarget: new Set(["src/a.js"]),
    beforeFix: new Set(["src/a.js"]),
    config: { sensitivePaths: [], tests: { testGlobs: ["test/**"] } },
    ...overrides,
  });

  it("leaves a real conflict on present files to the model", () => {
    expect(classifyByRules(rules({}))).toBeUndefined();
  });

  it("treats SECURITY.md anywhere as sensitive", () => {
    expect(classifyByRules(rules({ fix: { ...fix, files: [...fix.files, "docs/security.md"] } }))).toMatchObject({ refusal: "SECURITY_SENSITIVE", reason: "PR #11 touches docs/security.md, a sensitive path" });
  });

  it("does not count files the fix creates, or its tests, as absent", () => {
    expect(classifyByRules(rules({ onTarget: new Set(), beforeFix: new Set(["test/a.test.js"]) }))).toBeUndefined();
  });

  it("is not mechanical when a conflicted file has no hunks or is missing on the line", () => {
    expect(classifyByRules(rules({ hunks: { "src/a.js": [] }, beforeFix: new Set() }))).toBeUndefined();
    expect(classifyByRules(rules({ hunks: {}, beforeFix: new Set() }))).toBeUndefined();
    expect(classifyByRules(rules({ conflictedFiles: [], hunks: {} }))).toBeUndefined();
  });
});

describe("the classifier answer", () => {
  it.each([
    [null, "the answer is not an object"],
    [["semantic"], "the answer is not an object"],
    [{ classification: "semantic", reason: "r", extra: 1 }, "unexpected fields: extra"],
    [{ classification: "refuse", reason: "r" }, 'classification "refuse" is not "mechanical" or "semantic"'],
    [{ reason: "r" }, 'classification undefined is not "mechanical" or "semantic"'],
    [{ classification: "mechanical", reason: "  " }, "the reason is missing"],
  ])("rejects %j", (value, why) => {
    expect(parseClassifierVerdict(value)).toBe(why);
  });

  it("keeps one line of at most 300 characters", () => {
    expect(parseClassifierVerdict({ classification: "mechanical", reason: ` ${"r".repeat(400)}\nmore` })).toEqual({ classification: "mechanical", reason: "r".repeat(300) });
  });

  const request: ClassifierRequest = { pr: 5, title: "fix: limit", line: "5.x", files: ["src/sem.js"], conflicts: [{ path: "src/sem.js", hunks: [{ ours: "a", base: "o", theirs: "b" }, { ours: "c", theirs: "d" }] }] };

  it("turns a throw or a timeout into semantic", async () => {
    expect(await askClassifier(fakeClassifier(new Error("boom")), request, 1_000)).toEqual({ conflictClass: "semantic", decidedBy: "fallback", reason: "classifier gave no usable answer (boom); treated as semantic" });
    const stringThrow: ConflictClassifier = () => Promise.reject("plain");
    expect((await askClassifier(stringThrow, request, 1_000)).reason).toContain("(plain)");

    let aborted = false;
    const slow: ConflictClassifier = (_request, signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          resolve({ classification: "mechanical", reason: "too late" });
        });
      });
    expect(await askClassifier(slow, request, 20)).toMatchObject({ conflictClass: "semantic", reason: "classifier gave no usable answer (timed out after 20 ms); treated as semantic" });
    expect(aborted).toBe(true);
  });

  it("shows the model every hunk, with the base when known", () => {
    const prompt = classifierPrompt(request);
    expect(prompt).toContain('Fix: PR #5 "fix: limit"');
    expect(prompt).toContain("--- src/sem.js (hunk 1)\n<<< target line\na\n||| common base\no\n=== the fix\nb\n>>>");
    expect(prompt).toContain("--- src/sem.js (hunk 2)\n<<< target line\nc\n=== the fix\nd\n>>>");
  });
});

describe("the Omega classifier", () => {
  const MODEL = "anthropic:claude-haiku-4-5";
  const request: ClassifierRequest = { pr: 5, title: "fix: limit", line: "5.x", files: ["src/sem.js"], conflicts: [{ path: "src/sem.js", hunks: [{ ours: "a", base: "o", theirs: "b" }] }] };

  /** A provider that answers every call with `reply` and records the requests; no network. */
  function fakeProvider(reply: string): ModelProvider & { requests: ModelRequest[] } {
    const requests: ModelRequest[] = [];
    const provider: ModelProvider = {
      id: MODEL,
      supports: ["text"],
      generate: async (modelRequest) => {
        requests.push(modelRequest);
        return { content: reply };
      },
    };
    return Object.assign(provider, { requests });
  }

  it("is an agent with no tools and an output that allows only mechanical or semantic", () => {
    const spec = classifierAgent(MODEL);
    expect(spec.spec.tools).toEqual([]);
    expect(spec.tools).toEqual([]);
    expect(spec.output?.schema).toMatchObject({ properties: { classification: { enum: ["mechanical", "semantic"] } }, additionalProperties: false });
  });

  it("returns the validated answer, offering the model no tools", async () => {
    const provider = fakeProvider('{"classification":"mechanical","reason":"only the context moved"}');
    const verdict = await askClassifier(createOmegaClassifier({ model: MODEL, provider }), request, 10_000);
    expect(verdict).toEqual({ conflictClass: "mechanical", decidedBy: "model", reason: "only the context moved" });
    expect(provider.requests.length).toBeGreaterThan(0);
    expect(provider.requests.every((sent) => sent.tools.length === 0)).toBe(true);
    expect(JSON.stringify(provider.requests[0]?.messages)).toContain("--- src/sem.js (hunk 1)");
  });

  it.each([
    ["prose", "it looks mechanical to me"],
    ["a refusal", '{"classification":"refuse","reason":"no"}'],
  ])("turns %s from the model into semantic", async (_label, reply) => {
    const verdict = await askClassifier(createOmegaClassifier({ model: MODEL, provider: fakeProvider(reply) }), request, 10_000);
    expect(verdict).toMatchObject({ conflictClass: "semantic", decidedBy: "fallback" });
    expect(verdict.reason).toContain("malformed answer");
  });

  it("builds its provider only from the environment and fails without the key", () => {
    expect(() => providerFromEnvironment(MODEL, {})).toThrow(/missing provider configuration for anthropic:claude-haiku-4-5: set ANTHROPIC_API_KEY/);
    expect(providerFromEnvironment(MODEL, { ANTHROPIC_API_KEY: "test-key" }).id).toBe(MODEL);
    expect(() => providerFromEnvironment("nope:model", {})).toThrow(/Unknown model vendor/);
  });
});
