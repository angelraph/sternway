// The real crew behind the night loop: Harbormaster scan, trace-fix in bisect batches, the Herald (OSV advisory
// drafts) and backport-cell runs. Everything is built from the environment once per process.
import { join } from "node:path";
import { ensureClone, readFileAt, resolveCommit } from "../adapters/git.js";
import { GitHubAdapter, createGitHubClient, type RepoRef } from "../adapters/github.js";
import { SonarClient } from "../adapters/sonarcloud.js";
import { resolveTirionCommand } from "../adapters/tirion.js";
import { loadConfig, loadConfigFile, type SternwayConfig } from "../config.js";
import { resolveOmegaCommand } from "../crew/admission.js";
import { createHerald } from "../crew/herald.js";
import { runHarbormaster } from "../crew/harbormaster.js";
import { createOmegaClassifier } from "../crew/pilot.js";
import { createOmegaPurserWriter, createPurser, type LineHealthReader, type PurserHook, type PurserWriter } from "../crew/purser.js";
import { omegaCli } from "../crew/registrar.js";
import { createWrightSupervisor } from "../crew/wright.js";
import { CheckpointStore } from "../durability/checkpoint.js";
import { Journal } from "../durability/journal.js";
import type { LineName } from "../types.js";
import { runBackportCell, type BackportCellDeps } from "./backport-cell.js";
import type { NightCrew } from "./night.js";
import { loadTraceCheckpoint, runTraceFix } from "./trace-fix.js";

/** Bisect probes one pass spends on one fix: the trace advances a little each pass, cells of other fixes still run. */
export const PROBES_PER_PASS = 3;
export const CONFIG_FILE = ".sternway.yml";

export interface CrewRunners {
  harbormaster: typeof runHarbormaster;
  traceFix: typeof runTraceFix;
  backportCell: typeof runBackportCell;
}

export interface CrewSetup {
  config: SternwayConfig;
  stateRoot: string;
  /** What the Tracer clones (path or URL) into state/clones/source. */
  sourceRepo: string;
  /** Local clone that owns the cell worktrees. */
  cellRepo: string;
  repoRef: RepoRef;
  github: Pick<GitHubAdapter, "listMergedPrs" | "listPullsForCommit" | "createOrUpdateDraftPr">;
  /** Called before each scan (fetch the cell clone). */
  refresh?: () => Promise<void>;
  baseShaFor: (line: LineName) => Promise<string>;
  cellDeps: Omit<BackportCellDeps, "runLog" | "pass" | "shouldStop" | "github">;
  probeBatch?: number;
  herald?: NightCrew["herald"];
  runners?: Partial<CrewRunners>;
  /** Read-only SonarQube client for the end-of-night line health; without one every gate is "unknown". */
  sonar?: LineHealthReader;
  /** Posts the morning comment; without one the Purser only writes the file. */
  comments?: Pick<GitHubAdapter, "postComment">;
  /** The Purser's model; without one its deterministic sentences are used. */
  purserWriter?: PurserWriter;
  /** Replaces the whole end-of-night hook (tests). */
  purser?: PurserHook;
}

export function createNightCrew(setup: CrewSetup): NightCrew {
  const { config, stateRoot, repoRef, github } = setup;
  const harbormaster = setup.runners?.harbormaster ?? runHarbormaster;
  const traceFix = setup.runners?.traceFix ?? runTraceFix;
  const backportCell = setup.runners?.backportCell ?? runBackportCell;
  return {
    scan: async (ctx) => {
      await setup.refresh?.();
      const out = await harbormaster({ config, github, repo: repoRef, stateRoot, runLog: ctx.runLog, baseShaFor: setup.baseShaFor, pass: ctx.pass });
      return { newCells: out.newCells.length };
    },
    trace: async (fix, ctx, mode) => {
      const stored = await loadTraceCheckpoint(stateRoot, fix.pr);
      if (stored?.done === true) return { done: true, advanced: false, trace: stored.trace };
      const trace = await traceFix({
        fix,
        sourceRepo: setup.sourceRepo,
        stateRoot,
        config,
        github,
        repo: repoRef,
        runLog: ctx.runLog,
        pass: ctx.pass,
        shouldStop: ctx.shouldStop,
        ...(mode === "batch" ? { probeBatch: setup.probeBatch ?? PROBES_PER_PASS } : {}),
      });
      return { done: trace.paused !== true, advanced: true, trace };
    },
    herald: setup.herald ?? createHerald({ config, repo: repoRef, stateRoot }),
    purser:
      setup.purser ??
      createPurser({
        config,
        repo: repoRef,
        stateRoot,
        ...(setup.sonar === undefined ? {} : { sonar: setup.sonar }),
        ...(setup.comments === undefined ? {} : { github: setup.comments }),
        ...(setup.purserWriter === undefined ? {} : { writer: setup.purserWriter }),
      }),
    runCell: (cell, trace, ctx) =>
      backportCell(
        { cell, repo: setup.cellRepo, stateRoot, config, repoRef, trace },
        { ...setup.cellDeps, github, runLog: ctx.runLog, pass: ctx.pass, shouldStop: ctx.shouldStop },
      ),
  };
}

const REPO_PATTERN = /^([\w.-]+)\/([\w.-]+)$/;

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (value === undefined || value === "") throw new Error(`${name} is not set (see .env.example)`);
  return value;
}

export function parseRepoRef(value: string): RepoRef {
  const match = REPO_PATTERN.exec(value);
  if (match?.[1] === undefined || match[2] === undefined) throw new Error(`PATIENT_REPO must look like owner/repo, got "${value}"`);
  return { owner: match[1], repo: match[2] };
}

/** STERNWAY_CONFIG (a local file) when set, else .sternway.yml on the patient repo's default branch. */
export async function readCrewConfig(env: NodeJS.ProcessEnv, cellRepo: string): Promise<SternwayConfig> {
  const path = env.STERNWAY_CONFIG?.trim();
  if (path !== undefined && path !== "") return loadConfigFile(path);
  const text = await readFileAt(cellRepo, "origin/HEAD", CONFIG_FILE);
  if (text === undefined) throw new Error(`${CONFIG_FILE} not found on the default branch of the patient repo; set STERNWAY_CONFIG to a local copy`);
  return loadConfig(text, `${CONFIG_FILE} (origin/HEAD)`);
}

/** What `sternway report` needs: the config and the patient repo. No clone, no token, no model. */
export type ReportSetup = Pick<CrewSetup, "config" | "repoRef">;

/**
 * STERNWAY_CONFIG (a local file) is enough with PATIENT_REPO. Without it the config comes from the patient repo's default
 * branch, which is the full crew setup (clone and GITHUB_TOKEN).
 */
export async function loadReportSetup(stateRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<ReportSetup> {
  const path = env.STERNWAY_CONFIG?.trim();
  if (path === undefined || path === "") return loadCrewSetup(env, stateRoot);
  return { config: await loadConfigFile(path), repoRef: parseRepoRef(required(env, "PATIENT_REPO")) };
}

/**
 * Builds the real crew's setup from the environment (PATIENT_REPO, GITHUB_TOKEN, SONAR_TOKEN, TIRION_PATH, OMEGA_PATH,
 * optional STERNWAY_SOURCE_REPO and STERNWAY_CONFIG). Git is told never to prompt: a step that needs input fails.
 */
export async function loadCrewSetup(env: NodeJS.ProcessEnv, stateRoot: string): Promise<CrewSetup> {
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  const repoRef = parseRepoRef(required(env, "PATIENT_REPO"));
  const token = required(env, "GITHUB_TOKEN");
  const sourceRepo = env.STERNWAY_SOURCE_REPO?.trim() || `https://github.com/${repoRef.owner}/${repoRef.repo}.git`;
  const cellClone = join(stateRoot, "clones", "patient");
  const cellRepo = await ensureClone(sourceRepo, cellClone);
  const config = await readCrewConfig(env, cellRepo);
  const journal = new Journal(stateRoot);
  const github = new GitHubAdapter(createGitHubClient(token), journal);
  const sonar = new SonarClient(env.SONAR_TOKEN === undefined ? {} : { token: env.SONAR_TOKEN });
  return {
    config,
    stateRoot,
    sourceRepo,
    cellRepo,
    repoRef,
    github,
    sonar,
    comments: github,
    // OMEGA_LIVE_MODEL (SPEC section 11) names the Purser's small model; the Pilot's classifier model otherwise.
    purserWriter: createOmegaPurserWriter({ model: env.OMEGA_LIVE_MODEL?.trim() || config.pilot.classifierModel, env }),
    refresh: async () => {
      await ensureClone(sourceRepo, cellClone);
    },
    baseShaFor: (line) => resolveCommit(cellRepo, `origin/${line}`),
    cellDeps: {
      checkpoints: new CheckpointStore(stateRoot),
      journal,
      sonar,
      supervisor: createWrightSupervisor(stateRoot),
      tirion: resolveTirionCommand(env),
      omega: omegaCli(resolveOmegaCommand(env), env),
      classifier: createOmegaClassifier({ model: config.pilot.classifierModel, env }),
    },
  };
}
