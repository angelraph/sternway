// .sternway.yml schema (SPEC section 7).
import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { DEFAULT_GIT_IDENTITY, type GitIdentity } from "./adapters/git-identity.js";
import type { LineName } from "./types.js";

/**
 * How a checkout's tests run. `setup` installs the dependencies first (absent or "" means none; parseConfig always
 * sets it), bounded by setupTimeoutSec.
 */
export interface TestsConfig {
  perCell: string;
  suite: string;
  timeoutSec: number;
  testGlobs: string[];
  setup?: string;
  setupTimeoutSec?: number;
}

/** The commands a release line may override; merged over `tests` wherever tests run on that line. */
export interface LineTestsOverride {
  perCell?: string | undefined;
  suite?: string | undefined;
  setup?: string | undefined;
}
export type LineOverrides = Record<LineName, { tests?: LineTestsOverride | undefined }>;

export interface SternwayConfig {
  source: LineName;
  lines: LineName[];
  /**
   * owner/name of the repository where fixes are merged, when that is not the patient repo (a fork). Used only to
   * build links to fix and origin PRs. Sternway never calls its API and never writes to it.
   */
  upstream?: string | undefined;
  select: { labels: string[]; titlePrefixes: string[] };
  since: string;
  tests: TestsConfig;
  /** Per-line test commands, e.g. a different suite on an older line. */
  lineOverrides: LineOverrides;
  budget: { maxDiffRatio: number; allowedExtraPaths: string[] };
  sensitivePaths: string[];
  trace: { maxTags: number; maxProbes: number; tagPattern: string };
  package: { ecosystem: "npm"; name: string };
  /**
   * analysisTimeoutSec bounds the Assayer's wait for the analysis of a head SHA; pollSec is the poll interval.
   * gateOn: where the gate is read. "pull_request" opens the draft PR before the read (the free plan has no branch
   * results); "branch" reads the gate of the pushed branch.
   */
  sonar: { organization: string; projectKey: string; analysisTimeoutSec: number; pollSec: number; gateOn: SonarGateOn };
  /** maxCellsPerPass: how many open cells one pass advances (each by one backport-cell run). */
  schedule: { passEveryMin: number; nightHours: number; maxCellsPerPass: number };
  /** The Pilot's conflict classifier (rule 4). Its provider key is read only from the environment. */
  pilot: { classifierModel: string; classifierTimeoutSec: number };
  /** The Wright: Tirion's time limit and the provider variables passed into its sandbox (nothing else is). */
  wright: { timeoutSec: number; passEnv: string[] };
  /** The Purser posts the morning report as one comment per night on this issue, when it is set. */
  report: { issueNumber?: number | undefined };
  /** BackportBench: sonar pushes sternway/bench-<id> to the patient fork and reads its gate; off, gate_ok is "not_checked". */
  bench: { sonar: boolean };
  /**
   * The identity Sternway's commits carry, set per git command through its environment (never in a git config file).
   * STERNWAY_GIT_NAME / STERNWAY_GIT_EMAIL override it.
   */
  git: { identity: GitIdentity };
}

export type SonarGateOn = "pull_request" | "branch";

/** A line name becomes part of a cell id and a branch name (SPEC section 8), so it must fit [\w.]+. */
export const LINE_NAME_PATTERN = /^[\w.]+$/;

const lineName = z
  .string()
  .regex(LINE_NAME_PATTERN, "line name must contain only letters, digits, '_' and '.' (e.g. \"5.x\")");
const nonEmpty = z.string().trim().min(1);
/** `owner/name` of a GitHub repository. */
export const UPSTREAM_PATTERN = /^[\w.-]+\/[\w.-]+$/;

export const DEFAULT_TEST_GLOBS = ["test/**", "tests/**", "**/*.test.*", "**/*.spec.*"] as const;
/** Runs node:test files and tap-style files alike (a tap-style file exits non-zero on a failed assertion). */
export const DEFAULT_PER_CELL = "node --test {files}";
/** Installs a checkout's dependencies; most patients commit no lockfile, so every checkout needs it before a test. */
export const DEFAULT_TEST_SETUP = "npm install --no-audit --no-fund --ignore-scripts --prefer-offline --loglevel=error";
/** A small, cheap model is enough to pick "mechanical" or "semantic"; `vendor:model` as Omega reads it. */
export const DEFAULT_CLASSIFIER_MODEL = "anthropic:claude-haiku-4-5";
/** Provider keys Tirion may need; only those set in the environment are passed. Tokens are never on this list. */
export const DEFAULT_TIRION_PASS_ENV = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY"] as const;
/** Environment variable names that must never reach Tirion, whatever the config says. */
export const FORBIDDEN_TIRION_ENV: ReadonlySet<string> = new Set(["GITHUB_TOKEN", "GH_TOKEN", "SONAR_TOKEN"]);
const ENV_NAME_PATTERN = /^[A-Za-z_]\w*$/;
const positiveInt = z.number().int().positive();

function isValidRegex(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

export const configSchema = z.strictObject({
  source: lineName,
  lines: z.array(lineName).min(1, "at least one supported line is required"),
  upstream: z.string().trim().regex(UPSTREAM_PATTERN, 'must look like "owner/name"').optional(),
  select: z
    .strictObject({
      labels: z.array(nonEmpty).default(["backport"]),
      titlePrefixes: z.array(nonEmpty).default(["fix:", "fix("]),
    })
    .prefault({}),
  since: z.iso.date(),
  tests: z.strictObject({
    perCell: nonEmpty.default(DEFAULT_PER_CELL),
    suite: nonEmpty,
    timeoutSec: positiveInt.default(600),
    /** Which changed files of a fix count as its tests (repo-relative globs). */
    testGlobs: z.array(nonEmpty).min(1).default([...DEFAULT_TEST_GLOBS]),
    /** "" turns the dependency setup off (a patient without dependencies). */
    setup: z.string().trim().default(DEFAULT_TEST_SETUP),
    setupTimeoutSec: positiveInt.default(600),
  }),
  lineOverrides: z
    .record(
      lineName,
      z.strictObject({
        tests: z.strictObject({ perCell: nonEmpty.optional(), suite: nonEmpty.optional(), setup: z.string().trim().optional() }).optional(),
      }),
    )
    .default({}),
  budget: z
    .strictObject({
      maxDiffRatio: z.number().positive().default(3),
      allowedExtraPaths: z.array(nonEmpty).default(["test/**"]),
    })
    .prefault({}),
  sensitivePaths: z.array(nonEmpty).default([]),
  trace: z
    .strictObject({
      maxTags: positiveInt.default(40),
      maxProbes: positiveInt.default(14),
      tagPattern: z.string().refine(isValidRegex, "must be a valid regular expression").default(String.raw`^v\d+\.\d+\.\d+$`),
    })
    .prefault({}),
  package: z.strictObject({ ecosystem: z.literal("npm"), name: nonEmpty }),
  sonar: z.strictObject({
    organization: nonEmpty,
    projectKey: nonEmpty,
    analysisTimeoutSec: positiveInt.default(600),
    pollSec: positiveInt.default(15),
    gateOn: z.enum(["pull_request", "branch"]).default("pull_request"),
  }),
  schedule: z
    .strictObject({
      passEveryMin: positiveInt.default(20),
      nightHours: positiveInt.default(7),
      maxCellsPerPass: positiveInt.default(6),
    })
    .prefault({}),
  pilot: z
    .strictObject({
      classifierModel: nonEmpty.default(DEFAULT_CLASSIFIER_MODEL),
      classifierTimeoutSec: positiveInt.default(60),
    })
    .prefault({}),
  wright: z
    .strictObject({
      timeoutSec: positiveInt.default(900),
      passEnv: z
        .array(
          z
            .string()
            .regex(ENV_NAME_PATTERN, "must be an environment variable name")
            .refine((name) => !FORBIDDEN_TIRION_ENV.has(name.toUpperCase()), "GitHub and Sonar tokens never reach Tirion"),
        )
        .default([...DEFAULT_TIRION_PASS_ENV]),
    })
    .prefault({}),
  report: z.strictObject({ issueNumber: positiveInt.optional() }).prefault({}),
  bench: z.strictObject({ sonar: z.boolean().default(false) }).prefault({}),
  git: z
    .strictObject({
      identity: z
        .strictObject({ name: nonEmpty.default(DEFAULT_GIT_IDENTITY.name), email: nonEmpty.default(DEFAULT_GIT_IDENTITY.email) })
        .prefault({}),
    })
    .prefault({}),
})
  .superRefine((config, ctx) => {
    const known = new Set([config.source, ...config.lines]);
    for (const line of Object.keys(config.lineOverrides)) {
      if (!known.has(line)) ctx.addIssue({ code: "custom", path: ["lineOverrides", line], message: "not the source or a configured line" });
    }
  });

/** The test commands for `line`: its lineOverrides merged over `tests`. Pure. */
export function testsFor<T extends TestsConfig>(config: { tests: T; lineOverrides?: LineOverrides | undefined }, line: LineName | undefined): T {
  const override = line === undefined ? undefined : config.lineOverrides?.[line]?.tests;
  if (override === undefined) return config.tests;
  const merged: T = { ...config.tests };
  if (override.perCell !== undefined) merged.perCell = override.perCell;
  if (override.suite !== undefined) merged.suite = override.suite;
  if (override.setup !== undefined) merged.setup = override.setup;
  return merged;
}

/** `config` with the test commands of `line` in place of `tests`, for code that runs tests on that line only. */
export function withLineTests<C extends { tests: TestsConfig; lineOverrides?: LineOverrides | undefined }>(config: C, line: LineName): C {
  return { ...config, tests: testsFor(config, line) };
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
  readonly problems: string[];

  constructor(problems: string[], source?: string) {
    const where = source === undefined ? "" : ` in ${source}`;
    super(`invalid Sternway config${where}:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    this.problems = problems;
  }
}

function formatPath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return "(root)";
  return path
    .map((segment, index) => {
      if (typeof segment === "number") return `[${segment}]`;
      return index === 0 ? String(segment) : `.${String(segment)}`;
    })
    .join("");
}

function issueToProblems(issue: z.core.$ZodIssue): string[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => `${formatPath([...issue.path, key])}: unknown field`);
  }
  return [`${formatPath(issue.path)}: ${issue.message}`];
}

/** Validates an already-parsed YAML/JSON value. Throws one ConfigError listing every bad field. */
export function parseConfig(value: unknown, source?: string): SternwayConfig {
  const result = configSchema.safeParse(value);
  if (!result.success) throw new ConfigError(result.error.issues.flatMap(issueToProblems), source);
  return result.data;
}

/** Parses .sternway.yml text. */
export function loadConfig(text: string, source?: string): SternwayConfig {
  let value: unknown;
  try {
    value = parseYaml(text);
  } catch (error) {
    throw new ConfigError([`(yaml): ${(error as Error).message}`], source);
  }
  return parseConfig(value ?? {}, source);
}

export async function loadConfigFile(path: string): Promise<SternwayConfig> {
  return loadConfig(await readFile(path, "utf8"), path);
}
