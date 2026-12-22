#!/usr/bin/env node
// sternway night | once --pr N [--line L] | bench | report | admit | audit | verify
import { existsSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { resolveTirionCommand, type TirionCommand } from "./adapters/tirion.js";
import { createAuditHandler } from "./audit/command.js";
import { createBenchHandler } from "./bench/command.js";
import { COMMAND_HELP, USAGE, isHelpTopic, type HelpTopic } from "./cli-help.js";
import { admitWorker, omegaCliAdmissionRunner, resolveOmegaCommand, type AdmissionRunner } from "./crew/admission.js";
import type { LineName } from "./types.js";
import { RunLog } from "./durability/runlog.js";
import { rebuildNight } from "./report/rebuild.js";
import { createVerifyHandler } from "./verify/command.js";
import { createDryRunHandler } from "./workflow/dry-run.js";
import { loadNightState, runNight, runOnce, type NightDeps } from "./workflow/night.js";
import { createNightCrew, loadCrewSetup, loadReportSetup, type CrewSetup, type ReportSetup } from "./workflow/night-crew.js";

export type BenchCommand =
  | { kind: "bench"; action: "run"; split: "report" | "dev" | "all"; only?: string }
  | { kind: "bench"; action: "trace"; only?: string }
  | { kind: "bench"; action: "pick"; repo: string; line: LineName; source: LineName; hand: number; bot: number; none: number; dev: number; force: boolean }
  | { kind: "bench"; action: "pick-advisories"; repo: string; packageName?: string; source: LineName; controls: number; force: boolean };

export type Command =
  | { kind: "night"; hours?: number; every?: number }
  /** dryRun: no push, PR, comment or Omega receipt; state: the dry run's state folder (default: a temp folder). */
  | { kind: "once"; pr: number; line?: LineName; dryRun?: true; state?: string }
  | BenchCommand
  | { kind: "report"; night?: string }
  | { kind: "admit" }
  /** since: a ref or an ISO date; lines, limit, only narrow the audit; queue: hand affected pairs to the night. */
  | { kind: "audit"; since?: string; lines?: LineName[]; limit?: number; only?: number; queue?: true }
  /** dir: the night folder (default: the newest runs/<date>/ with a night.jsonl). */
  | { kind: "verify"; dir?: string; json?: true }
  | { kind: "help"; topic?: HelpTopic };

export type CommandKind = Command["kind"];

export { COMMAND_HELP, USAGE, type HelpTopic } from "./cli-help.js";

export class UsageError extends Error {
  override readonly name = "UsageError";
}

const NO_ARG_COMMANDS = new Set<CommandKind>(["admit"]);
const REPO_ARG_PATTERN = /^[\w.-]+\/[\w.-]+$/;
const CASE_ID_ARG_PATTERN = /^[a-z0-9][a-z0-9.-]*$/;
const LINE_ARG_PATTERN = /^[\w.]+$/;
const SPLITS = new Set(["report", "dev", "all"]);
const NIGHT_ID_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const HELP_FLAGS = new Set(["help", "--help", "-h"]);
const COMMAND_HELP_FLAGS = new Set(["--help", "-h"]);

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
  const values = benchParse("once", args, { pr: { type: "string" }, line: { type: "string" }, "dry-run": { type: "boolean" }, state: { type: "string" } });
  const pr = parsePr(stringFlag(values, "pr"));
  const line = stringFlag(values, "line");
  const state = stringFlag(values, "state");
  const dryRun = values["dry-run"] === true;
  if (line?.trim() === "") throw new UsageError("once: --line must not be empty");
  if (state !== undefined && !dryRun) throw new UsageError("once: --state is only for --dry-run");
  if (state?.trim() === "") throw new UsageError("once: --state must not be empty");
  return {
    kind: "once",
    pr,
    ...(line === undefined ? {} : { line }),
    ...(dryRun ? { dryRun: true as const } : {}),
    ...(state === undefined ? {} : { state }),
  };
}

function benchParse(command: string, args: string[], options: Record<string, { type: "string" | "boolean" }>) {
  try {
    return parseArgs({ args, options, strict: true, allowPositionals: false }).values as Record<string, string | boolean | undefined>;
  } catch (error) {
    throw new UsageError(`${command}: ${(error as Error).message}`);
  }
}

function stringFlag(values: Record<string, string | boolean | undefined>, name: string): string | undefined {
  const value = values[name];
  return typeof value === "string" ? value : undefined;
}

function checked(command: string, flag: string, raw: string | undefined, pattern: RegExp, what: string): string | undefined {
  if (raw !== undefined && !pattern.test(raw)) throw new UsageError(`${command}: ${flag} must be ${what}, got "${raw}"`);
  return raw;
}

function requiredFlag(command: string, flag: string, raw: string | undefined): string {
  if (raw === undefined) throw new UsageError(`${command}: ${flag} is required`);
  return raw;
}

function parseCount(command: string, flag: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new UsageError(`${command}: ${flag} must be a whole number, got "${raw}"`);
  return Number(raw);
}

function parseBenchRun(args: string[]): Command {
  const values = benchParse("bench", args, { split: { type: "string" }, only: { type: "string" } });
  const split = stringFlag(values, "split") ?? "report";
  if (!SPLITS.has(split)) throw new UsageError(`bench: --split must be report, dev or all, got "${split}"`);
  const only = checked("bench", "--only", stringFlag(values, "only"), CASE_ID_ARG_PATTERN, "a case id");
  return { kind: "bench", action: "run", split: split as "report" | "dev" | "all", ...(only === undefined ? {} : { only }) };
}

function parseBenchTrace(args: string[]): Command {
  const values = benchParse("bench trace", args, { only: { type: "string" } });
  const only = checked("bench trace", "--only", stringFlag(values, "only"), CASE_ID_ARG_PATTERN, "a case id");
  return { kind: "bench", action: "trace", ...(only === undefined ? {} : { only }) };
}

function parseBenchPick(args: string[]): Command {
  const name = "bench pick";
  const counts = { hand: { type: "string" }, bot: { type: "string" }, none: { type: "string" }, dev: { type: "string" } } as const;
  const values = benchParse(name, args, { repo: { type: "string" }, line: { type: "string" }, source: { type: "string" }, force: { type: "boolean" }, ...counts });
  const repo = requiredFlag(name, "--repo", checked(name, "--repo", stringFlag(values, "repo"), REPO_ARG_PATTERN, "owner/name"));
  const line = requiredFlag(name, "--line", checked(name, "--line", stringFlag(values, "line"), LINE_ARG_PATTERN, "a line name"));
  const source = checked(name, "--source", stringFlag(values, "source"), LINE_ARG_PATTERN, "a branch name") ?? "main";
  return {
    kind: "bench",
    action: "pick",
    repo,
    line,
    source,
    hand: parseCount(name, "--hand", stringFlag(values, "hand"), 15),
    bot: parseCount(name, "--bot", stringFlag(values, "bot"), 5),
    none: parseCount(name, "--none", stringFlag(values, "none"), 5),
    dev: parseCount(name, "--dev", stringFlag(values, "dev"), 5),
    force: values.force === true,
  };
}

function parseBenchPickAdvisories(args: string[]): Command {
  const name = "bench pick-advisories";
  const values = benchParse(name, args, { repo: { type: "string" }, package: { type: "string" }, source: { type: "string" }, controls: { type: "string" }, force: { type: "boolean" } });
  const repo = requiredFlag(name, "--repo", checked(name, "--repo", stringFlag(values, "repo"), REPO_ARG_PATTERN, "owner/name"));
  const packageName = stringFlag(values, "package");
  if (packageName?.trim() === "") throw new UsageError(`${name}: --package must not be empty`);
  return {
    kind: "bench",
    action: "pick-advisories",
    repo,
    ...(packageName === undefined ? {} : { packageName }),
    source: checked(name, "--source", stringFlag(values, "source"), LINE_ARG_PATTERN, "a branch name") ?? "main",
    controls: parseCount(name, "--controls", stringFlag(values, "controls"), 5),
    force: values.force === true,
  };
}

const BENCH_SUBCOMMANDS = new Map<string, (args: string[]) => Command>([
  ["trace", parseBenchTrace],
  ["pick", parseBenchPick],
  ["pick-advisories", parseBenchPickAdvisories],
]);

function parseBench(args: string[]): Command {
  const [first, ...rest] = args;
  const sub = first === undefined ? undefined : BENCH_SUBCOMMANDS.get(first);
  return sub === undefined ? parseBenchRun(args) : sub(rest);
}

function parseReport(args: string[]): Command {
  const { values } = strictParse("report", args, { night: { type: "string" } });
  if (values.night === undefined) return { kind: "report" };
  if (!NIGHT_ID_PATTERN.test(values.night) || Number.isNaN(Date.parse(values.night))) {
    throw new UsageError(`report: --night must be a date YYYY-MM-DD, got "${values.night}"`);
  }
  return { kind: "report", night: values.night };
}

function parseLines(raw: string | undefined): LineName[] | undefined {
  if (raw === undefined) return undefined;
  const lines = raw.split(",").map((line) => line.trim());
  const bad = lines.find((line) => !LINE_ARG_PATTERN.test(line));
  if (bad !== undefined) throw new UsageError(`audit: --lines must be line names separated by commas, got "${raw}"`);
  return [...new Set(lines)];
}

function parsePositiveInt(command: string, flag: string, raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(raw)) throw new UsageError(`${command}: ${flag} must be a positive integer, got "${raw}"`);
  return Number(raw);
}

function parseAudit(args: string[]): Command {
  const values = benchParse("audit", args, { since: { type: "string" }, lines: { type: "string" }, limit: { type: "string" }, only: { type: "string" }, queue: { type: "boolean" } });
  const since = stringFlag(values, "since");
  if (since?.trim() === "") throw new UsageError("audit: --since must not be empty");
  const lines = parseLines(stringFlag(values, "lines"));
  const limit = parsePositiveInt("audit", "--limit", stringFlag(values, "limit"));
  const only = parsePositiveInt("audit", "--only", stringFlag(values, "only"));
  return {
    kind: "audit",
    ...(since === undefined ? {} : { since }),
    ...(lines === undefined ? {} : { lines }),
    ...(limit === undefined ? {} : { limit }),
    ...(only === undefined ? {} : { only }),
    ...(values.queue === true ? { queue: true as const } : {}),
  };
}

function parseVerify(args: string[]): Command {
  let parsed;
  try {
    parsed = parseArgs({ args, options: { json: { type: "boolean" } }, strict: true, allowPositionals: true });
  } catch (error) {
    throw new UsageError(`verify: ${(error as Error).message}`);
  }
  const [dir, ...extra] = parsed.positionals;
  if (extra.length > 0) throw new UsageError(`verify: one night folder at most, got ${parsed.positionals.length}`);
  if (dir?.trim() === "") throw new UsageError("verify: the night folder must not be empty");
  return { kind: "verify", ...(dir === undefined ? {} : { dir }), ...(parsed.values.json === true ? { json: true as const } : {}) };
}

const ARG_COMMANDS = new Map<string, (args: string[]) => Command>([
  ["once", parseOnce],
  ["night", parseNight],
  ["report", parseReport],
  ["bench", parseBench],
  ["audit", parseAudit],
  ["verify", parseVerify],
]);

/** `help`, `help night`, `help bench pick`: the general usage or one command's. */
function parseHelp(rest: readonly string[]): Command {
  if (rest.length === 0) return { kind: "help" };
  const topic = rest.join(" ");
  if (!isHelpTopic(topic)) throw new UsageError(`help: no command "${topic}"`);
  return { kind: "help", topic };
}

/** The help topic of `<command> ... --help`: a bench subcommand when one is named, else the command. */
function commandHelpTopic(name: string, rest: readonly string[]): HelpTopic | undefined {
  if (!rest.some((arg) => COMMAND_HELP_FLAGS.has(arg))) return undefined;
  const [first] = rest;
  const topic = name === "bench" && first !== undefined && BENCH_SUBCOMMANDS.has(first) ? `bench ${first}` : name;
  return isHelpTopic(topic) ? topic : undefined;
}

/** Parses CLI arguments (without the node and script paths) into a command. */
export function parseCommand(argv: readonly string[]): Command {
  const [name, ...rest] = argv;
  if (name === undefined || HELP_FLAGS.has(name)) {
    return name === "help" ? parseHelp(rest) : { kind: "help" };
  }
  const topic = commandHelpTopic(name, rest);
  if (topic !== undefined) {
    return { kind: "help", topic };
  }
  const parse = ARG_COMMANDS.get(name);
  if (parse !== undefined) {
    return parse(rest);
  }
  if (NO_ARG_COMMANDS.has(name as CommandKind)) {
    strictParse(name, rest, {});
    return { kind: "admit" };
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
    io.out(command.topic === undefined ? USAGE : COMMAND_HELP[command.topic]);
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
  /** What `report` reads (config and repo); defaults to `setup`, else loadReportSetup. */
  reportSetup?: (stateRoot: string) => Promise<ReportSetup>;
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
 * `sternway report [--night YYYY-MM-DD]`: rebuilds the advisories and the morning report of a night (default: the one in
 * state/night.json) from its log and the saved state. No model call, no GitHub call, no comment, no SonarQube read, and
 * night.jsonl and night-shift.log are not touched.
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
      const setup = await (deps.reportSetup ?? deps.setup ?? loadReportSetup)(stateRoot);
      const out = await rebuildNight({ night, runsRoot: deps.runsRoot ?? "runs", stateRoot, config: setup.config, repo: setup.repoRef });
      io.out(`morning report for ${night}: ${out.reportPath}\n`);
      if (out.advisories.skipped.length > 0) io.err(`advisories not rebuilt (no finished trace or cell in the state): ${out.advisories.skipped.map((pr) => "#" + String(pr)).join(", ")}\n`);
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

/** `once` runs for real through `night`'s handler, or as a dry run (`--dry-run`) through its own. */
export function createOnceHandler(real: CommandHandler, dryRun: CommandHandler): CommandHandler {
  return (command) => (command.kind === "once" && command.dryRun === true ? dryRun(command) : real(command));
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  const nightHandler = createNightHandler();
  process.exitCode = await main(process.argv.slice(2), {
    admit: createAdmitHandler(),
    night: nightHandler,
    once: createOnceHandler(nightHandler, createDryRunHandler({ io: defaultIo })),
    report: createReportHandler(),
    bench: createBenchHandler({ io: defaultIo }),
    audit: createAuditHandler({ io: defaultIo }),
    verify: createVerifyHandler({ io: defaultIo }),
  });
}
