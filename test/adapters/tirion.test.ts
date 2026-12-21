import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { InMemorySubagentSessionStore, SubagentSupervisor, type SubagentSessionRecord } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  classifyExit,
  parseResultJson,
  resolveTirionCommand,
  runTirion,
  sessionIdFromLogLine,
  tirionArgs,
  tirionEnvNames,
  TirionNotFoundError,
  type TirionCommand,
} from "../../src/adapters/tirion.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const resultJson = JSON.stringify({ session_id: "sess_abcd1234", exit_classification: "success", cost: { estimated_usd_micros: 1_250_000 } });

describe("tirionArgs", () => {
  it("builds the documented headless command line, with --resume only when resuming", () => {
    const options = { taskFile: join("wt", ".sternway", "task.md"), cwd: "wt", timeoutSec: 900 };
    const args = tirionArgs(options, "r.json");
    expect(args).toEqual([
      "--cd",
      "wt",
      "--mode",
      "build",
      "--prompt",
      `@${options.taskFile}`,
      "--format",
      "result-json",
      "--result-file",
      "r.json",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--timeout",
      "900",
    ]);
    expect(tirionArgs({ ...options, resumeSessionId: "sess_feed" }, "r.json").slice(-2)).toEqual(["--resume", "sess_feed"]);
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
});

describe("parseResultJson", () => {
  it.each([
    [resultJson, { sessionId: "sess_abcd1234", classification: "success", costUsd: 1.25 }],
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

describe("sessionIdFromLogLine", () => {
  it.each([
    ["session sess_01HZX9.a-b started", "sess_01HZX9.a-b"],
    ["[tirion] session (sess_abc), workspace=x", "sess_abc"],
    ['{"session":"sess_q1"}', undefined],
    ["session: 'sess_q2';", "sess_q2"],
    ["sess_ alone", undefined],
    ["no id here", undefined],
    ["sess_bad/char", undefined],
    ["", undefined],
  ])("reads %j", (line, expected) => {
    expect(sessionIdFromLogLine(line)).toBe(expected);
  });
});

describe("tirionEnvNames", () => {
  it("passes the settings variables and provider keys, never a GitHub or Sonar token", () => {
    expect(tirionEnvNames(["ANTHROPIC_API_KEY", "GITHUB_TOKEN", "sonar_token", "GH_TOKEN", "TIRION_HOME"])).toEqual(["TIRION_HOME", "TIRION_SETTINGS_PATH", "ANTHROPIC_API_KEY"]);
    expect(tirionEnvNames()).toEqual(["TIRION_HOME", "TIRION_SETTINGS_PATH"]);
  });
});

describe("resolveTirionCommand", () => {
  const abs = process.platform === "win32" ? "C:\\tools\\tirion.exe" : "/opt/tirion";
  const yes = () => true;
  const no = () => false;

  it("uses an absolute TIRION_PATH", () => {
    expect(resolveTirionCommand({ TIRION_PATH: ` ${abs} ` }, process.platform, yes)).toEqual({ command: abs, args: [] });
  });

  it.each([
    [{ TIRION_PATH: "tirion" }, yes, "must be an absolute path"],
    [{ TIRION_PATH: abs }, no, "names no file"],
    [{}, yes, "set TIRION_PATH"],
  ] as const)("refuses %j", (env, exists, message) => {
    expect(() => resolveTirionCommand(env, "linux", exists)).toThrow(TirionNotFoundError);
    expect(() => resolveTirionCommand(env, "linux", exists)).toThrow(message);
  });

  it("falls back to the standard install location, never to PATH", () => {
    expect(resolveTirionCommand({ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "win32", yes).command).toBe(join("C:\\Users\\a\\AppData\\Local", "Programs", "tirion", "tirion.exe"));
    expect(resolveTirionCommand({ HOME: "/home/a" }, "linux", yes).command).toBe(join("/home/a", ".local", "bin", "tirion"));
    expect(() => resolveTirionCommand({ HOME: "/home/a" }, "linux", no)).toThrow(/tirion not found at/);
  });
});

describe("runTirion under an Omega supervisor", () => {
  let dir: string;
  let supervisor: SubagentSupervisor;

  beforeEach(async () => {
    dir = await makeTempDir("tirion");
    await mkdir(join(dir, ".sternway"), { recursive: true });
    supervisor = new SubagentSupervisor({ store: new InMemorySubagentSessionStore(), supervisorId: "sternway" });
  });

  afterEach(async () => {
    supervisor.dispose();
    await removeTempDir(dir);
  });

  /** A node one-liner standing in for tirion; Tirion's own flags follow it and are ignored. */
  const node = (script: string): TirionCommand => ({ command: process.execPath, args: ["-e", script, "--"] });
  const options = (tirion: TirionCommand, extra: object = {}) => ({ taskFile: join(dir, ".sternway", "task.md"), cwd: dir, timeoutSec: 30, tirion, ...extra });

  it("reports the session id from the log before the run ends, then the result file's cost", { timeout: 30_000 }, async () => {
    const seen: { id: string; resultWritten: boolean }[] = [];
    const resultFile = join(dir, ".sternway", "tirion-result.json");
    const script = [
      "process.stderr.write('session sess_early1 opened\\n');",
      `setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(resultFile)}, ${JSON.stringify(resultJson.replace("sess_abcd1234", "sess_early1"))}); process.exit(0); }, 300);`,
    ].join(" ");
    const result = await runTirion(options(node(script)), {
      supervisor,
      onSessionId: async (id) => {
        seen.push({ id, resultWritten: await import("node:fs").then((fs) => fs.existsSync(resultFile)) });
      },
    });
    expect(seen).toEqual([{ id: "sess_early1", resultWritten: false }]);
    expect(result).toMatchObject({ exitCode: 0, outcome: "ok", sessionId: "sess_early1", costUsd: 1.25, classification: "success" });
    expect(result.subagentSessionId).toMatch(/^subagent/);
  });

  it("keeps the exit code, reads a session id from a last log line without a newline, and removes a stale result", { timeout: 30_000 }, async () => {
    await writeFile(join(dir, ".sternway", "tirion-result.json"), resultJson);
    const ids: string[] = [];
    const result = await runTirion(options(node("process.stderr.write('log sess_tail9'); process.exit(75)")), { supervisor, onSessionId: async (id) => void ids.push(id) });
    expect(result).toMatchObject({ exitCode: 75, outcome: "retry", sessionId: "sess_tail9" });
    expect(result.costUsd).toBeUndefined();
    expect(ids).toEqual(["sess_tail9"]);
  });

  it("falls back to the resumed session id when Tirion reveals none", { timeout: 30_000 }, async () => {
    const result = await runTirion(options(node("process.exit(1)"), { resumeSessionId: "sess_old" }), { supervisor });
    expect(result).toMatchObject({ exitCode: 1, outcome: "failed", sessionId: "sess_old" });
  });

  it("maps the sandbox stopping a run past its deadline to 143", { timeout: 30_000 }, async () => {
    const result = await runTirion(options(node("setInterval(() => {}, 1000)"), { timeoutSec: 0, killGraceMs: 300 }), { supervisor });
    expect(result).toMatchObject({ exitCode: 143, outcome: "timeout" });
  });

  it("surfaces a failing checkpoint write instead of losing it", { timeout: 30_000 }, async () => {
    await expect(
      runTirion(options(node("process.stderr.write('sess_x1\\n')")), {
        supervisor,
        onSessionId: async () => {
          throw new Error("disk full");
        },
      }),
    ).rejects.toThrow("disk full");
  });

  it("throws when the supervisor never ran the command", async () => {
    const refused = { id: "s1", status: "failed", error: "subagent_depth_limit", message: "too deep" } as unknown as SubagentSessionRecord;
    const fake = { start: async () => refused, wait: async () => refused } as unknown as SubagentSupervisor;
    await expect(runTirion(options(node("")), { supervisor: fake, readFile: async () => "" })).rejects.toThrow("Tirion did not start: too deep");
  });

  it("passes only the allowed variables into the sandbox", { timeout: 30_000 }, async () => {
    const saved = { ...process.env };
    process.env.GITHUB_TOKEN = "gh-secret";
    process.env.SONAR_TOKEN = "sonar-secret";
    process.env.STERNWAY_TEST_KEY = "provider";
    process.env.STERNWAY_UNLISTED = "not-inherited";
    try {
      const out = join(dir, "env.json");
      await runTirion(options(node(`require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env))`), { passEnv: ["STERNWAY_TEST_KEY", "GITHUB_TOKEN"] }), { supervisor });
      const env = JSON.parse(await import("node:fs/promises").then((fs) => fs.readFile(out, "utf8"))) as Record<string, string>;
      expect(env.STERNWAY_TEST_KEY).toBe("provider");
      expect(env.GITHUB_TOKEN).toBeUndefined();
      expect(env.SONAR_TOKEN).toBeUndefined();
      // inheritEnv: false: a variable that is set in Sternway's process but not named never reaches Tirion
      expect(env.STERNWAY_UNLISTED).toBeUndefined();
      // the identity of Tirion's commit is set in its sandbox, so it needs no global git identity
      expect(env).toMatchObject({ GIT_AUTHOR_NAME: "Sternway", GIT_AUTHOR_EMAIL: "sternway@users.noreply.github.com", GIT_COMMITTER_NAME: "Sternway" });
    } finally {
      process.env = saved;
    }
  });
});
