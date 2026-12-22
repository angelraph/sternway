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
  /** The cherry-pick is empty: the fix's change is already on the line, yet its test fails there. */
  | "PICK_EMPTY"
  /** The branch head has the same tree as the line's base: the line already handles the bug, nothing to push. */
  | "NO_CHANGE"
  /** Tirion is not admitted as an Omega code worker (`sternway admit` has not passed). */
  | "WORKER_NOT_ADMITTED"
  /** Tirion kept failing (exit 1 twice, exit 75 past its retries, a usage error, or no resolved commit). */
  | "TIRION_FAILED";

/** One open SonarQube issue as the verify record keeps it. */
export interface SonarIssueRecord {
  key: string;
  rule: string;
  severity?: string;
  /** The Sonar component (`<projectKey>:<path>`). */
  component: string;
  /** The repository path of the component and the line, when Sonar gives one. */
  file: string;
  line?: number;
  message: string;
}

export interface SonarGate {
  status: "OK" | "ERROR";
  /** The failed conditions only. */
  conditions: unknown[];
  analysedSha: string;
  /** Which analysis the gate was read for. */
  target?: { pullRequest: string } | { branch: string };
  /** Unresolved issues on that target. */
  issues?: SonarIssueRecord[];
}

export type TestVerdict = "red_to_green" | "still_red" | "broke_suite";

/** A failed test or suite run, as the Wright's retry task shows it. */
export interface TestFailure {
  verdict: Exclude<TestVerdict, "red_to_green">;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  outputTail: string[];
}

/**
 * The Assayer's result for one branch head. Each optional field is written to the checkpoint when its
 * sub-step finishes, so a resumed verify of the same head skips it.
 */
export interface VerifyRecord {
  headSha: string;
  redBefore: boolean;
  greenAfter: boolean;
  suitePassed: boolean;
  tests?: TestVerdict;
  /** Set once the suite has run on this head. */
  suite?: "passed" | "failed";
  /** The failing output behind still_red or broke_suite. */
  failure?: TestFailure;
  /** runs/<night>/evidence/<cellId>/verify.json */
  evidencePath?: string;
  /** The branch is on the remote at headSha. */
  pushed?: boolean;
  sonar?: SonarGate;
}

/** Omega delegated-work record ids for one cell, each stored as soon as Omega returns it. */
export interface OmegaReceipts {
  patchRecordId?: string;
  sessionRecordId?: string;
  reviewRecordId?: string;
  /** Omega's integration receipt for the patch; not a GitHub merge. */
  mergeRecordId?: string;
  restRecordId?: string;
  /** `patch-release-gate --check`: passed only on exit 0. A failure is recorded, never retried in a loop. */
  gate?: { status: "passed" | "failed"; recordId?: string; reasons: string[] };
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
  /**
   * commitSha: the resolved commit (carries the `Sternway-Cell: <cellId>` trailer). subagentSessionId: the Omega
   * subagent session of the last Tirion run (state/subagents.json), which the Registrar's receipts cite.
   */
  wright?: { sessionId?: string; attempts: number; costUsd?: number; exitCode?: number; commitSha?: string; subagentSessionId?: string };
  verify?: VerifyRecord;
  /** early: the Assayer opened this draft PR to read the gate on it; the Registrar still updates its body once. */
  pr?: { number: number; url: string; draft: true; early?: true };
  /** The Registrar's Omega delegated-work receipts and the patch release gate. */
  omega?: OmegaReceipts;
  refusal?: { code: RefusalCode; detail: string };
  /** BackportBench replay cells only: the local result branch sternway/bench-<id>. Night cells work on sternway/<cellId>. */
  branch?: string;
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
  /** A crash marker (an uncaught error ended the process); `sternway verify` expects a process.resumed after it. */
  | "process.crashed"
  | "pass.started"
  | "pass.heartbeat"
  | "pass.finished"
  | "pass.late"
  | "pass.error"
  | "cell.error"
  | "process.stopping"
  | "lock.takeover"
  | "admission.missing"
  | "night.end"
  /** End of night: one per line, the SonarQube gate of the line branch (or "unknown" with the reason). */
  | "line.health"
  | "purser.model"
  | "purser.comment"
  | "purser.written"
  | "purser.error"
  /** BackportBench: one case started or finished; the bench run finished (headline in data). */
  | "bench.case"
  | "bench.finished"
  /** tests.setup in one checkout: duration, cached or not, and the output tail when it failed. */
  | "test.setup"
  /** `sternway audit`: the plan, one (fix x line) decision, the cells handed to the night queue, the end. */
  | "audit.start"
  | "audit.pair"
  | "audit.queued"
  | "audit.end";

/** One line of runs/<night>/night.jsonl. */
export interface NightLogLine {
  ts: string;
  night: string;
  pass: number;
  cell?: CellId;
  agent?: AgentName;
  step?: string;
  event: SystemEvent | `step.${string}` | "harbormaster.scan" | "tracer.probe" | "pilot.pick" | "pilot.refuse" | "assayer.wait" | "pr.opened" | "herald.written" | "herald.skipped";
  data?: Record<string, unknown>;
}
