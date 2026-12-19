// Shared data model (SPEC section 6).

export type LineName = string;
export type CellId = `sw-${number}-${string}`;

export interface Fix {
  pr: number;
  mergeSha: string;
  title: string;
  body: string;
  labels: string[];
  files: string[];
  testFiles: string[];
  additions: number;
  deletions: number;
  mergedAt: string;
}

export interface TraceOrigin {
  sha: string;
  pr?: number;
  title?: string;
  introducedIn?: string;
}

export interface TraceRange {
  line: LineName;
  introduced: string;
  fixed: string;
  confirmed: boolean;
}

export interface Trace {
  pr: number;
  good?: string;
  bad?: string;
  probes: number;
  skips: number;
  origin: TraceOrigin | "unknown";
  reason?: string;
  ranges: TraceRange[];
}

export type Exposure = "affected" | "not_affected" | "unknown";
export type CellStatus = "queued" | "running" | "backported" | "not_affected" | "refused" | "needs_human";
export type ConflictClass = "mechanical" | "semantic" | "refuse";

export type RefusalCode =
  | "NOT_AFFECTED"
  | "EXPOSURE_UNKNOWN"
  | "FEATURE_ABSENT"
  | "SECURITY_SENSITIVE"
  | "GATE_FAILED_TWICE"
  | "DIFF_OVER_BUDGET"
  | "TIRION_TIMEOUT"
  | "SUITE_BROKEN"
  | "NO_TEST_IN_FIX"
  /** Tirion is not admitted as an Omega code worker (`sternway admit` has not passed). */
  | "WORKER_NOT_ADMITTED"
  /** Tirion kept failing (exit 1 twice, exit 75 past its retries, a usage error, or no resolved commit). */
  | "TIRION_FAILED";

export interface SonarGate {
  status: "OK" | "ERROR";
  conditions: unknown[];
  analysedSha: string;
}

export interface Cell {
  id: CellId;
  fix: Fix;
  line: LineName;
  baseSha: string;
  status: CellStatus;
  exposure?: Exposure;
  /** sha: the picked commit (clean). reason: why the conflict got its class (conflict). */
  pick?: { result: "clean" | "conflict"; sha?: string; conflictClass?: ConflictClass; reason?: string; files?: string[] };
  /** commitSha: the resolved commit (carries the `Sternway-Cell: <cellId>` trailer). */
  wright?: { sessionId?: string; attempts: number; costUsd?: number; exitCode?: number; commitSha?: string };
  verify?: { redBefore: boolean; greenAfter: boolean; suitePassed: boolean; headSha: string; sonar?: SonarGate };
  pr?: { number: number; url: string; draft: true };
  refusal?: { code: RefusalCode; detail: string };
  evidenceDir: string;
  updatedAt: string;
}

export type AgentName =
  | "Harbormaster"
  | "Tracer"
  | "Surveyor"
  | "Pilot"
  | "Wright"
  | "Assayer"
  | "Registrar"
  | "Herald"
  | "Purser";

export type SystemEvent =
  | "night.start"
  | "process.started"
  | "process.resumed"
  | "pass.started"
  | "pass.heartbeat"
  | "pass.finished"
  | "night.end";

/** One line of runs/<night>/night.jsonl. */
export interface NightLogLine {
  ts: string;
  night: string;
  pass: number;
  cell?: CellId;
  agent?: AgentName;
  step?: string;
  event: SystemEvent | `step.${string}` | "harbormaster.scan" | "tracer.probe" | "pilot.pick" | "pilot.refuse";
  data?: Record<string, unknown>;
}
