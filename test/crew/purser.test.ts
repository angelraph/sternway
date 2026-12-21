import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHubAdapter, type GitHubClient, type IssueComment } from "../../src/adapters/github.js";
import type { SonarTarget } from "../../src/adapters/sonarcloud.js";
import { DEFAULT_CLASSIFIER_MODEL } from "../../src/config.js";
import {
  checkLineHealth,
  createOmegaPurserWriter,
  createPurser,
  fallbackDecision,
  numbersIn,
  purserAgent,
  purserPrompt,
  rejectText,
  runPurser,
  sentenceCount,
  writeReportText,
  type LineHealthReader,
  type PurserWriter,
} from "../../src/crew/purser.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { Journal } from "../../src/durability/journal.js";
import { RunLog } from "../../src/durability/runlog.js";
import { buildIncidents, buildMatrix, buildReportFacts, readBench, readNightEvents, readOrigins, type ReportFacts } from "../../src/report/matrix.js";
import { renderMorningReport } from "../../src/report/morning-report.js";
import type { NightLogLine } from "../../src/types.js";
import { crewConfig } from "../fixtures/night-crew.js";
import { CONFIG, NIGHT, REPO, ist, nightCell, nightPaths, writeNightFixture } from "../fixtures/purser-night.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const GOOD = {
  opening: "Good morning. 3 fixes were checked against 5.x and 4.x; 2 cells were backported as draft PRs.",
  decision: "Review draft PR #101 first.",
};

// Every suite here writes a night's log, checkpoints and advisories to disk (and some run the Purser's end-of-night
// hook): on a loaded machine that takes longer than vitest's 5 s default, as the other disk- and git-backed suites do.
const DISK_SUITE = { timeout: 60_000 };

let root: string;
let runsRoot: string;
let stateRoot: string;
let runDir: string;

beforeEach(async () => {
  root = await makeTempDir("purser");
  ({ runsRoot, stateRoot, runDir } = nightPaths(root));
});

afterEach(async () => {
  await removeTempDir(root);
});

function sonarGates(gates: Record<string, string | Error>): LineHealthReader & { projectStatus: ReturnType<typeof vi.fn> } {
  return {
    projectStatus: vi.fn(async (_key: string, target: SonarTarget) => {
      const gate = gates["branch" in target ? target.branch : target.pullRequest] ?? new Error("no such branch");
      if (gate instanceof Error) throw gate;
      return { status: gate, conditions: gate === "ERROR" ? [{ status: "ERROR" }, { status: "OK" }] : [{ status: "OK" }] };
    }),
  };
}

function commentGitHub(): { adapter: GitHubAdapter; createComment: ReturnType<typeof vi.fn> } {
  const comments: IssueComment[] = [];
  const createComment = vi.fn(async (params: { issue_number: number; body: string }) => {
    const comment = { id: comments.length + 1, html_url: "https://github.com/acme/patient/issues/" + String(params.issue_number) + "#c" + String(comments.length + 1), body: params.body };
    comments.push(comment);
    return { data: comment };
  });
  const client = { issues: { listComments: async () => ({ data: comments }), createComment } } as unknown as GitHubClient;
  return { adapter: new GitHubAdapter(client, new Journal(stateRoot)), createComment };
}

function only(lines: NightLogLine[], event: string): NightLogLine[] {
  return lines.filter((line) => line.event === event);
}

async function fixtureFacts(): Promise<ReportFacts> {
  await writeNightFixture(runsRoot, stateRoot);
  return buildReportFacts({ runDir, stateRoot, lines: CONFIG.lines, repo: REPO, benchPaths: [] });
}

describe("runPurser on a finished night", DISK_SUITE, () => {
  async function finishedNight(): Promise<RunLog> {
    const runLog = await writeNightFixture(runsRoot, stateRoot);
    await checkLineHealth({ lines: CONFIG.lines, projectKey: "acme_patient", sonar: sonarGates({ "5.x": "OK", "4.x": "ERROR" }), runLog, pass: 21 });
    return runLog;
  }

  it("renders the template with the fallback sentences and writes morning-report.md", async () => {
    const runLog = await finishedNight();
    const out = await runPurser({ config: CONFIG, repo: REPO, stateRoot, runLog, pass: 21, benchPaths: [] });
    expect(out.model).toBe("fallback");
    expect(out.markdown).toMatchSnapshot();
    expect(out.reportPath).toBe(join(runDir, "morning-report.md"));
    expect(await readFile(out.reportPath, "utf8")).toBe(out.markdown);
    const lines = await readNightEvents(runDir);
    expect(only(lines, "purser.model")).toEqual([expect.objectContaining({ agent: "Purser", data: { result: "fallback", reason: "no model configured" } })]);
    expect(only(lines, "purser.comment")).toEqual([expect.objectContaining({ data: { result: "skipped", reason: "no report.issueNumber in the config" } })]);
  });

  it("renders the same facts with a fake model's sentences", async () => {
    const runLog = await finishedNight();
    const writer = vi.fn<PurserWriter>(async () => GOOD);
    const out = await runPurser({ config: CONFIG, repo: REPO, stateRoot, runLog, pass: 21, writer, benchPaths: [] });
    expect(out.model).toBe("used");
    expect(out.markdown).toMatchSnapshot();
    expect(out.markdown).toContain("**" + GOOD.opening + "**");
    const fallback = await runPurser({ config: CONFIG, repo: REPO, stateRoot, runLog, pass: 21, benchPaths: [] });
    const body = (markdown: string): string => markdown.split("\n").slice(3, -4).join("\n");
    expect(body(out.markdown)).toBe(body(fallback.markdown));
  });

  it("counts every cell of the night and sums Tirion's cost", async () => {
    const facts = await fixtureFacts();
    expect(facts.counts).toEqual({ fixes: 3, lines: 2, affected: 4, backported: 2, refused: 1, notAffected: 1, unknown: 1, waiting: 1, passes: 2, heartbeats: 1 });
    expect(facts.costUsd).toBe(0.42);
    expect(facts.matrix.map((row) => row.pr)).toEqual([7287, 7343, 7380]);
    expect(facts.bench).toBe("not run tonight");
  });

  it("reads the BackportBench score when the night has one", async () => {
    await writeNightFixture(runsRoot, stateRoot);
    await writeFile(join(runDir, "bench.json"), JSON.stringify({ cases: 9, exposureCorrect: 8, backportsAccepted: 6, refusalsCorrect: 2 }));
    await writeFile(join(root, "broken.json"), "{ torn");
    const facts = await buildReportFacts({ runDir, stateRoot, lines: CONFIG.lines, repo: REPO, benchPaths: [join(root, "broken.json"), join(root, "missing.json"), join(runDir, "bench.json")] });
    expect(facts.bench).toEqual({ exposure: "8/9", match: "6/9" });
    expect(renderMorningReport(facts, GOOD)).toContain("exposure agreement **8/9**, behaviour match with maintainers' backports **6/9**");
  });
});

describe("the model guard", DISK_SUITE, () => {
  it("uses a good answer", async () => {
    const facts = await fixtureFacts();
    await expect(writeReportText(facts, async () => GOOD, 1000)).resolves.toEqual({ text: GOOD, result: "used" });
  });

  it("throws away a sentence with an invented number", async () => {
    const facts = await fixtureFacts();
    const out = await writeReportText(facts, async () => ({ ...GOOD, opening: "Good morning. 4711 fixes were checked." }), 1000);
    expect(out).toMatchObject({ result: "fallback", reason: "opening: numbers not in the facts: 4711" });
    expect(out.text.decision).toBe(GOOD.decision);
    expect(out.text.opening).toMatch(/^Good morning\. 3 fixes were checked against 5\.x and 4\.x: /);
  });

  it("throws away an over-long text", async () => {
    const facts = await fixtureFacts();
    const three = await writeReportText(facts, async () => ({ ...GOOD, opening: "Good morning. One. Two." }), 1000);
    expect(three.reason).toBe("opening: more than 2 sentences");
    const long = await writeReportText(facts, async () => ({ ...GOOD, decision: "Review " + "the drafts ".repeat(30) + "today." }), 1000);
    expect(long.reason).toBe("decision: longer than 200 characters");
    const two = await writeReportText(facts, async () => ({ ...GOOD, decision: "Review it. Then merge it." }), 1000);
    expect(two.reason).toBe("decision: more than 1 sentence");
    const lines = await writeReportText(facts, async () => ({ opening: "Good morning.\nAll quiet.", decision: "" }), 1000);
    expect(lines.reason).toBe("opening: more than one line; decision: empty");
    expect(lines.text).toEqual({ opening: expect.stringMatching(/^Good morning\./), decision: fallbackDecision(facts) });
  });

  it("falls back when no provider key is set, without any network call", async () => {
    const facts = await fixtureFacts();
    const writer = createOmegaPurserWriter({ model: DEFAULT_CLASSIFIER_MODEL, env: {} });
    const out = await writeReportText(facts, writer, 1000);
    expect(out.result).toBe("fallback");
    expect(out.reason).toMatch(/missing provider configuration for anthropic:claude-haiku-4-5/);
  });

  it("falls back when the model fails, times out or answers something else", async () => {
    const facts = await fixtureFacts();
    await expect(writeReportText(facts, async () => Promise.reject(new Error("HTTP 500")), 1000)).resolves.toMatchObject({ result: "fallback", reason: "HTTP 500" });
    await expect(writeReportText(facts, () => Promise.reject("down"), 1000)).resolves.toMatchObject({ reason: "down" });
    await expect(writeReportText(facts, () => new Promise(() => undefined), 20)).resolves.toMatchObject({ result: "fallback", reason: "timed out after 20 ms" });
    await expect(writeReportText(facts, async () => "plain text", 1000)).resolves.toMatchObject({ reason: "opening: empty; decision: empty" });
  });

  it("finds numbers without regexes and counts sentence ends only before whitespace", () => {
    expect(numbersIn("v5.1.0 on 5.x cost $0.14, 11 probes, 1. 07")).toEqual(["5.1", "0", "5", "0.14", "11", "1", "7"]);
    expect(sentenceCount("Good morning. It cost $0.14 on 5.x!")).toBe(2);
    expect(sentenceCount("No end")).toBe(1);
    expect(sentenceCount("  ")).toBe(0);
  });

  it("gives the agent no tools and the facts as JSON", async () => {
    const facts = await fixtureFacts();
    const spec = purserAgent("anthropic:claude-haiku-4-5");
    expect(spec.spec.tools).toEqual([]);
    expect(spec.tools).toEqual([]);
    expect(spec.output?.schema).toMatchObject({ properties: { opening: { maxLength: 320 }, decision: { maxLength: 200 } }, additionalProperties: false });
    expect(purserPrompt(facts)).toContain('"night": "' + NIGHT + '"');
    expect(rejectText(42, facts, { maxChars: 10, maxSentences: 1 })).toBe("empty");
  });
});

describe("the deterministic decision", DISK_SUITE, () => {
  async function facts(cells: Parameters<typeof nightCell>[]): Promise<ReportFacts> {
    const runLog = new RunLog(runsRoot, { night: NIGHT, now: () => ist("06:30") });
    await runLog.log({ event: "night.end", pass: 1 });
    const store = new CheckpointStore(stateRoot);
    for (const args of cells) {
      const cell = nightCell(...args);
      await store.save({ cell, savedAt: cell.updatedAt });
      await runLog.log({ event: "step.done", pass: 1, cell: cell.id });
    }
    return buildReportFacts({ runDir, stateRoot, lines: CONFIG.lines, repo: REPO, benchPaths: [] });
  }

  it("names a cell that needs a human first, then drafts, then refusals", async () => {
    expect(fallbackDecision(await facts([[7343, "4.x", { status: "needs_human", refusal: { code: "NO_TEST_IN_FIX", detail: "no test" } }]]))).toBe(
      "Decide by hand how #7343 should reach 4.x, which Sternway could not prove on its own.",
    );
  });

  it("asks to decide on a refusal when nothing else waits", async () => {
    expect(fallbackDecision(await facts([[7287, "4.x", { status: "refused", exposure: "affected", refusal: { code: "FEATURE_ABSENT", detail: "absent" } }]]))).toBe(
      "Decide whether #7287 should be backported to 4.x by hand.",
    );
  });

  it("needs no decision when nothing is open", async () => {
    expect(fallbackDecision(await facts([[7343, "4.x", { status: "not_affected", exposure: "not_affected" }]]))).toBe("No decision is needed this morning.");
  });
});

describe("the morning comment", DISK_SUITE, () => {
  it("posts once per night, however often the Purser runs", async () => {
    const runLog = await writeNightFixture(runsRoot, stateRoot);
    const { adapter, createComment } = commentGitHub();
    const config = crewConfig({ report: { issueNumber: 1 } });
    const first = await runPurser({ config, repo: REPO, stateRoot, runLog, github: adapter, benchPaths: [] });
    const second = await runPurser({ config, repo: REPO, stateRoot, runLog, github: adapter, benchPaths: [] });
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(createComment.mock.calls[0]?.[0]).toMatchObject({ issue_number: 1, body: expect.stringContaining("<!-- sternway:gh.comment:purser:" + NIGHT + " -->") });
    expect(second.commentUrl).toBe(first.commentUrl);
    expect(only(await readNightEvents(runDir), "purser.comment")).toHaveLength(2);
  });

  it("posts nothing without report.issueNumber, or without a GitHub client", async () => {
    const runLog = await writeNightFixture(runsRoot, stateRoot);
    const { adapter, createComment } = commentGitHub();
    const out = await runPurser({ config: CONFIG, repo: REPO, stateRoot, runLog, github: adapter, benchPaths: [] });
    expect(out.commentUrl).toBeUndefined();
    await runPurser({ config: crewConfig({ report: { issueNumber: 1 } }), repo: REPO, stateRoot, runLog, benchPaths: [] });
    expect(createComment).not.toHaveBeenCalled();
    expect(only(await readNightEvents(runDir), "purser.comment").map((line) => line.data?.reason)).toEqual(["no report.issueNumber in the config", "no GitHub client"]);
  });
});

describe("line health", DISK_SUITE, () => {
  it("shows a passed gate, a failed one and an unreachable Sonar", async () => {
    const runLog = await writeNightFixture(runsRoot, stateRoot);
    const config = crewConfig({ lines: ["5.x", "4.x", "3.x", "2.x"] });
    await checkLineHealth({ lines: config.lines, projectKey: "acme_patient", sonar: sonarGates({ "5.x": "OK", "4.x": "ERROR", "3.x": new Error("fetch failed"), "2.x": "NONE" }), runLog, pass: 21 });
    const facts = await buildReportFacts({ runDir, stateRoot, lines: config.lines, repo: REPO, benchPaths: [] });
    const markdown = renderMorningReport(facts, GOOD);
    expect(markdown).toContain("| 5.x | passed | 1 | 1 |");
    expect(markdown).toContain("| 4.x | failed (1 condition) | 1 | 1 |");
    expect(markdown).toContain("| 3.x | unknown (fetch failed) | 0 | 0 |");
    expect(markdown).toContain("| 2.x | unknown (SonarQube reports NONE) | 0 | 0 |");
    expect(only(await readNightEvents(runDir), "line.health").map((line) => line.data)).toEqual([
      { line: "5.x", status: "OK", failedConditions: 0 },
      { line: "4.x", status: "ERROR", failedConditions: 1 },
      { line: "3.x", status: "unknown", reason: "fetch failed" },
      { line: "2.x", status: "unknown", reason: "SonarQube reports NONE" },
    ]);
  });

  it("is unknown without a Sonar client and 'not checked' before any check", async () => {
    const runLog = await writeNightFixture(runsRoot, stateRoot);
    expect(renderMorningReport(await buildReportFacts({ runDir, stateRoot, lines: ["5.x"], repo: REPO, benchPaths: [] }), GOOD)).toContain("| 5.x | not checked | 1 | 1 |");
    await checkLineHealth({ lines: ["5.x"], projectKey: "acme_patient", runLog, pass: 21 });
    expect(renderMorningReport(await buildReportFacts({ runDir, stateRoot, lines: ["5.x"], repo: REPO, benchPaths: [] }), GOOD)).toContain(
      "| 5.x | unknown (no SonarQube client configured) | 1 | 1 |",
    );
  });

  it("is read at every end of night, and on a rerun only when the night has none", async () => {
    const runLog = await writeNightFixture(runsRoot, stateRoot);
    const sonar = sonarGates({ "5.x": "OK", "4.x": "OK" });
    const hook = createPurser({ config: CONFIG, repo: REPO, stateRoot, sonar, benchPaths: [] });
    const ctx = { pass: 21, runLog, shouldStop: () => false };
    await hook(ctx, { lineHealth: "if-missing" });
    expect(sonar.projectStatus).toHaveBeenCalledTimes(2);
    await hook(ctx, { lineHealth: "if-missing" });
    expect(sonar.projectStatus).toHaveBeenCalledTimes(2);
    const out = await hook(ctx);
    expect(sonar.projectStatus).toHaveBeenCalledTimes(4);
    expect(out.markdown).toContain("| 4.x | passed |");
  });
});

describe("facts edge cases", DISK_SUITE, () => {
  const line = (time: string, event: NightLogLine["event"], extra: Partial<NightLogLine> = {}): NightLogLine => ({ ts: ist(time).toISOString(), night: NIGHT, pass: 4, event, ...extra });

  it("words every other incident kind", () => {
    const incidents = buildIncidents(
      [
        line("20:00", "process.resumed", { data: { night: NIGHT, pass: 4 } }),
        line("20:05", "step.retry", { cell: "sw-1-5.x", agent: "Assayer", data: { tests: "still_red" } }),
        line("20:06", "step.retry", { agent: "Assayer", data: {} }),
        line("20:07", "step.retry", { cell: "sw-2-5.x", agent: "Assayer", data: { gate: "ERROR" } }),
        line("20:10", "pass.error", { data: {} }),
        line("20:15", "process.resumed", { cell: "sw-1-5.x", data: {} }),
        line("20:20", "pass.late", { data: {} }),
        line("06:00", "night.end", { data: { passes: 4, reason: "expired" } }),
      ],
      [nightCell(1, "5.x", { status: "refused", refusal: { code: "SUITE_BROKEN", detail: "suite red." }, updatedAt: ist("21:00").toISOString() })],
    );
    expect(incidents).toEqual([
      { time: "20:00", text: "process restarted; the night resumed at pass 4." },
      { time: "20:05", text: "sw-1-5.x: tests still_red. Sent back to Tirion once." },
      { time: "20:06", text: "a cell: tests failed. Sent back to Tirion once." },
      { time: "20:07", text: "sw-2-5.x: SonarQube gate failed (0 failed conditions, 0 open issues). Sent back to Tirion once." },
      { time: "20:10", text: "pass 4 failed: unknown error." },
      { time: "20:15", text: "process restarted; sw-1-5.x resumed at step unknown, finished steps were not run again." },
      { time: "20:15", text: "sw-1-5.x refused: SUITE_BROKEN. suite red." },
      { time: "20:20", text: "pass 4 started 0 min late." },
      { time: "06:00", text: "night ended: expired (it was not running when its hours ran out)." },
    ]);
  });

  it("links verify evidence, leaves an unknown line empty, and words origins without a PR or a release", async () => {
    const facts = await fixtureFacts();
    const cell = nightCell(9, "3.x", { status: "queued", verify: { headSha: "a", redBefore: true, greenAfter: true, suitePassed: true, evidencePath: "runs\\x\\verify.json" } });
    const matrix = buildMatrix([cell], REPO);
    expect(matrix[0]?.cells["3.x"]).toEqual({ symbol: "⏳", status: "queued", link: { text: "evidence", url: "runs/x/verify.json" } });
    const markdown = renderMorningReport(
      { ...facts, matrix, origins: [{ pr: 9, title: "fix: a", origin: { sha: "0123456789abcdef" }, probes: 3, ranges: "5.x unknown", osvPath: "runs/x/9.osv.json" }] },
      GOOD,
    );
    expect(markdown).toContain("| [#9](https://github.com/acme/patient/pull/9) fix: something | not scanned | not scanned |");
    expect(markdown).toContain("- **#9** fix: a: introduced by commit `0123456` before any release (3 bisect probes). Affected: 5.x unknown. [OSV record](runs/x/9.osv.json)");
  });

  it("ignores a bench file of another shape and reads no advisories when there are none", async () => {
    await writeFile(join(root, "bench.json"), JSON.stringify({ cases: 0, exposureCorrect: 0, backportsAccepted: 0 }));
    await expect(readBench([join(root, "bench.json")])).resolves.toBe("not run tonight");
    await expect(readBench([join(root, "none.json")])).resolves.toBe("not run tonight");
    await expect(readOrigins(runDir, REPO, new Map())).resolves.toEqual([]);
  });
});

describe("an empty night", DISK_SUITE, () => {
  it("says so plainly, with the heartbeat count", async () => {
    let clock = ist("19:30");
    const runLog = new RunLog(runsRoot, { night: NIGHT, now: () => clock });
    await runLog.log({ event: "night.start", pass: 0 });
    for (const pass of [1, 2, 3]) {
      clock = ist(String(19 + pass) + ":30");
      await runLog.passStarted(pass);
      await runLog.passFinished(pass);
      await runLog.passHeartbeat(pass);
    }
    await runLog.log({ event: "night.end", pass: 3, data: { passes: 3 } });
    const out = await runPurser({ config: CONFIG, repo: REPO, stateRoot, runLog, benchPaths: [] });
    expect(out.markdown).toContain("No fixes merged since the last night. 3 passes ran, 3 of them heartbeats with nothing to do.");
    expect(out.markdown).toContain("Nothing went wrong tonight.");
    expect(out.markdown).toContain("No bug origins were traced tonight.");
    expect(out.markdown).toContain("**Good morning. No fixes merged since the last night; 3 passes ran and 3 were heartbeats.**");
    expect(out.markdown).toMatchSnapshot();
  });
});
