import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  childEnv,
  classifyExit,
  defaultSpawn,
  parseResultJson,
  runTirion,
  type SpawnOutcome,
  type SpawnRequest,
} from "../../src/adapters/tirion.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const options = { taskFile: join("wt", ".sternway", "task.md"), cwd: "wt", timeoutSec: 900 };
const resultJson = JSON.stringify({ session_id: "sess_abcd1234", exit_classification: "success", cost: { estimated_usd_micros: 1_250_000 } });

function fakeSpawn(outcome: SpawnOutcome): { spawn: (request: SpawnRequest) => Promise<SpawnOutcome>; requests: SpawnRequest[] } {
  const requests: SpawnRequest[] = [];
  return {
    spawn: async (request) => {
      requests.push(request);
      return outcome;
    },
    requests,
  };
}

const missingFile = async (): Promise<string> => {
  throw new Error("ENOENT");
};

describe("runTirion", () => {
  it("runs headless with the documented flags and parses the result file", async () => {
    const { spawn, requests } = fakeSpawn({ exitCode: 0, signal: null });
    const read: string[] = [];
    const result = await runTirion(options, {
      spawn,
      env: {},
      readFile: async (path) => {
        read.push(path);
        return resultJson;
      },
    });

    const resultFile = join("wt", ".sternway", "tirion-result.json");
    expect(result).toEqual({ exitCode: 0, outcome: "ok", sessionId: "sess_abcd1234", classification: "success", costUsd: 1.25 });
    expect(read).toEqual([resultFile]);
    expect(requests[0]).toMatchObject({ command: "tirion", cwd: "wt", killAfterMs: 960_000 });
    expect(requests[0]?.args).toEqual([
      "--cd",
      "wt",
      "--mode",
      "build",
      "--prompt",
      `@${options.taskFile}`,
      "--format",
      "result-json",
      "--result-file",
      resultFile,
      "--prompt-permission-mode",
      "fail-on-ask",
      "--timeout",
      "900",
    ]);
  });

  it("adds --resume only when resuming, and keeps that session id when no result file exists", async () => {
    const { spawn, requests } = fakeSpawn({ exitCode: 75, signal: null });
    const result = await runTirion({ ...options, resumeSessionId: "sess_feed", resultFile: "r.json", command: "tirion.exe" }, { spawn, env: {}, readFile: missingFile });
    expect(requests[0]?.args.slice(-2)).toEqual(["--resume", "sess_feed"]);
    expect(requests[0]?.args).toContain("r.json");
    expect(requests[0]?.command).toBe("tirion.exe");
    expect(result).toEqual({ exitCode: 75, outcome: "retry", sessionId: "sess_feed" });
  });

  it.each([
    [{ exitCode: null, signal: "SIGTERM" }, 143, "timeout"],
    [{ exitCode: null, signal: "SIGINT" }, 130, "interrupted"],
  ] as const)("maps a kill by signal %o to exit %i", async (outcome, exitCode, classified) => {
    const result = await runTirion(options, { ...fakeSpawn(outcome), env: {}, readFile: missingFile });
    expect(result).toEqual({ exitCode, outcome: classified });
  });

  it("passes a minimal env: base variables and passEnv only", async () => {
    const { spawn, requests } = fakeSpawn({ exitCode: 0, signal: null });
    const env = { PATH: "/bin", SystemRoot: "C:\\Windows", TIRION_HOME: "/t", GITHUB_TOKEN: "gh", SONAR_TOKEN: "s", ANTHROPIC_API_KEY: "k" };
    await runTirion({ ...options, passEnv: ["ANTHROPIC_API_KEY", "UNSET_VAR"] }, { spawn, env, readFile: missingFile });
    expect(requests[0]?.env).toEqual({ PATH: "/bin", SystemRoot: "C:\\Windows", TIRION_HOME: "/t", ANTHROPIC_API_KEY: "k" });
    expect(childEnv({ HOME: "/h", OTHER: "x" })).toEqual({ HOME: "/h" });
  });
});

describe("classifyExit", () => {
  it.each([
    [0, "ok"],
    [75, "retry"],
    [130, "interrupted"],
    [143, "timeout"],
    [1, "failed"],
    [2, "usage_error"],
    [3, "usage_error"],
    [9, "failed"],
  ] as const)("maps %i to %s", (code, outcome) => {
    expect(classifyExit(code)).toBe(outcome);
  });

  it("treats a signal kill without a code as timeout unless it was SIGINT", () => {
    expect(classifyExit(null)).toBe("timeout");
    expect(classifyExit(null, "SIGINT")).toBe("interrupted");
  });
});

describe("parseResultJson", () => {
  it.each([
    ['{"cost":{"total_cost_usd":0.5}}', { costUsd: 0.5 }],
    ['{"cost_usd":2,"session_id":7}', { costUsd: 2 }],
    ['{"cost":null}', {}],
    ["[1]", {}],
    ["null", {}],
    ["{torn", {}],
    ["", {}],
  ])("parses %s", (text, expected) => {
    expect(parseResultJson(text)).toEqual(expected);
  });
});

describe("defaultSpawn and the real result file", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTempDir("tirion");
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  const node = (script: string, killAfterMs = 20_000): SpawnRequest => ({
    command: process.execPath,
    args: ["-e", script],
    cwd: dir,
    env: childEnv(process.env),
    killAfterMs,
  });

  it("reports the child's exit code", { timeout: 30_000 }, async () => {
    await expect(defaultSpawn(node("process.exit(75)"))).resolves.toEqual({ exitCode: 75, signal: null });
  });

  it("kills a child that outlives its deadline", { timeout: 30_000 }, async () => {
    const outcome = await defaultSpawn(node("setTimeout(() => {}, 20000)", 200));
    expect(outcome.exitCode === null ? outcome.signal : outcome.exitCode).not.toBe(0);
  });

  it("rejects when the command cannot start", async () => {
    await expect(defaultSpawn({ ...node(""), command: join(dir, "no-such-tirion") })).rejects.toThrow();
  });

  it("reads the result file from disk by default", async () => {
    const resultFile = join(dir, "result.json");
    await writeFile(resultFile, resultJson);
    const result = await runTirion({ ...options, resultFile }, { ...fakeSpawn({ exitCode: 1, signal: null }), env: {} });
    expect(result).toMatchObject({ exitCode: 1, outcome: "failed", sessionId: "sess_abcd1234" });
  });
});
