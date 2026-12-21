// A night log for `sternway verify`: one cell runs through the backport-cell workflow, is killed mid-resolve, resumes at
// resolve in the same Tirion session, gets its SonarQube gate OK and one draft PR, then heartbeats until 6 h 35 m.
// Each option breaks exactly one claim, so every check can be shown to fail on its own targeted fixture.
import type { NightLogLine } from "../../src/types.js";

export const NIGHT = "2026-12-20";
export const CELL = "sw-101-4.x";
const START = Date.parse("2026-12-20T22:00:00.000Z");
const WORKFLOW = { workflow: "backport-cell" };

export interface NightOptions {
  /** Minutes from the first to the last event (default 395 = 6 h 35 m). */
  endMin?: number;
  /** The step process.resumed names (default: resolve, the step in flight). */
  resumeStep?: string;
  /** Log a second PR number for the cell. */
  secondPr?: boolean;
  /** Mark the PR ready before the gate OK. */
  readyBeforeGate?: boolean;
  /** Leave out the heartbeats (a gap of several hours). */
  noHeartbeats?: boolean;
  /** The session id of the Wright's attempt after the resume (default: the same one). */
  resumedSession?: string;
}

function at(min: number): string {
  return new Date(START + min * 60_000).toISOString();
}

function line(min: number, event: string, rest: Partial<NightLogLine> = {}): NightLogLine {
  return { ts: at(min), night: NIGHT, pass: 1, event: event as NightLogLine["event"], ...rest };
}

function step(min: number, name: string, phase: "start" | "done", data: Record<string, unknown> = {}): NightLogLine {
  return line(min, `step.${phase}`, { cell: CELL, step: name, data: { ...WORKFLOW, ...data } });
}

export function nightEvents(options: NightOptions = {}): NightLogLine[] {
  const endMin = options.endMin ?? 395;
  const events: NightLogLine[] = [
    line(0, "process.started", { pass: 0, data: { pid: 11, command: "night" } }),
    line(0, "night.start", { pass: 0, data: { passEveryMin: 20, nightHours: 7 } }),
    line(1, "pass.started"),
    step(2, "prepare", "start"),
    step(3, "prepare", "done", { next: "continue" }),
    step(4, "expose", "start"),
    step(5, "expose", "done", { next: "continue" }),
    step(6, "pick", "start"),
    step(7, "pick", "done", { next: "continue" }),
    step(8, "resolve", "start"),
    line(10, "step.attempt", { cell: CELL, agent: "Wright", step: "resolve", data: { attempt: 1, sessionId: "ses-1" } }),
    // killed here: the next process.started comes without night.end or process.stopping
    line(30, "process.started", { pass: 2, data: { pid: 12, command: "night" } }),
    line(31, "process.resumed", { pass: 2, cell: CELL, data: { cell: CELL, fromStep: options.resumeStep ?? "resolve" } }),
    step(31, "resolve", "start"),
    line(35, "step.attempt", { cell: CELL, agent: "Wright", step: "resolve", data: { attempt: 2, sessionId: options.resumedSession ?? "ses-1" } }),
    step(36, "resolve", "done", { next: "continue" }),
    step(37, "verify", "start"),
  ];
  if (options.readyBeforeGate === true) events.push(line(38, "step.ready", { cell: CELL, agent: "Registrar", data: { number: 501 } }));
  events.push(
    line(39, "step.gate", { cell: CELL, agent: "Assayer", step: "verify", data: { status: "OK" } }),
    step(40, "verify", "done", { next: "continue" }),
    step(41, "register", "start"),
    line(42, "step.pr", { cell: CELL, agent: "Registrar", step: "register", data: { number: 501, draft: true } }),
  );
  if (options.secondPr === true) events.push(line(43, "step.pr", { cell: CELL, agent: "Registrar", step: "register", data: { number: 502, draft: true } }));
  events.push(step(44, "register", "done", { next: "end", outcome: "registered" }));
  if (options.noHeartbeats !== true) {
    for (let min = 60; min < endMin; min += 20) events.push(line(min, "pass.heartbeat", { data: { cellsRun: 0 } }));
  }
  events.push(line(endMin, "night.end", { data: { passes: 20 } }));
  return events;
}

export function toJsonl(events: readonly NightLogLine[]): string {
  return events.map((event) => JSON.stringify(event)).join("\n") + "\n";
}
