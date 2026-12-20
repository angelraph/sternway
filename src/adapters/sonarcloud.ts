// Read-only SonarQube Cloud client; settings-changing endpoints are never allowlisted.
export type SonarTarget = { pullRequest: string } | { branch: string };

export interface SonarIssue {
  key: string;
  rule: string;
  message: string;
  component: string;
  /** Present when SonarQube reports them. */
  severity?: string;
  line?: number;
}

export interface SonarProjectStatus {
  status: string;
  conditions: unknown[];
}

/** The only endpoints this client may call, all with GET. */
export const SONAR_ALLOWED_PATHS: ReadonlySet<string> = new Set([
  "api/qualitygates/project_status",
  "api/issues/search",
  "api/ce/activity",
  "api/ce/task",
]);

export class SonarRefusedError extends Error {
  override readonly name = "SonarRefusedError";
}

export class SonarHttpError extends Error {
  override readonly name = "SonarHttpError";
  readonly status: number;

  constructor(path: string, status: number) {
    super(`SonarQube Cloud ${path} returned HTTP ${status}`);
    this.status = status;
  }
}

export class SonarAnalysisError extends Error {
  override readonly name = "SonarAnalysisError";
}

export interface SonarClientOptions {
  baseUrl?: string;
  /** Defaults to env SONAR_TOKEN. Sent as a Bearer token and never included in errors or logs. */
  token?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface CeTask {
  id: string;
  status: string;
  revision?: string;
  errorMessage?: string;
}

const ISSUE_PAGE_SIZE = 500;
const FINISHED_FAILED = new Set(["FAILED", "CANCELED"]);

/** Throws before any request when the method is not GET or the path is not allowlisted. */
export function assertAllowed(method: string, path: string): void {
  if (method.toUpperCase() !== "GET") throw new SonarRefusedError(`refusing ${method} ${path}: only GET is allowed`);
  if (!SONAR_ALLOWED_PATHS.has(path.replace(/^\/+/, ""))) throw new SonarRefusedError(`refusing ${path}: not an allowlisted read-only endpoint`);
}

function targetParams(target: SonarTarget): Record<string, string> {
  return "pullRequest" in target ? { pullRequest: target.pullRequest } : { branch: target.branch };
}

/** The fields Sternway keeps of an issue; severity and line only when the API sent them. */
function pickIssue({ key, rule, message, component, severity, line }: SonarIssue): SonarIssue {
  const issue: SonarIssue = { key, rule, message, component };
  if (severity !== undefined) issue.severity = severity;
  if (line !== undefined) issue.line = line;
  return issue;
}

/** `url` without its trailing slashes; a loop rather than /\/+$/, which backtracks (Sonar typescript:S5852). */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

export class SonarClient {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: SonarClientOptions = {}) {
    this.baseUrl = withoutTrailingSlashes(options.baseUrl ?? "https://sonarcloud.io");
    this.token = options.token ?? process.env.SONAR_TOKEN;
    this.fetchFn = options.fetch ?? globalThis.fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  /** The single entry point for HTTP; the allowlist check runs before fetch. */
  async request<T>(method: string, path: string, params: Record<string, string> = {}): Promise<T> {
    assertAllowed(method, path);
    const clean = path.replace(/^\/+/, "");
    const url = new URL(`${this.baseUrl}/${clean}`);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.token !== undefined && this.token !== "") headers.Authorization = `Bearer ${this.token}`;
    const response = await this.fetchFn(url, { method: "GET", headers });
    if (!response.ok) throw new SonarHttpError(clean, response.status);
    return (await response.json()) as T;
  }

  async projectStatus(projectKey: string, target: SonarTarget): Promise<SonarProjectStatus> {
    const data = await this.request<{ projectStatus: SonarProjectStatus }>("GET", "api/qualitygates/project_status", {
      projectKey,
      ...targetParams(target),
    });
    return { status: data.projectStatus.status, conditions: data.projectStatus.conditions ?? [] };
  }

  /** All unresolved issues of the project on the target, across every page. */
  async issues(projectKey: string, target: SonarTarget): Promise<SonarIssue[]> {
    const all: SonarIssue[] = [];
    for (let page = 1; ; page++) {
      const data = await this.request<{ issues: SonarIssue[]; paging: { total: number } }>("GET", "api/issues/search", {
        componentKeys: projectKey,
        ...targetParams(target),
        resolved: "false",
        p: String(page),
        ps: String(ISSUE_PAGE_SIZE),
      });
      all.push(...data.issues.map(pickIssue));
      if (data.issues.length === 0 || page * ISSUE_PAGE_SIZE >= data.paging.total) return all;
    }
  }

  /**
   * Polls api/ce/activity until the analysis of `sha` finishes. Resolves with the task on
   * SUCCESS; rejects on FAILED/CANCELED or when `timeoutSec` passes.
   */
  async waitForAnalysis(projectKey: string, sha: string, timeoutSec: number, pollSec: number): Promise<CeTask> {
    const deadline = this.now() + timeoutSec * 1000;
    for (;;) {
      const task = await this.findTask(projectKey, sha);
      if (task?.status === "SUCCESS") return task;
      if (task !== undefined && FINISHED_FAILED.has(task.status)) {
        throw new SonarAnalysisError(`analysis of ${sha} ${task.status}${task.errorMessage === undefined ? "" : `: ${task.errorMessage}`}`);
      }
      const remaining = deadline - this.now();
      if (remaining <= 0) throw new SonarAnalysisError(`timed out after ${timeoutSec}s waiting for the analysis of ${sha}`);
      await this.sleep(Math.min(pollSec * 1000, remaining));
    }
  }

  private async findTask(projectKey: string, sha: string): Promise<CeTask | undefined> {
    const { tasks } = await this.request<{ tasks: CeTask[] }>("GET", "api/ce/activity", {
      component: projectKey,
      type: "REPORT",
      status: "PENDING,IN_PROGRESS,SUCCESS,FAILED,CANCELED",
      ps: "20",
    });
    for (const task of tasks) {
      const revision = task.revision ?? (await this.request<{ task: CeTask }>("GET", "api/ce/task", { id: task.id })).task.revision;
      if (revision === sha) return task;
    }
    return undefined;
  }
}
