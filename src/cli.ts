#!/usr/bin/env node
// sternway night | once --pr N [--line L] | bench | report | admit
import { existsSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { resolveTirionCommand, type TirionCommand } from "./adapters/tirion.js";
import { admitWorker, omegaCliAdmissionRunner, resolveOmegaCommand, type AdmissionRunner } from "./crew/admission.js";
import type { LineName } from "./types.js";
import { RunLog } from "./durability/runlog.js";
import { loadNightState, runNight, runOnce, type NightDeps } from "./workflow/night.js";
import { createNightCrew, loadCrewSetup, type CrewSetup } from "./workflow/night-crew.js";

export type Command =
  | { kind: "night"; hours?: number; every?: number }
  | { kind: "once"; pr: number; line?: LineName }
  | { kind: "bench" }
  | { kind: "report"; night?: string }
  | { kind: "admit" }
  | { kind: "help" };

export type CommandKind = Command["kind"];

export const USAGE = `Usage: sternway <command>

Commands:
  night [--hours H] [--every M]
                            run the overnight scheduler loop (flags override
                            schedule.nightHours and schedule.passEveryMin)
  once --pr N [--line L]    run one fix (optionally one line) end to end
  bench                     run BackportBench
  report [--night YYYY-MM-DD]
                            rebuild the morning report for a night (default:
                            the last one); never posts a second comment
  admit                     admit Tirion as a delegated code worker
`;

export class UsageError extends Error {
  override readonly name = "UsageError";
}

const NO_ARG_COMMANDS = new Set<CommandKind>(["bench", "admit"]);
const NIGHT_ID_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const HELP_FLAGS = new Set(["help", "--help", "-h"]);

function strictParse(command: string, args: string[], options: Record<string, { type: "string" }>) {
  try {
    return parseArgs({ args, options, strict: true, allowPositionals: false });
  } catch (error) {
    throw new UsageError(`${command}: ${(error as Error).message}`);
  }
}

function parsePr(raw: string | undefined): number {
  if (raw === undefined) {
    throw new UsageError("once: --pr is required");
  }
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new UsageError(`once: --pr must be a positive integer, got "${raw}"`);
  }
  return Number(raw);
}

/** A positive number of hours or minutes; decimals allowed (a short demo night). */
function parsePositive(flag: string, raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(value > 0)) throw new UsageError(`night: ${flag} must be a positive number, got "${raw}"`);
  return value;
}

function parseNight(args: string[]): Command {
  const { values } = strictParse("night", args, { hours: { type: "string" }, every: { type: "string" } });
  const hours = parsePositive("--hours", values.hours);
  const every = parsePositive("--every", values.every);
  return { kind: "night", ...(hours === undefined ? {} : { hours }), ...(every === undefined ? {} : { every }) };
}

function parseOnce(args: string[]): Command {
  const { values } = strictParse("once", args, { pr: { type: "string" }, line: { type: "string" } });
  const pr = parsePr(values.pr);
  if (values.line === undefined) {
    return { kind: "once", pr };
  }
  if (values.line.trim() === "") {
    throw new UsageError("once: --line must not be empty");
  }
  return { kind: "once", pr, line: values.line };
}

function parseReport(args: string[]): Command {
  const { values } = strictParse("report", args, { night: { type: "string" } });
  if (values.night === undefined) return { kind: "report" };
  if (!NIGHT_ID_PATTERN.test(values.night) || Number.isNaN(Date.parse(values.night))) {
    throw new UsageError(`report: --night must be a date YYYY-MM-DD, got "${values.night}"`);
  }
  return { kind: "report", night: values.night };
}

/** Parses CLI arguments (without the node and script paths) into a command. */
export function parseCommand(argv: readonly string[]): Command {
  const [name, ...rest] = argv;
  if (name === undefined || HELP_FLAGS.has(name)) {
    return { kind: "help" };
  }
  if (name === "once") {
    return parseOnce(rest);
  }
  if (name === "night") {
    return parseNight(rest);
  }
  if (name === "report") {
    return parseReport(rest);
  }
  if (NO_ARG_COMMANDS.has(name as CommandKind)) {
    strictParse(name, rest, {});
    return { kind: name as "bench" | "admit" };
  }
  throw new UsageError(`unknown command "${name}"`);
}

export type CommandHandler = (command: Command) => Promise<number>;

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

const defaultIo: CliIo = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

/** Runs the CLI and returns the process exit code. Commands are wired up by later prompts. */
export async function main(
  argv: readonly string[],
  handlers: Partial<Record<CommandKind, CommandHandler>> = {},
  io: CliIo = defaultIo,
): Promise<number> {
  let command: Command;
  try {
    command = parseCommand(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`sternway: ${error.message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }
  if (command.kind === "help") {
    io.out(USAGE);
    return 0;
  }
  const handler = handlers[command.kind];
  if (handler === undefined) {
    io.err(`sternway: "${command.kind}" is not implemented yet\n`);
    return 1;
  }
  return handler(command);
}

export interface AdmitDeps {
  stateRoot?: string;
  /** Defaults to resolveTirionCommand(). */
  tirion?: () => TirionCommand;
  /** Defaults to the Omega CLI's `delegated-work code-worker-admit`. */
  runner?: () => AdmissionRunner;
  io?: CliIo;
}

/** `sternway admit`: runs the code-worker admission once, stores state/admission.json and prints its status. */
export function createAdmitHandler(deps: AdmitDeps = {}): CommandHandler {
  return async () => {
    const io = deps.io ?? defaultIo;
    try {
      const record = await admitWorker({
        stateRoot: deps.stateRoot ?? "state",
        tirion: (deps.tirion ?? (() => resolveTirionCommand()))(),
        runner: (deps.runner ?? (() => omegaCliAdmissionRunner(resolveOmegaCommand())))(),
      });
      io.out(`Tirion code-worker admission: ${record.status} (omega exit ${record.exitCode}, kit ${record.kitPath})\n`);
      if (record.status !== "passed" && record.detail !== undefined) io.err(`${record.detail}\n`);
      return record.status === "passed" ? 0 : 1;
    } catch (error) {
      io.err(`sternway admit: ${(error as Error).message}\n`);
      return 1;
    }
  };
}

export interface NightCommandDeps {
  stateRoot?: string;
  runsRoot?: string;
  /** Defaults to loadCrewSetup(process.env). */
  setup?: (stateRoot: string) => Promise<CrewSetup>;
  /** Extra night/once dependencies (clock, signals, lock check) for tests. */
  night?: Partial<Omit<NightDeps, "stateRoot" | "runsRoot" | "crew">>;
  io?: CliIo;
}

/** `sternway night` and `sternway once`: build the crew from the environment, then run the loop or the one fix. */
export function createNightHandler(deps: NightCommandDeps = {}): CommandHandler {
  return async (command) => {
    const io = deps.io ?? defaultIo;
    const stateRoot = deps.stateRoot ?? "state";
    try {
      const setup = await (deps.setup ?? ((root) => loadCrewSetup(process.env, root)))(stateRoot);
      const nightDeps: NightDeps = { err: io.err, ...deps.night, stateRoot, runsRoot: deps.runsRoot ?? "runs", crew: createNightCrew(setup) };
      const { schedule, lines } = setup.config;
      if (command.kind === "once") {
        return await runOnce({ pr: command.pr, lines, ...(command.line === undefined ? {} : { line: command.line }) }, nightDeps);
      }
      if (command.kind !== "night") throw new Error(`not a night command: ${command.kind}`);
      const options = {
        passEveryMin: command.every ?? schedule.passEveryMin,
        nightHours: command.hours ?? schedule.nightHours,
        maxCellsPerPass: schedule.maxCellsPerPass,
        lines,
      };
      await runNight(options, nightDeps);
      return 0;
    } catch (error) {
      io.err(`sternway ${command.kind}: ${(error as Error).message}\n`);
      return 1;
    }
  };
}

/**
 * `sternway report [--night YYYY-MM-DD]`: rebuilds the morning report of a night (default: the one in state/night.json)
 * through the same end-of-night hook. Line health is read only when that night has none yet, and the comment is keyed
 * by the night id, so a rerun never posts a second one.
 */
export function createReportHandler(deps: NightCommandDeps = {}): CommandHandler {
  return async (command) => {
    const io = deps.io ?? defaultIo;
    const stateRoot = deps.stateRoot ?? "state";
    try {
      if (command.kind !== "report") throw new Error(`not a report command: ${command.kind}`);
      const night = command.night ?? (await loadNightState(stateRoot))?.night;
      if (night === undefined) throw new Error("no night to report (state/night.json is missing); pass --night YYYY-MM-DD");
      const runLog = new RunLog(deps.runsRoot ?? "runs", { night });
      if (!existsSync(runLog.jsonlPath)) throw new Error(`no run log for the night ${night} (${runLog.jsonlPath})`);
      const setup = await (deps.setup ?? ((root) => loadCrewSetup(process.env, root)))(stateRoot);
      const purser = createNightCrew(setup).purser;
      if (purser === undefined) throw new Error("no Purser in this crew");
      const out = await purser({ pass: 0, runLog, shouldStop: () => false }, { lineHealth: "if-missing" });
      io.out(`morning report for ${night}: ${out.reportPath}${out.commentUrl === undefined ? "" : " (comment " + out.commentUrl + ")"}\n`);
      return 0;
    } catch (error) {
      io.err(`sternway report: ${(error as Error).message}\n`);
      return 1;
    }
  };
}

/** True when this module is the process entry point (not when imported by tests). */
export function isEntryPoint(moduleUrl: string, scriptPath: string | undefined): boolean {
  if (scriptPath === undefined) {
    return false;
  }
  return moduleUrl === pathToFileURL(realpathSync(scriptPath)).href;
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  const nightHandler = createNightHandler();
  process.exitCode = await main(process.argv.slice(2), { admit: createAdmitHandler(), night: nightHandler, once: nightHandler, report: createReportHandler() });
}
