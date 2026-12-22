// Workflow backport-cell: prepare -> expose -> pick -> resolve -> verify -> register (SPEC section 5).
//
// Declared with Omega's defineWorkflow and run by AgentWorkflowRunner: one tool step per superstep, a loop edge
// verify -> resolve for the single Sonar retry, and Omega's checkpoint after every superstep stored in the cell's
// own checkpoint (state/cells/<cellId>.checkpoint.json, atomic write). A restart that finds a checkpoint mid-cell
// resumes the run from it, so finished steps are not run again. Omega's tool journal is off (journal: false): the
// durable tool journal is Sternway's state/journal.jsonl, which the crew modules write around every side effect,
// and each step guards itself (lastDoneStep, the Wright's stored session, the Assayer's head-keyed record), so a
// step that was cut off must run again on resume rather than be refused as a started side effect.
import { readFile } from "node:fs/promises";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  type AgentWorkflowCheckpoint,
  type JsonObject,
  type Sandbox,
  type SubagentSupervisor,
} from "@future-agi/omega-core";
import { defineWorkflow, tool, toolStep, workflowEdge, type OmegaWorkflow } from "@future-agi/omega-core/framework";
import { ensureWorktree, resolveCommit } from "../adapters/git.js";
import type { GitHubAdapter, RepoRef } from "../adapters/github.js";
import type { TirionCommand } from "../adapters/tirion.js";
import { withLineTests, type SternwayConfig } from "../config.js";
import { runAssayer, type SonarReader } from "../crew/assayer.js";
import { runPilot, type ConflictClassifier } from "../crew/pilot.js";
import { runRegistrar, type OmegaCli } from "../crew/registrar.js";
import { runLogSetupLogger } from "../crew/setup.js";
import { EXPOSE_FILE, evidencePathFor, survey, type CommandRunner, type ExposeEvidence } from "../crew/surveyor.js";
import { runWright } from "../crew/wright.js";
import type { CellCheckpoint, CheckpointStore } from "../durability/checkpoint.js";
import type { Journal } from "../durability/journal.js";
import type { RunLog } from "../durability/runlog.js";
import type { Refusal } from "../policy/refusals.js";
import type { AgentName, Cell, CellStatus, Exposure, Trace } from "../types.js";

export const BACKPORT_CELL_STEPS = ["prepare", "expose", "pick", "resolve", "verify", "register"] as const;
export type BackportCellStepId = (typeof BACKPORT_CELL_STEPS)[number];
export type BackportCellWorkflow = OmegaWorkflow;

/** What a step tells the graph: go on, stop the cell for this pass, or send verify back to resolve. */
export type StepNext = "continue" | "end" | "retry";
export const WORKFLOW_ID = "backport-cell";
const NEXT_PATH = "output.content.next";
/** The first resolve -> verify pass plus the one Sonar retry. */
const RESOLVE_PASSES = 2;
/** What a dry run's verify step reports: it neither runs the Assayer, pushes nor waits for SonarQube. */
export const DRY_RUN_VERIFY = "skipped in dry run (no push, no SonarQube wait, no PR)";

const STEP_AGENT: Record<BackportCellStepId, AgentName | undefined> = {
  prepare: undefined,
  expose: "Surveyor",
  pick: "Pilot",
  resolve: "Wright",
  verify: "Assayer",
  register: "Registrar",
};

/** The graph: each step leads to the next while it says "continue"; verify loops back to resolve on "retry". */
export function defineBackportCellWorkflow(execute: (step: BackportCellStepId) => Promise<JsonObject>): BackportCellWorkflow {
  const steps = BACKPORT_CELL_STEPS.map((id) =>
    toolStep(
      id,
      tool({
        name: `sternway_${id}`,
        description: `backport-cell step ${id}`,
        inputSchema: { type: "object", additionalProperties: true },
        execute: () => execute(id),
      }),
    ),
  );
  const edges = BACKPORT_CELL_STEPS.slice(1).map((target, index) =>
    workflowEdge(BACKPORT_CELL_STEPS[index] ?? "prepare", target, { condition: { path: NEXT_PATH, equals: "continue" } }),
  );
  edges.push({ id: "verify-resolve", source: "verify", target: "resolve", loop: { until: { path: NEXT_PATH, equals: "retry", not: true }, maxPasses: RESOLVE_PASSES } });
  return defineWorkflow({ id: WORKFLOW_ID, name: WORKFLOW_ID, steps, edges, entryNodeIds: ["prepare"], description: "SPEC section 5" });
}

export function stepIndex(step: BackportCellStepId | undefined): number {
  return step === undefined ? -1 : BACKPORT_CELL_STEPS.indexOf(step);
}

const TERMINAL: ReadonlySet<CellStatus> = new Set(["backported", "not_affected", "refused", "needs_human"]);

export function isTerminal(cell: Pick<Cell, "status">): boolean {
  return TERMINAL.has(cell.status);
}

/** The step a restart continues at, when the stored Omega checkpoint is mid-run; undefined otherwise. */
export function resumeStep(checkpoint: AgentWorkflowCheckpoint | undefined): BackportCellStepId | undefined {
  if (checkpoint?.phase !== "after_superstep") return undefined;
  const next = checkpoint.nextNodeIds[0];
  return BACKPORT_CELL_STEPS.find((step) => step === next);
}

export interface BackportCellInput {
  cell: Cell;
  /** The local clone of the patient repo that owns the worktrees. */
  repo: string;
  stateRoot: string;
  /** Tests run with the cell line's lineOverrides merged over `tests`. */
  config: Pick<SternwayConfig, "tests" | "budget" | "sensitivePaths" | "pilot" | "wright" | "sonar"> & Partial<Pick<SternwayConfig, "lineOverrides" | "git" | "upstream">>;
  repoRef: RepoRef;
  /** The fix's trace, for the PR body's origin section. */
  trace?: Trace;
  remote?: string;
  sonarBaseUrl?: string;
  /**
   * BackportBench replay: the base is a replay branch, the Assayer neither pushes nor reads Sonar, and the Registrar
   * step is skipped (no PR, no Omega receipts). The cell's result branch (cell.branch) is kept.
   */
  replay?: boolean;
  /**
   * `sternway once --dry-run`: prepare, expose, pick and resolve run for real; verify stops the run with outcome
   * "dry_run" (DRY_RUN_VERIFY), so nothing is pushed, no PR is opened and no Omega receipt is written.
   */
  dryRun?: boolean;
}

export interface BackportCellDeps {
  checkpoints: CheckpointStore;
  journal: Journal;
  /** Its folder runs/<night> holds the evidence and night.jsonl. */
  runLog: RunLog;
  github: Pick<GitHubAdapter, "createOrUpdateDraftPr">;
  sonar: SonarReader;
  supervisor: SubagentSupervisor;
  tirion: TirionCommand;
  omega: OmegaCli;
  runner?: CommandRunner;
  classifier?: ConflictClassifier;
  pass?: number;
  now?: () => Date;
  killGraceMs?: number;
  sandbox?: (root: string, passEnv: readonly string[], timeoutMs: number) => Sandbox;
  /** Checked before each step starts: true ends this run as waiting (the process is stopping; finished steps are checkpointed). */
  shouldStop?: () => boolean;
}

export interface BackportCellOutput {
  cell: Cell;
  /**
   * registered: the draft PR exists. replayed: a replay passed verify (no Registrar). ended: a refusal or exposure
   * stopped the cell. waiting: try again next pass. dry_run: a dry run reached verify.
   */
  outcome: "registered" | "replayed" | "ended" | "waiting" | "terminal" | "dry_run";
  /** The step the cell stopped at. */
  step?: BackportCellStepId;
  reason?: string;
  /** Set when this call resumed a run that a crash cut off. */
  resumedFrom?: BackportCellStepId;
}

interface Stop {
  outcome: "ended" | "waiting" | "registered" | "replayed" | "dry_run";
  step: BackportCellStepId;
  reason?: string;
}

async function readExpose(path: string): Promise<ExposeEvidence | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as ExposeEvidence;
  } catch {
    return undefined;
  }
}

function exposureEnd(exposure: Exposure, detail: string): { status: CellStatus; refusal: Refusal } | undefined {
  if (exposure === "not_affected") return { status: "not_affected", refusal: { code: "NOT_AFFECTED", detail } };
  if (exposure === "unknown") return { status: "refused", refusal: { code: "EXPOSURE_UNKNOWN", detail } };
  return undefined;
}

/** Advances one cell by one workflow run: to its draft PR, to a stop, or to a wait for SonarQube. */
export async function runBackportCell(input: BackportCellInput, deps: BackportCellDeps): Promise<BackportCellOutput> {
  const now = deps.now ?? (() => new Date());
  const pass = deps.pass ?? 0;
  const id = input.cell.id;
  const runDir = deps.runLog.dir;
  const config = withLineTests(input.config, input.cell.line);
  const setupLog = (agent: AgentName, step: BackportCellStepId) => runLogSetupLogger(deps.runLog, { pass, cell: id, agent, step });
  const stored = await deps.checkpoints.load(id);
  let cell: Cell = stored?.cell ?? input.cell;
  if (isTerminal(cell)) return { cell, outcome: "terminal", ...(cell.refusal === undefined ? {} : { reason: cell.refusal.detail }) };

  let stop: Stop | undefined;
  let failure: unknown;
  let worktreePath: string | undefined;

  const load = async (): Promise<CellCheckpoint | undefined> => {
    const saved = await deps.checkpoints.load(id);
    if (saved !== undefined) cell = saved.cell;
    return saved;
  };
  const save = async (step: BackportCellStepId, extra: Partial<CellCheckpoint> = {}): Promise<void> => {
    cell = { ...cell, updatedAt: now().toISOString() };
    await deps.checkpoints.save({ cell, lastDoneStep: step, savedAt: cell.updatedAt, ...extra });
  };
  const log = (step: BackportCellStepId, event: string, data: Record<string, unknown> = {}) => {
    const agent = STEP_AGENT[step];
    return deps.runLog.log({ event: `step.${event}`, pass, cell: id, step, data: { workflow: WORKFLOW_ID, ...data }, ...(agent === undefined ? {} : { agent }) });
  };
  const end = async (step: BackportCellStepId, outcome: Stop["outcome"], reason?: string): Promise<JsonObject> => {
    stop = { outcome, step, ...(reason === undefined ? {} : { reason }) };
    return { next: "end", outcome, ...(reason === undefined ? {} : { reason }) };
  };
  const refuse = async (step: BackportCellStepId, status: CellStatus, refusal: Refusal, lastDone: BackportCellStepId): Promise<JsonObject> => {
    cell = { ...cell, status, refusal };
    await save(lastDone);
    return end(step, "ended", `${refusal.code}: ${refusal.detail}`);
  };
  const worktree = async (): Promise<string> => {
    worktreePath ??= (await ensureWorktree(input.repo, id, cell.line, cell.baseSha, input.stateRoot, cell.branch)).path;
    return worktreePath;
  };

  const steps: Record<BackportCellStepId, (saved: CellCheckpoint | undefined) => Promise<JsonObject>> = {
    prepare: async () => {
      if (cell.fix.testFiles.length === 0) {
        return refuse("prepare", "needs_human", { code: "NO_TEST_IN_FIX", detail: `PR #${cell.fix.pr} changes no test file; exposure cannot be proven` }, "prepare");
      }
      const path = await worktree();
      await save("prepare");
      return { next: "continue", worktree: path };
    },
    expose: async () => {
      const evidencePath = evidencePathFor(runDir, id, EXPOSE_FILE);
      const evidence = await readExpose(evidencePath);
      const base = await resolveCommit(input.repo, cell.baseSha);
      let exposure: Exposure;
      let detail: string;
      if (evidence?.baseSha === base && evidence.fixMergeSha === cell.fix.mergeSha) {
        exposure = evidence.classification;
        detail = `${evidence.reason.rule}: ${evidence.reason.match}`;
      } else {
        const out = await survey({
          cell,
          repo: input.repo,
          stateRoot: input.stateRoot,
          runDir,
          config,
          setupLog: setupLog("Surveyor", "expose"),
          ...(deps.runner === undefined ? {} : { runner: deps.runner }),
          now,
        });
        exposure = out.exposure;
        detail = `${out.reason.rule}: ${out.reason.match}`;
      }
      cell = { ...cell, exposure };
      const stopHere = exposureEnd(exposure, `${detail} (evidence ${evidencePath})`);
      if (stopHere !== undefined) return refuse("expose", stopHere.status, stopHere.refusal, "expose");
      await save("expose");
      return { next: "continue", exposure, evidence: evidencePath };
    },
    pick: async () => {
      const out = await runPilot({
        cell,
        repo: input.repo,
        stateRoot: input.stateRoot,
        config,
        runLog: deps.runLog,
        pass,
        journal: deps.journal,
        now,
        ...(deps.classifier === undefined ? {} : { classifier: deps.classifier }),
      });
      cell = out.cell;
      worktreePath = out.worktreePath;
      await save("pick");
      if (out.next === "none") return end("pick", "ended", cell.refusal === undefined ? "refused by the Pilot" : `${cell.refusal.code}: ${cell.refusal.detail}`);
      return { next: "continue", pick: out.pick };
    },
    resolve: async (saved) => {
      if (cell.pick?.result !== "conflict") {
        await save("resolve");
        return { next: "continue", resolve: "skipped", reason: "clean pick" };
      }
      const retry = saved?.workflow?.retry;
      const out = await runWright(
        { cell, worktreePath: await worktree(), stateRoot: input.stateRoot, config, ...(retry === undefined ? {} : { sonarFailures: retry }) },
        {
          supervisor: deps.supervisor,
          tirion: deps.tirion,
          checkpoints: deps.checkpoints,
          runLog: deps.runLog,
          journal: deps.journal,
          pass,
          now,
          ...(deps.killGraceMs === undefined ? {} : { killGraceMs: deps.killGraceMs }),
          ...(deps.sandbox === undefined ? {} : { sandbox: deps.sandbox }),
        },
      );
      cell = out.cell;
      if (out.result === "refused") return end("resolve", "ended", out.refusal === undefined ? "refused" : `${out.refusal.code}: ${out.refusal.detail}`);
      if (retry !== undefined) {
        const after = await load();
        await save("resolve", { workflow: { ...(after?.workflow?.omega === undefined ? {} : { omega: after.workflow.omega }) } });
      }
      return { next: "continue", resolve: out.result, commit: out.commitSha ?? null };
    },
    verify: async () => {
      if (input.dryRun === true) return end("verify", "dry_run", DRY_RUN_VERIFY);
      const out = await runAssayer(
        {
          cell,
          worktreePath: await worktree(),
          runDir,
          config,
          repo: input.repoRef,
          ...(input.trace === undefined ? {} : { trace: input.trace }),
          ...(input.sonarBaseUrl === undefined ? {} : { sonarBaseUrl: input.sonarBaseUrl }),
          ...(input.remote === undefined ? {} : { remote: input.remote }),
          ...(input.replay === true ? { publish: false } : {}),
        },
        {
          checkpoints: deps.checkpoints,
          journal: deps.journal,
          runLog: deps.runLog,
          sonar: deps.sonar,
          github: deps.github,
          pass,
          now,
          setupLog: setupLog("Assayer", "verify"),
          ...(deps.runner === undefined ? {} : { runner: deps.runner }),
        },
      );
      cell = out.cell;
      if (out.result === "passed") return { next: "continue", headSha: out.headSha };
      if (out.result === "waiting") return end("verify", "waiting", out.reason);
      if (out.result === "refused") return end("verify", "ended", out.refusal === undefined ? "refused" : `${out.refusal.code}: ${out.refusal.detail}`);
      const saved = await load();
      await deps.checkpoints.save({ cell, lastDoneStep: saved?.lastDoneStep ?? "resolve", savedAt: now().toISOString(), workflow: { ...saved?.workflow, ...(out.sonarFeedback === undefined ? {} : { retry: out.sonarFeedback }) } });
      return { next: "retry", headSha: out.headSha };
    },
    register: async () => {
      if (input.replay === true) {
        cell = { ...cell, status: "backported" };
        await save("register");
        return end("register", "replayed", "replay: the Registrar is skipped (no PR, no Omega receipts)");
      }
      const out = await runRegistrar(
        {
          cell,
          worktreePath: await worktree(),
          runDir,
          stateRoot: input.stateRoot,
          repo: input.repoRef,
          upstream: input.config.upstream,
          sonar: { projectKey: input.config.sonar.projectKey, ...(input.sonarBaseUrl === undefined ? {} : { baseUrl: input.sonarBaseUrl }) },
          ...(input.trace === undefined ? {} : { trace: input.trace }),
        },
        { github: deps.github, omega: deps.omega, checkpoints: deps.checkpoints, runLog: deps.runLog, pass, now },
      );
      cell = out.cell;
      return end("register", "registered", `draft PR #${out.pr.number}; release gate ${out.gate.status}`);
    },
  };

  const execute = async (step: BackportCellStepId): Promise<JsonObject> => {
    try {
      const saved = await load();
      const retryPending = step === "resolve" && saved?.workflow?.retry !== undefined;
      if (stepIndex(saved?.lastDoneStep) >= stepIndex(step) && !retryPending) {
        await log(step, "skip", { lastDoneStep: saved?.lastDoneStep ?? null });
        return { next: "continue", skipped: true };
      }
      if (deps.shouldStop?.() === true) return await end(step, "waiting", "stopping before this step");
      await log(step, "start");
      const result = await steps[step](saved);
      await log(step, "done", { ...result });
      return result;
    } catch (error) {
      failure ??= error;
      throw error;
    }
  };

  const workflow = defineBackportCellWorkflow(execute);
  const tools = new ToolRegistry();
  for (const definition of workflow.tools) tools.register(definition);
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }),
    journal: false,
    onCheckpoint: async (checkpoint) => {
      const saved = await deps.checkpoints.load(id);
      const base = saved ?? { cell, savedAt: now().toISOString() };
      await deps.checkpoints.save({ ...base, workflow: { ...base.workflow, omega: checkpoint } });
    },
  });

  const runInput = { input: { cellId: id }, sessionId: `sternway-${id}` };
  const resumedFrom = resumeStep(stored?.workflow?.omega);
  let run;
  if (resumedFrom !== undefined && stored?.workflow?.omega !== undefined) {
    await deps.runLog.processResumed(pass, { cell: id, fromStep: resumedFrom });
    run = await runner.resume(workflow.workflow, runInput, { checkpoint: stored.workflow.omega });
  } else {
    run = await runner.run(workflow.workflow, runInput);
  }
  if (failure !== undefined) throw failure;
  if (run.status !== "succeeded") throw new Error(`workflow ${WORKFLOW_ID} for ${id} ended ${run.status}: ${run.statusReason ?? JSON.stringify(run.output)}`);

  const result: BackportCellOutput = { cell, outcome: stop?.outcome ?? "ended" };
  if (stop !== undefined) result.step = stop.step;
  if (stop?.reason !== undefined) result.reason = stop.reason;
  if (resumedFrom !== undefined) result.resumedFrom = resumedFrom;
  return result;
}
