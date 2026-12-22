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
  "api/project_pull_requests/list",
  "api/project_branches/list",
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

/** The analysis of a head: when SonarQube recorded it and the commit it analysed. */
export interface SonarAnalysis {
  date: string;
  revision: string;
}

const ISSUE_PAGE_SIZE = 500;

/** An entry of api/project_pull_requests/list (key) or api/project_branches/list (name). */
interface SonarListEntry {
  key?: string;
  name?: string;
  analysisDate?: string;
  commit?: { sha?: string };
}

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
   * Polls the PR list (for a pullRequest target, matching `key`) or the branch list (for a branch
   * target, matching `name`) until that entry's commit.sha is `sha`. No entry yet, or an entry with
   * another commit, keeps polling. Rejects with SonarAnalysisError when `timeoutSec` passes, and
   * with the HTTP error on any failure. api/project_analyses/search is not used: SonarQube Cloud
   * ignores its pullRequest and branch parameters.
   */
  async waitForAnalysis(projectKey: string, sha: string, target: SonarTarget, timeoutSec: number, pollSec: number): Promise<SonarAnalysis> {
    const deadline = this.now() + timeoutSec * 1000;
    for (;;) {
      const analysis = await this.findAnalysis(projectKey, sha, target);
      if (analysis !== undefined) return analysis;
      const remaining = deadline - this.now();
      if (remaining <= 0) throw new SonarAnalysisError(`timed out after ${timeoutSec}s waiting for the analysis of ${sha}`);
      await this.sleep(Math.min(pollSec * 1000, remaining));
    }
  }

  private async findAnalysis(projectKey: string, sha: string, target: SonarTarget): Promise<SonarAnalysis | undefined> {
    const params = { project: projectKey };
    let entries: SonarListEntry[];
    let isEntry: (entry: SonarListEntry) => boolean;
    if ("pullRequest" in target) {
      const data = await this.request<{ pullRequests?: SonarListEntry[] }>("GET", "api/project_pull_requests/list", params);
      entries = data.pullRequests ?? [];
      isEntry = (entry) => entry.key === target.pullRequest;
    } else {
      const data = await this.request<{ branches?: SonarListEntry[] }>("GET", "api/project_branches/list", params);
      entries = data.branches ?? [];
      isEntry = (entry) => entry.name === target.branch;
    }
    const found = entries.find(isEntry);
    if (found?.commit?.sha !== sha) return undefined;
    return { date: found.analysisDate ?? "", revision: sha };
  }
}
