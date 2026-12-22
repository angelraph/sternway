import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { ConfigError, DEFAULT_TEST_SETUP, loadConfig, loadConfigFile, parseConfig, testsFor, withLineTests } from "../src/config.js";
import { makeTempDir, removeTempDir } from "./helpers/child.js";

const examplePath = fileURLToPath(new URL("../.sternway.example.yml", import.meta.url));
const patientPath = fileURLToPath(new URL("../docs/patient/fastify.sternway.yml", import.meta.url));

const minimal = {
  source: "main",
  lines: ["5.x"],
  since: "2026-12-01",
  tests: { perCell: "npx tap {files}", suite: "npm run unit" },
  package: { ecosystem: "npm", name: "fastify" },
  sonar: { organization: "org", projectKey: "key" },
};

function problemsOf(value: unknown): string[] {
  try {
    parseConfig(value);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).problems;
  }
  throw new Error("expected the config to be rejected");
}

describe("loadConfigFile", () => {
  it("parses .sternway.example.yml cleanly", async () => {
    const config = await loadConfigFile(examplePath);
    expect(config).toEqual({
      source: "main",
      lines: ["5.x", "4.x"],
      select: { labels: ["backport", "backport 5.x", "backport 4.x"], titlePrefixes: ["fix:", "fix("] },
      since: "2026-12-01",
      tests: {
        perCell: "node --test {files}",
        suite: "npm run unit",
        timeoutSec: 600,
        testGlobs: ["test/**", "tests/**", "**/*.test.*", "**/*.spec.*"],
        setup: DEFAULT_TEST_SETUP,
        setupTimeoutSec: 600,
      },
      lineOverrides: {},
      budget: { maxDiffRatio: 3, allowedExtraPaths: ["test/**"] },
      sensitivePaths: ["lib/security/**"],
      trace: { maxTags: 40, maxProbes: 14, tagPattern: String.raw`^v\d+\.\d+\.\d+$` },
      package: { ecosystem: "npm", name: "fastify" },
      sonar: { organization: "<org>", projectKey: "<patient-project-key>", analysisTimeoutSec: 600, pollSec: 15, gateOn: "pull_request" },
      schedule: { passEveryMin: 20, nightHours: 7, maxCellsPerPass: 6 },
      pilot: { classifierModel: "anthropic:claude-haiku-4-5", classifierTimeoutSec: 60 },
      wright: { timeoutSec: 900, passEnv: ["ANTHROPIC_API_KEY"] },
      report: {},
      bench: { sonar: false },
      git: { identity: { name: "Sternway", email: "sternway@users.noreply.github.com" } },
    });
  });

  it("validates the patient config for angelraph/fastify", async () => {
    const config = await loadConfigFile(patientPath);
    expect(config).toMatchObject({
      source: "main",
      lines: ["5.x", "4.x"],
      tests: { perCell: "node --test {files}", suite: "npm run unit", setup: DEFAULT_TEST_SETUP },
      package: { ecosystem: "npm", name: "fastify" },
      sonar: { organization: "angelraph", projectKey: "angelraph_fastify" },
      schedule: { passEveryMin: 20, nightHours: 7 },
      report: {},
    });
    const tags = new RegExp(config.trace.tagPattern);
    expect(["v5.9.0", "v4.29.1", "v5.0.0"].every((tag) => tags.test(tag))).toBe(true);
    expect(["v6.0.0-alpha.7", "v6.0.0", "v3.29.5", "v5.0.0-rc.1"].some((tag) => tags.test(tag))).toBe(false);
  });

  describe("with a temp file", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await makeTempDir("config");
    });
    afterEach(async () => {
      await removeTempDir(dir);
    });

    it("names the file in the error", async () => {
      const path = join(dir, ".sternway.yml");
      await writeFile(path, "source: main\n");
      await expect(loadConfigFile(path)).rejects.toThrow(`invalid Sternway config in ${path}`);
    });
  });
});

describe("loadConfig", () => {
  it("fills spec defaults for omitted sections", () => {
    const config = loadConfig(stringify(minimal));
    expect(config.select).toEqual({ labels: ["backport"], titlePrefixes: ["fix:", "fix("] });
    expect(config.tests.timeoutSec).toBe(600);
    expect(config.tests.testGlobs).toEqual(["test/**", "tests/**", "**/*.test.*", "**/*.spec.*"]);
    expect(config.budget).toEqual({ maxDiffRatio: 3, allowedExtraPaths: ["test/**"] });
    expect(config.sensitivePaths).toEqual([]);
    expect(config.trace).toEqual({ maxTags: 40, maxProbes: 14, tagPattern: String.raw`^v\d+\.\d+\.\d+$` });
    expect(config.schedule).toEqual({ passEveryMin: 20, nightHours: 7, maxCellsPerPass: 6 });
    expect(config.pilot).toEqual({ classifierModel: "anthropic:claude-haiku-4-5", classifierTimeoutSec: 60 });
    expect(config.wright).toEqual({ timeoutSec: 900, passEnv: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY"] });
  });

  it("never lets a GitHub or Sonar token into the Wright's pass-through list", () => {
    const problems = problemsOf({ ...minimal, wright: { passEnv: ["ANTHROPIC_API_KEY", "GITHUB_TOKEN", "sonar_token", "BAD NAME"] } });
    expect(problems).toEqual([
      expect.stringMatching(/^wright\.passEnv\[1\]: GitHub and Sonar tokens never reach Tirion/),
      expect.stringMatching(/^wright\.passEnv\[2\]: GitHub and Sonar tokens never reach Tirion/),
      expect.stringMatching(/^wright\.passEnv\[3\]: must be an environment variable name/),
    ]);
  });

  it("defaults perCell to node --test and the setup to npm install", () => {
    const config = loadConfig(stringify({ ...minimal, tests: { suite: "npm run unit" } }));
    expect(config.tests).toMatchObject({ perCell: "node --test {files}", setup: DEFAULT_TEST_SETUP, setupTimeoutSec: 600 });
    expect(loadConfig(stringify({ ...minimal, tests: { suite: "x", setup: "" } })).tests.setup).toBe("");
  });

  it("merges a line's overrides over tests, for that line only", () => {
    const config = loadConfig(
      stringify({ ...minimal, lines: ["5.x", "4.x"], lineOverrides: { "4.x": { tests: { suite: "npm run unit:tap", setup: "npm ci" } }, main: { tests: { perCell: "npx borp {files}" } } } }),
    );
    expect(testsFor(config, "4.x")).toEqual({ ...config.tests, suite: "npm run unit:tap", setup: "npm ci" });
    expect(testsFor(config, "main")).toEqual({ ...config.tests, perCell: "npx borp {files}" });
    expect(testsFor(config, "5.x")).toBe(config.tests);
    expect(testsFor(config, undefined)).toBe(config.tests);
    expect(testsFor({ tests: config.tests }, "4.x")).toBe(config.tests);
    expect(testsFor({ tests: config.tests, lineOverrides: { "4.x": {} } }, "4.x")).toBe(config.tests);
    expect(withLineTests(config, "4.x").tests.suite).toBe("npm run unit:tap");
    expect(config.tests.suite).toBe("npm run unit");
  });

  it("rejects an override for a line that is not configured, and unknown override fields", () => {
    expect(problemsOf({ ...minimal, lineOverrides: { "3.x": { tests: { suite: "x" } }, "5.x": { tests: { timeoutSec: 5 } } } })).toEqual([
      "lineOverrides.5.x.tests.timeoutSec: unknown field",
      "lineOverrides.3.x: not the source or a configured line",
    ]);
    expect(problemsOf({ ...minimal, lineOverrides: { "3.x": { tests: { suite: "x" } } } })).toEqual(["lineOverrides.3.x: not the source or a configured line"]);
  });

  it("reports a missing required field by path", () => {
    expect(problemsOf({ ...minimal, sonar: undefined, tests: { perCell: "node --test {files}" } })).toEqual([
      expect.stringMatching(/^tests\.suite: /),
      expect.stringMatching(/^sonar: /),
    ]);
  });

  it("reports a wrong type by path", () => {
    const problems = problemsOf({ ...minimal, lines: "5.x", trace: { maxProbes: "fourteen" } });
    expect(problems).toEqual([expect.stringMatching(/^lines: /), expect.stringMatching(/^trace\.maxProbes: /)]);
  });

  it("rejects a line name in an unknown format", () => {
    const problems = problemsOf({ ...minimal, source: "main branch", lines: ["5.x", "4.x/../main"] });
    expect(problems).toEqual([
      expect.stringMatching(/^source: line name must contain only/),
      expect.stringMatching(/^lines\[1\]: line name must contain only/),
    ]);
  });

  it("lists every bad field in one error", () => {
    expect(() => parseConfig({ ...minimal, lines: [], since: "yesterday", package: { ecosystem: "pypi", name: "x" } })).toThrow(
      /lines: at least one supported line is required\n {2}- since: .*\n {2}- package\.ecosystem: /,
    );
  });

  it("rejects unknown fields and an invalid tag pattern", () => {
    expect(problemsOf({ ...minimal, budget: { maxDiffRatio: 3, extra: 1 }, trace: { tagPattern: "(" } })).toEqual([
      "budget.extra: unknown field",
      "trace.tagPattern: must be a valid regular expression",
    ]);
  });

  it("reports a non-object document at the root", () => {
    expect(problemsOf(["a"])).toEqual([expect.stringMatching(/^\(root\): /)]);
    expect(() => loadConfig("")).toThrow(ConfigError);
  });

  it("wraps YAML syntax errors", () => {
    expect(() => loadConfig("source: [main\n")).toThrow(/\(yaml\): /);
  });
});
