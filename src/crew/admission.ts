// Tirion admitted once as an Omega code worker (SPEC section 4; cookbook 53):
// `omega delegated-work code-worker-admit <manifest> --task-file <trial>`; Wright runs only while the kit status is "passed".
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { createOmegaDelegatedWorkerAdapterManifest, delegatedWorkerAdapterManifestToJson, type JsonObject } from "@future-agi/omega-core";
import { tirionEnvNames, TIRION_SETTINGS_ENV, type TirionCommand } from "../adapters/tirion.js";
import { DEFAULT_TIRION_PASS_ENV, FORBIDDEN_TIRION_ENV } from "../config.js";
import { isMissingFile, writeFileAtomic } from "../durability/fsutil.js";

// ---------------------------------------------------------------- the manifest

export const WORKER_ADAPTER_ID = "sternway-wright-tirion";
/** Fixed so that regenerating the manifest is deterministic (same fingerprint, no diff). */
export const WORKER_MANIFEST_CREATED_AT = "2026-12-19T00:00:00.000Z";
/** The evidence an Omega code-worker kit requires (as `@omega/code-worker-adapter` adds it). */
export const CODE_WORKER_REQUIRED_EVIDENCE = [
  "omega-delegated-work-session/v0",
  "omega-delegated-worker-supervisor-pool/v0",
  "omega-delegated-worker-supervisor-pool-eval/v0",
] as const;
export const CODE_WORKER_ADAPTER_KIT_PROTOCOL = "omega-code-worker-adapter-kit/v0";
const DEFAULT_TIMEOUT_SEC = 900;
const KILL_GRACE_SEC = 60;

/** The command a committed manifest names: portable, so it is the bare name; admission uses an absolute path. */
export const PORTABLE_TIRION: TirionCommand = { command: "tirion", args: [] };

/**
 * The Omega code-worker adapter manifest for the tirion CLI (implementer, code_edit). Built with omega-core's
 * createOmegaDelegatedWorkerAdapterManifest plus the code-worker defaults of `createOmegaCodeWorkerAdapterManifest`,
 * which only ships in the `@omega/code-worker-adapter` package (bundled into the Omega CLI, not on npm under @future-agi).
 */
export function buildWorkerManifest(tirion: TirionCommand = PORTABLE_TIRION, timeoutSec = DEFAULT_TIMEOUT_SEC): JsonObject {
  const manifest = createOmegaDelegatedWorkerAdapterManifest({
    adapterId: WORKER_ADAPTER_ID,
    name: "Tirion (Sternway Wright)",
    createdAt: WORKER_MANIFEST_CREATED_AT,
    runtimeKind: "code_worker",
    mode: "single_command",
    command: tirion.command,
    args: [...tirion.args, "--mode", "build", "--format", "result-json", "--prompt-permission-mode", "fail-on-ask", "--timeout", String(timeoutSec)],
    taskDelivery: "args",
    taskArgFlag: "--prompt",
    subagentRuntime: "code-agent",
    timeoutMs: (timeoutSec + KILL_GRACE_SEC) * 1000,
    roles: ["implementer"],
    capabilityRefs: ["code_edit"],
    envVarRefs: [...TIRION_SETTINGS_ENV],
    secretRefs: [...DEFAULT_TIRION_PASS_ENV],
    supportsStreaming: false,
    supportsResume: true,
    supportsReview: false,
    evidenceContract: {
      transcriptPolicy: "redacted_replay_ref",
      releaseGate: "delegated_work_ready",
      expectedEvidence: [...CODE_WORKER_REQUIRED_EVIDENCE],
    },
    metadata: {
      adapterKitProtocol: CODE_WORKER_ADAPTER_KIT_PROTOCOL,
      generator: "sternway src/crew/admission.ts buildWorkerManifest",
    },
  });
  return delegatedWorkerAdapterManifestToJson(manifest);
}

export function manifestText(manifest: JsonObject): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Regenerates the committed worker.manifest.json (portable command). */
export async function writeWorkerManifest(path = "worker.manifest.json"): Promise<void> {
  await writeFile(path, manifestText(buildWorkerManifest()));
}

// ---------------------------------------------------------------- admission

export interface AdmissionRequest {
  /** The manifest with the absolute tirion path. */
  manifestPath: string;
  taskFile: string;
  /** Where Tirion runs the trial. */
  cwd: string;
  /** Env names Omega passes into the worker. */
  passEnv: string[];
  /** Folder for Omega's stores (adapters, mailboxes, delegated work, subagent sessions). */
  storeDir: string;
  kitPath: string;
}

export interface AdmissionRun {
  exitCode: number;
  /** The kit JSON Omega wrote, if any. */
  kit?: unknown;
  output: string;
}

export type AdmissionRunner = (request: AdmissionRequest) => Promise<AdmissionRun>;

export interface AdmissionRecord {
  /** The kit status; "passed" is the only one that admits. */
  status: string;
  ready: boolean;
  adapterId: string;
  manifestFingerprint?: string;
  kitId?: string;
  kitFingerprint?: string;
  command: string;
  exitCode: number;
  admittedAt: string;
  kitPath: string;
  /** Last part of Omega's output when it did not pass. */
  detail?: string;
}

export const ADMISSION_FILE = "admission.json";
export const TRIAL_TASK = [
  "Sternway admission trial.",
  "Create a file named ADMITTED.txt in the current folder containing exactly the word ok and a newline.",
  "Change nothing else, run nothing else, and finish.",
  "",
].join("\n");
const DETAIL_CHARS = 2_000;

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

function stringField(value: unknown, name: string): string | undefined {
  const found = field(value, name);
  return typeof found === "string" ? found : undefined;
}

export interface AdmitOptions {
  stateRoot: string;
  tirion: TirionCommand;
  runner: AdmissionRunner;
  passEnv?: readonly string[];
  timeoutSec?: number;
  now?: () => Date;
}

/** Runs the Omega code-worker admission once and stores the result at <stateRoot>/admission.json. */
export async function admitWorker(options: AdmitOptions): Promise<AdmissionRecord> {
  const dir = resolve(options.stateRoot, "admission");
  const trial = join(dir, "trial");
  await mkdir(trial, { recursive: true });
  const manifest = buildWorkerManifest(options.tirion, options.timeoutSec);
  const request: AdmissionRequest = {
    manifestPath: join(dir, "worker.manifest.json"),
    taskFile: join(dir, "trial-task.md"),
    cwd: trial,
    passEnv: tirionEnvNames(options.passEnv ?? DEFAULT_TIRION_PASS_ENV),
    storeDir: join(dir, "omega"),
    kitPath: join(dir, "kit.json"),
  };
  await writeFile(request.manifestPath, manifestText(manifest));
  await writeFile(request.taskFile, TRIAL_TASK);

  const run = await options.runner(request);
  const status = stringField(run.kit, "status") ?? "failed";
  const record: AdmissionRecord = {
    status,
    ready: field(run.kit, "ready") === true && status === "passed",
    adapterId: WORKER_ADAPTER_ID,
    command: options.tirion.command,
    exitCode: run.exitCode,
    admittedAt: (options.now ?? (() => new Date()))().toISOString(),
    kitPath: request.kitPath,
  };
  const manifestFingerprint = stringField(manifest, "fingerprint");
  if (manifestFingerprint !== undefined) record.manifestFingerprint = manifestFingerprint;
  const kitId = stringField(run.kit, "kitId");
  if (kitId !== undefined) record.kitId = kitId;
  const kitFingerprint = stringField(run.kit, "fingerprint");
  if (kitFingerprint !== undefined) record.kitFingerprint = kitFingerprint;
  if (status !== "passed") record.detail = run.output.slice(-DETAIL_CHARS);
  await writeFileAtomic(join(options.stateRoot, ADMISSION_FILE), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** The stored admission, or undefined when there is none or it cannot be read as one. */
export async function loadAdmission(stateRoot: string): Promise<AdmissionRecord | undefined> {
  let text: string;
  try {
    text = await readFile(join(stateRoot, ADMISSION_FILE), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof stringField(value, "status") === "string" ? (value as AdmissionRecord) : undefined;
  } catch {
    return undefined;
  }
}

export function isAdmitted(record: AdmissionRecord | undefined): boolean {
  return record?.status === "passed";
}

// ---------------------------------------------------------------- the Omega CLI

/** The Omega CLI as an absolute program plus leading arguments (node + omega-launch.cjs). */
export interface OmegaCommand {
  command: string;
  args: string[];
}

const SCRIPT_EXTENSIONS = new Set([".cjs", ".mjs", ".js"]);
const OMEGA_LAUNCHER = join("@future-agi", "omega", "omega-launch.cjs");

/**
 * Finds the Omega CLI without a PATH lookup: OMEGA_PATH (absolute; a .cjs/.mjs/.js runs with this node),
 * else omega-launch.cjs in npm's global folder (%APPDATA%\npm on Windows, <node prefix>/lib elsewhere).
 */
export function resolveOmegaCommand(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
  nodePath: string = process.execPath,
): OmegaCommand {
  const configured = env.OMEGA_PATH?.trim();
  if (configured !== undefined && configured !== "") {
    if (!isAbsolute(configured)) throw new Error(`OMEGA_PATH must be an absolute path, got "${configured}"`);
    return SCRIPT_EXTENSIONS.has(extname(configured)) ? { command: nodePath, args: [configured] } : { command: configured, args: [] };
  }
  const globalModules = platform === "win32" ? join(env.APPDATA ?? "", "npm", "node_modules") : join(dirname(dirname(nodePath)), "lib", "node_modules");
  const launcher = join(globalModules, OMEGA_LAUNCHER);
  if (!exists(launcher)) throw new Error(`Omega CLI not found at ${launcher}; set OMEGA_PATH to its absolute path`);
  return { command: nodePath, args: [launcher] };
}

/** The process env without the tokens Tirion must never see (Omega hands the worker only --pass-env names anyway). */
export function scrubbedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !FORBIDDEN_TIRION_ENV.has(name.toUpperCase())));
}

export function admitArgs(request: AdmissionRequest): string[] {
  return [
    "delegated-work",
    "code-worker-admit",
    request.manifestPath,
    "--task-file",
    request.taskFile,
    "--cwd",
    request.cwd,
    ...request.passEnv.flatMap((name) => ["--pass-env", name]),
    "--adapter-store",
    join(request.storeDir, "delegated-worker-adapters.json"),
    "--mailbox-store",
    join(request.storeDir, "agent-mailboxes.json"),
    "--store",
    join(request.storeDir, "delegated-work.json"),
    "--subagent-session-store",
    join(request.storeDir, "subagent-sessions.json"),
    "--out",
    request.kitPath,
    "--json",
  ];
}

const ADMISSION_TIMEOUT_MS = 30 * 60_000;

/** Runs `omega delegated-work code-worker-admit` and reads the kit it wrote. */
export function omegaCliAdmissionRunner(omega: OmegaCommand, env: NodeJS.ProcessEnv = process.env): AdmissionRunner {
  return (request) =>
    new Promise((resolvePromise) => {
      const child = execFile(
        omega.command,
        [...omega.args, ...admitArgs(request)],
        { env: scrubbedEnv(env), timeout: ADMISSION_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
          void readFile(request.kitPath, "utf8")
            .then((text) => JSON.parse(text) as unknown)
            .catch(() => undefined)
            .then((kit) => resolvePromise({ exitCode: code, kit, output: `${stdout}${stderr}` }));
        },
      );
      child.stdin?.end(); // no input ever: a prompt reads end-of-file and fails the run
    });
}
