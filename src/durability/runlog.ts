// Runs logger (SPEC section 6): runs/<night>/night.jsonl plus a human-readable night-shift.log.
import { join } from "node:path";
import type { AgentName, CellId, NightLogLine } from "../types.js";
import { appendLineDurable } from "./fsutil.js";

/** Asia/Kolkata is UTC+05:30 all year (no daylight saving). */
const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
const IST_OFFSET_LABEL = "+05:30";
/** A night that starts in the evening owns every timestamp until this IST hour the next day. */
const NIGHT_ROLLOVER_HOUR_IST = 12;

/** The night a timestamp belongs to: the IST date on which that night began (YYYY-MM-DD). */
export function nightOf(at: Date): string {
  const shifted = new Date(at.getTime() + IST_OFFSET_MS - NIGHT_ROLLOVER_HOUR_IST * 3_600_000);
  return shifted.toISOString().slice(0, 10);
}

/** ISO 8601 in IST with an explicit offset, e.g. 2026-12-22T03:12:07.118+05:30. */
export function formatIst(at: Date): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().replace("Z", IST_OFFSET_LABEL);
}

export interface RunLogEvent {
  event: NightLogLine["event"];
  pass: number;
  cell?: CellId;
  agent?: AgentName;
  step?: string;
  data?: Record<string, unknown>;
}

export interface RunLogOptions {
  /** Override the night folder; defaults to nightOf(now()) when the logger is created. */
  night?: string;
  now?: () => Date;
  /**
   * The log's file name stem: "night" (default) writes night.jsonl and night-shift.log; any other stem, e.g. "audit",
   * writes <stem>.jsonl and <stem>.log in the same event format.
   */
  stem?: string;
}

function humanLine(line: NightLogLine, at: Date): string {
  const parts = [line.cell, line.step, line.event].filter((part) => part !== undefined);
  if (line.data !== undefined) parts.push(JSON.stringify(line.data));
  return `${formatIst(at)}  ${line.agent ?? "system"}  ${parts.join(" ")}`;
}

/**
 * Writes each event to runs/<night>/night.jsonl and mirrors it to runs/<night>/night-shift.log.
 * The night is fixed when the logger is created, so a run that crosses midnight stays in one folder.
 */
export class RunLog {
  readonly night: string;
  readonly dir: string;
  private readonly now: () => Date;
  private readonly stem: string;

  constructor(runsRoot: string, options: RunLogOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.night = options.night ?? nightOf(this.now());
    this.dir = join(runsRoot, this.night);
    this.stem = options.stem ?? "night";
  }

  get jsonlPath(): string {
    return join(this.dir, `${this.stem}.jsonl`);
  }

  get humanPath(): string {
    return join(this.dir, this.stem === "night" ? "night-shift.log" : `${this.stem}.log`);
  }

  async log(event: RunLogEvent): Promise<NightLogLine> {
    const at = this.now();
    const line: NightLogLine = { ts: at.toISOString(), night: this.night, ...event };
    await appendLineDurable(this.jsonlPath, JSON.stringify(line));
    await appendLineDurable(this.humanPath, humanLine(line, at));
    return line;
  }

  processStarted(pass: number, data?: Record<string, unknown>): Promise<NightLogLine> {
    return this.system("process.started", pass, data);
  }

  processResumed(pass: number, resume: { cell: CellId; fromStep: string }): Promise<NightLogLine> {
    return this.log({ event: "process.resumed", pass, cell: resume.cell, data: { ...resume } });
  }

  passStarted(pass: number, data?: Record<string, unknown>): Promise<NightLogLine> {
    return this.system("pass.started", pass, data);
  }

  passHeartbeat(pass: number, data?: Record<string, unknown>): Promise<NightLogLine> {
    return this.system("pass.heartbeat", pass, data);
  }

  passFinished(pass: number, data?: Record<string, unknown>): Promise<NightLogLine> {
    return this.system("pass.finished", pass, data);
  }

  private system(event: NightLogLine["event"], pass: number, data: Record<string, unknown> | undefined) {
    return this.log(data === undefined ? { event, pass } : { event, pass, data });
  }
}
