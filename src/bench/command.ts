// `sternway bench ...`: wires the pickers and both bench runners to the environment (the same setup as a night).
import { join } from "node:path";
import { GitHubReader, createGitHubReadClient } from "../adapters/github.js";
import type { BenchCommand, CliIo, Command, CommandHandler } from "../cli.js";
import { RunLog } from "../durability/runlog.js";
import { loadNightState } from "../workflow/night.js";
import { loadCrewSetup, parseRepoRef, type CrewSetup } from "../workflow/night-crew.js";
import { loadBenchCases, loadTraceCases, writeCases } from "./cases.js";
import { pickAdvisoryCases, pickBackportCases } from "./pick.js";
import { runBench } from "./replay.js";
import { runTraceBench } from "./trace.js";

/** Control fixes for TraceBench come from PRs merged in the year before the pick. */
const CONTROL_WINDOW_MS = 365 * 24 * 3_600_000;

export interface BenchCommandDeps {
  stateRoot?: string;
  runsRoot?: string;
  benchDir?: string;
  traceDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Defaults to loadCrewSetup(env). */
  setup?: (stateRoot: string) => Promise<CrewSetup>;
  /** Read-only GitHub for the pickers and TraceBench's control files; defaults to Octokit with GITHUB_TOKEN. */
  reader?: () => GitHubReader;
  now?: () => Date;
  io: CliIo;
}

function defaultReader(env: NodeJS.ProcessEnv): GitHubReader {
  const token = env.GITHUB_TOKEN?.trim();
  if (token === undefined || token === "") throw new Error("GITHUB_TOKEN is not set (see .env.example)");
  return new GitHubReader(createGitHubReadClient(token));
}

/** The night the bench runs inside (state/night.json, not finished, not past its end), if any. */
async function currentNight(stateRoot: string, now: Date): Promise<string | undefined> {
  const state = await loadNightState(stateRoot);
  if (state === undefined || state.finishedAt !== undefined || Date.parse(state.endsAt) <= now.getTime()) return undefined;
  return state.night;
}

export function createBenchHandler(deps: BenchCommandDeps): CommandHandler {
  const env = deps.env ?? process.env;
  const stateRoot = deps.stateRoot ?? "state";
  const runsRoot = deps.runsRoot ?? "runs";
  const benchDir = deps.benchDir ?? "bench";
  const traceDir = deps.traceDir ?? "tracebench";
  const now = deps.now ?? (() => new Date());
  const reader = (): GitHubReader => (deps.reader ?? (() => defaultReader(env)))();
  const setup = (): Promise<CrewSetup> => (deps.setup ?? ((root) => loadCrewSetup(env, root)))(stateRoot);
  const io = deps.io;

  const pick = async (command: Extract<BenchCommand, { action: "pick" }>): Promise<number> => {
    const repo = parseRepoRef(command.repo);
    const out = await pickBackportCases(reader(), { repo, line: command.line, source: command.source, hand: command.hand, bot: command.bot, none: command.none, dev: command.dev });
    const path = join(benchDir, "cases.json");
    await writeCases(path, out.cases, command.force);
    for (const line of out.skipped) io.err(`skipped ${line}\n`);
    io.out(`wrote ${out.cases.length} cases to ${path}\n`);
    return 0;
  };

  const pickAdvisories = async (command: Extract<BenchCommand, { action: "pick-advisories" }>): Promise<number> => {
    const repo = parseRepoRef(command.repo);
    const controlsSince = new Date(now().getTime() - CONTROL_WINDOW_MS).toISOString();
    const out = await pickAdvisoryCases(reader(), { repo, packageName: command.packageName ?? repo.repo, source: command.source, controls: command.controls, controlsSince });
    const path = join(traceDir, "cases.json");
    await writeCases(path, out.cases, command.force);
    for (const line of out.skipped) io.err(`skipped ${line}\n`);
    io.out(`wrote ${out.cases.length} cases to ${path}\n`);
    return 0;
  };

  const runLogFor = async (): Promise<{ runLog: RunLog; night?: string }> => {
    const night = await currentNight(stateRoot, now());
    if (night !== undefined) return { runLog: new RunLog(runsRoot, { night, now }), night };
    return { runLog: new RunLog(runsRoot, { night: `bench-${now().toISOString().slice(0, 10)}`, now }) };
  };

  const run = async (command: Extract<BenchCommand, { action: "run" }>): Promise<number> => {
    const cases = await loadBenchCases(join(benchDir, "cases.json"));
    const crew = await setup();
    const { runLog, night } = await runLogFor();
    const out = await runBench(
      {
        cases,
        split: command.split,
        ...(command.only === undefined ? {} : { only: command.only }),
        repo: crew.cellRepo,
        stateRoot,
        benchDir,
        traceDir,
        config: crew.config,
        repoRef: crew.repoRef,
        ...(night === undefined ? {} : { night: { runsRoot, night } }),
      },
      { cellDeps: crew.cellDeps, runLog, now, log: io.out },
    );
    const h = out.summary.headline;
    io.out(`BackportBench ${out.date}: exposure agreement ${h.exposureAgreed}/${h.cases}, behavioural match on hand-made ${h.behaviourMatched}/${h.handMade}; ${out.resultsMdPath}\n`);
    return 0;
  };

  const trace = async (command: Extract<BenchCommand, { action: "trace" }>): Promise<number> => {
    const cases = await loadTraceCases(join(traceDir, "cases.json"));
    const crew = await setup();
    const { runLog } = await runLogFor();
    const out = await runTraceBench(
      {
        cases,
        ...(command.only === undefined ? {} : { only: command.only }),
        sourceRepo: crew.sourceRepo,
        stateRoot: join(stateRoot, "tracebench"),
        traceDir,
        benchDir,
        config: crew.config,
        repoRef: crew.repoRef,
      },
      { github: reader(), runLog, now, log: io.out },
    );
    const h = out.summary.headline;
    io.out(`TraceBench ${out.date}: ${h.exact} exact, ${h.tighter} tighter (proven), ${h.wider} wider (proven), ${h.unknown} unknown of ${h.advisories}; ${out.resultsMdPath}\n`);
    return 0;
  };

  return async (command: Command): Promise<number> => {
    try {
      if (command.kind !== "bench") throw new Error(`not a bench command: ${command.kind}`);
      if (command.action === "pick") return await pick(command);
      if (command.action === "pick-advisories") return await pickAdvisories(command);
      if (command.action === "trace") return await trace(command);
      return await run(command);
    } catch (error) {
      io.err(`sternway bench: ${(error as Error).message}\n`);
      return 1;
    }
  };
}
