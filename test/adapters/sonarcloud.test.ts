import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SonarAnalysisError,
  SonarClient,
  SonarHttpError,
  SonarRefusedError,
  SONAR_ALLOWED_PATHS,
  assertAllowed,
} from "../../src/adapters/sonarcloud.js";

type Responder = (url: URL) => { status?: number; body: unknown };

interface Recorded {
  url: URL;
  init: RequestInit | undefined;
}

function fakeFetch(responder: Responder): { fetch: typeof fetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push({ url, init });
    const { status = 200, body } = responder(url);
    return new Response(JSON.stringify(body), { status });
  };
  return { fetch: fn as typeof fetch, calls };
}

/** A clock that only moves when the client sleeps. */
function fakeClock(): { now: () => number; sleep: (ms: number) => Promise<void>; slept: number[] } {
  let time = 0;
  const slept: number[] = [];
  return {
    now: () => time,
    sleep: async (ms) => {
      slept.push(ms);
      time += ms;
    },
    slept,
  };
}

interface ListEntry {
  /** The PR number (as a string) or the branch name. */
  id: string;
  sha: string;
  date?: string;
}

interface ListReply {
  status?: number;
  entries?: ListEntry[];
}

/**
 * api/project_pull_requests/list and api/project_branches/list answer with `replies` in turn (the last
 * one repeats). A PR entry has `key`, a branch entry `name`; both carry `analysisDate` and `commit.sha`.
 */
function listResponder(replies: ListReply[]): Responder {
  let poll = 0;
  return (url) => {
    const current = replies[Math.min(poll++, replies.length - 1)] ?? {};
    const isPrList = url.pathname === "/api/project_pull_requests/list";
    const entries = (current.entries ?? []).map(({ id, sha, date }) => ({
      ...(isPrList ? { key: id } : { name: id }),
      analysisDate: date ?? "2025-12-22T00:00:00+0000",
      commit: { sha },
    }));
    return { status: current.status ?? 200, body: isPrList ? { pullRequests: entries } : { branches: entries } };
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Sonar allowlist", () => {
  it.each([
    ["POST", "api/qualitygates/project_status"],
    ["DELETE", "api/issues/search"],
    ["GET", "api/qualitygates/select"],
    ["GET", "api/qualitygates/create"],
    ["GET", "api/qualitygates/update"],
    ["POST", "api/qualitygates/create"],
    ["POST", "api/qualitygates/update"],
    ["POST", "api/qualitygates/select"],
    ["POST", "api/issues/search"],
    ["PUT", "api/project_pull_requests/list"],
    ["POST", "api/project_branches/list"],
    ["GET", "api/project_analyses/search"],
    ["GET", "/api/project_analyses/search"],
    ["GET", "api/ce/activity"],
    ["GET", "api/ce/task"],
    ["GET", "/api/ce/activity"],
    ["GET", "api/settings/set"],
    ["GET", "api/ce/activity/../../qualitygates/select"],
  ])("refuses %s %s before any request", async (method, path) => {
    const { fetch, calls } = fakeFetch(() => ({ body: {} }));
    const client = new SonarClient({ fetch, token: "t" });
    await expect(client.request(method, path)).rejects.toBeInstanceOf(SonarRefusedError);
    expect(calls).toEqual([]);
  });

  it("allows the read-only endpoints with GET, with or without a leading slash", () => {
    expect(() => assertAllowed("get", "/api/project_pull_requests/list")).not.toThrow();
    expect(() => assertAllowed("GET", "api/project_branches/list")).not.toThrow();
    expect(() => assertAllowed("GET", "api/issues/search")).not.toThrow();
    expect(() => assertAllowed("GET", "api/qualitygates/project_status")).not.toThrow();
  });

  it("lists exactly the four read-only endpoints", () => {
    expect([...SONAR_ALLOWED_PATHS].sort((a, b) => a.localeCompare(b))).toEqual([
      "api/issues/search",
      "api/project_branches/list",
      "api/project_pull_requests/list",
      "api/qualitygates/project_status",
    ]);
  });
});

describe("SonarClient reads", () => {
  it("reads the gate of a PR with the env token as Bearer", async () => {
    vi.stubEnv("SONAR_TOKEN", "secret-token");
    const { fetch, calls } = fakeFetch(() => ({ body: { projectStatus: { status: "OK", conditions: [{ metric: "x" }] } } }));
    const client = new SonarClient({ fetch, baseUrl: "https://sonar.test/" });

    expect(await client.projectStatus("p", { pullRequest: "12" })).toEqual({ status: "OK", conditions: [{ metric: "x" }] });
    expect(calls[0]?.url.href).toBe("https://sonar.test/api/qualitygates/project_status?projectKey=p&pullRequest=12");
    expect(calls[0]?.init).toMatchObject({ method: "GET", headers: { Authorization: "Bearer secret-token" } });
  });

  it("reads the gate of a branch, sends no auth header without a token, and keeps the token out of errors", async () => {
    vi.stubEnv("SONAR_TOKEN", "");
    const { fetch, calls } = fakeFetch(() => ({ body: { projectStatus: { status: "ERROR" } } }));
    expect(await new SonarClient({ fetch }).projectStatus("p", { branch: "5.x" })).toEqual({ status: "ERROR", conditions: [] });
    expect(calls[0]?.url.searchParams.get("branch")).toBe("5.x");
    expect(calls[0]?.url.origin).toBe("https://sonarcloud.io");
    expect(calls[0]?.init?.headers).toEqual({ Accept: "application/json" });

    const failing = new SonarClient({ fetch: fakeFetch(() => ({ status: 401, body: {} })).fetch, token: "secret-token" });
    const error: unknown = await failing.projectStatus("p", { branch: "5.x" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SonarHttpError);
    expect((error as SonarHttpError).status).toBe(401);
    expect(String(error)).not.toContain("secret-token");
  });

  it("pages through unresolved issues", async () => {
    const issue = (key: string) => ({ key, rule: "r", message: "m", component: "c", extra: true });
    const { fetch, calls } = fakeFetch((url) =>
      url.searchParams.get("p") === "1"
        ? { body: { issues: [issue("a")], paging: { total: 501 } } }
        : { body: { issues: [issue("b")], paging: { total: 501 } } },
    );
    const issues = await new SonarClient({ fetch, token: "t" }).issues("p", { pullRequest: "3" });
    expect(issues).toEqual([
      { key: "a", rule: "r", message: "m", component: "c" },
      { key: "b", rule: "r", message: "m", component: "c" },
    ]);
    expect(calls.map((call) => call.url.searchParams.get("resolved"))).toEqual(["false", "false"]);
    expect(calls[0]?.url.searchParams.get("componentKeys")).toBe("p");
  });

  it("keeps an issue's severity and line when SonarQube sends them", async () => {
    const { fetch } = fakeFetch(() => ({ body: { issues: [{ key: "a", rule: "r", message: "m", component: "p:x.js", severity: "MAJOR", line: 7, status: "OPEN" }], paging: { total: 1 } } }));
    expect(await new SonarClient({ fetch, token: "t" }).issues("p", { branch: "main" })).toEqual([
      { key: "a", rule: "r", message: "m", component: "p:x.js", severity: "MAJOR", line: 7 },
    ]);
  });

  it("stops on an empty issues page", async () => {
    const { fetch } = fakeFetch(() => ({ body: { issues: [], paging: { total: 9 } } }));
    expect(await new SonarClient({ fetch, token: "t" }).issues("p", { branch: "main" })).toEqual([]);
  });
});

describe("SonarClient.waitForAnalysis", () => {
  const BRANCH = { branch: "sternway/sw-1-5.x" };

  it("resolves with the date and revision of the PR entry whose key and commit match", async () => {
    const clock = fakeClock();
    const entries = [
      { id: "6", sha: "head" },
      { id: "7", sha: "head", date: "2025-12-22T01:02:03+0000" },
    ];
    const { fetch, calls } = fakeFetch(listResponder([{ entries }]));
    const client = new SonarClient({ fetch, token: "t", ...clock });

    await expect(client.waitForAnalysis("p", "head", { pullRequest: "7" }, 60, 5)).resolves.toEqual({ date: "2025-12-22T01:02:03+0000", revision: "head" });
    expect(clock.slept).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.pathname).toBe("/api/project_pull_requests/list");
    expect(calls[0]?.url.searchParams.get("project")).toBe("p");
    expect(calls[0]?.url.searchParams.has("pullRequest")).toBe(false);
  });

  it("resolves with the branch entry whose name and commit match", async () => {
    const { fetch, calls } = fakeFetch(listResponder([{ entries: [{ id: "main", sha: "other" }, { id: BRANCH.branch, sha: "head" }] }]));
    const client = new SonarClient({ fetch, token: "t", ...fakeClock() });

    await expect(client.waitForAnalysis("p", "head", BRANCH, 60, 5)).resolves.toEqual({ date: "2025-12-22T00:00:00+0000", revision: "head" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.pathname).toBe("/api/project_branches/list");
    expect(calls[0]?.url.searchParams.get("project")).toBe("p");
  });

  it("keeps polling while the entry is missing or has another commit, then resolves", async () => {
    const clock = fakeClock();
    const replies = [
      { entries: [] },
      { entries: [{ id: "8", sha: "head" }] },
      { entries: [{ id: "7", sha: "older" }] },
      { entries: [{ id: "7", sha: "head" }] },
    ];
    const { fetch, calls } = fakeFetch(listResponder(replies));
    const client = new SonarClient({ fetch, token: "t", ...clock });

    await expect(client.waitForAnalysis("p", "head", { pullRequest: "7" }, 60, 5)).resolves.toMatchObject({ revision: "head" });
    expect(clock.slept).toEqual([5000, 5000, 5000]);
    expect(calls).toHaveLength(4);
  });

  it("keeps polling a branch whose entry has another commit until the timeout", async () => {
    const { fetch } = fakeFetch(listResponder([{ entries: [{ id: BRANCH.branch, sha: "older" }] }]));
    const error: unknown = await new SonarClient({ fetch, token: "t", ...fakeClock() }).waitForAnalysis("p", "head", BRANCH, 12, 5).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SonarAnalysisError);
  });

  it.each([401, 404, 500])("rejects at once on HTTP %i", async (status) => {
    const clock = fakeClock();
    const { fetch, calls } = fakeFetch(listResponder([{ status }]));
    const error: unknown = await new SonarClient({ fetch, token: "t", ...clock }).waitForAnalysis("p", "head", BRANCH, 60, 5).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SonarHttpError);
    expect((error as SonarHttpError).status).toBe(status);
    expect(calls).toHaveLength(1);
    expect(clock.slept).toEqual([]);
  });

  it("rejects on timeout, never sleeping past the deadline", async () => {
    const clock = fakeClock();
    const { fetch } = fakeFetch(() => ({ body: { pullRequests: [], branches: [] } }));
    const client = new SonarClient({ fetch, token: "t", ...clock });
    const error: unknown = await client.waitForAnalysis("p", "head", BRANCH, 12, 5).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SonarAnalysisError);
    expect(String(error)).toMatch(/timed out after 12s/);
    expect(clock.slept).toEqual([5000, 5000, 2000]);
  });

  it("uses the real clock by default", async () => {
    const { fetch } = fakeFetch(() => ({ body: { branches: [] } }));
    await expect(new SonarClient({ fetch, token: "t" }).waitForAnalysis("p", "head", BRANCH, 0.02, 0.005)).rejects.toThrow(/timed out/);
  });
});
