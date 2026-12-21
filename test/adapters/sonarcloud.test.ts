import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SonarAnalysisError,
  SonarClient,
  SonarHttpError,
  SonarRefusedError,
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

/** api/ce/activity returns `statuses` in turn (the last one repeats); tasks without revision use api/ce/task. */
function analysisResponder(statuses: { status: string; errorMessage?: string }[]): Responder {
  let poll = 0;
  return (url) => {
    if (url.pathname === "/api/ce/task") return { body: { task: { id: url.searchParams.get("id"), revision: "head" } } };
    const current = statuses[Math.min(poll++, statuses.length - 1)];
    return { body: { tasks: [{ id: "old", status: "SUCCESS", revision: "other" }, { id: "t1", ...current }] } };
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
    ["PUT", "api/ce/activity"],
    ["GET", "api/settings/set"],
    ["GET", "api/ce/activity/../../qualitygates/select"],
  ])("refuses %s %s before any request", async (method, path) => {
    const { fetch, calls } = fakeFetch(() => ({ body: {} }));
    const client = new SonarClient({ fetch, token: "t" });
    await expect(client.request(method, path)).rejects.toBeInstanceOf(SonarRefusedError);
    expect(calls).toEqual([]);
  });

  it("allows the read-only endpoints with GET, with or without a leading slash", () => {
    expect(() => assertAllowed("get", "/api/ce/task")).not.toThrow();
    expect(() => assertAllowed("GET", "api/issues/search")).not.toThrow();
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
  it("polls until the analysis of the SHA succeeds", async () => {
    const clock = fakeClock();
    const { fetch, calls } = fakeFetch(analysisResponder([{ status: "PENDING" }, { status: "IN_PROGRESS" }, { status: "SUCCESS" }]));
    const client = new SonarClient({ fetch, token: "t", ...clock });

    await expect(client.waitForAnalysis("p", "head", 60, 5)).resolves.toMatchObject({ id: "t1", status: "SUCCESS" });
    expect(clock.slept).toEqual([5000, 5000]);
    expect(calls.some((call) => call.url.pathname === "/api/ce/task")).toBe(true);
  });

  it.each([
    [{ status: "FAILED", errorMessage: "boom" }, /head FAILED: boom/],
    [{ status: "CANCELED" }, /head CANCELED$/],
  ])("rejects when the analysis ends %o", async (final, message) => {
    const { fetch } = fakeFetch(analysisResponder([final]));
    const client = new SonarClient({ fetch, token: "t", ...fakeClock() });
    await expect(client.waitForAnalysis("p", "head", 60, 5)).rejects.toThrow(message);
  });

  it("rejects on timeout, never sleeping past the deadline", async () => {
    const clock = fakeClock();
    const { fetch } = fakeFetch(() => ({ body: { tasks: [] } }));
    const client = new SonarClient({ fetch, token: "t", ...clock });
    const error: unknown = await client.waitForAnalysis("p", "head", 12, 5).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SonarAnalysisError);
    expect(String(error)).toMatch(/timed out after 12s/);
    expect(clock.slept).toEqual([5000, 5000, 2000]);
  });

  it("uses the real clock by default", async () => {
    const { fetch } = fakeFetch(() => ({ body: { tasks: [] } }));
    await expect(new SonarClient({ fetch, token: "t" }).waitForAnalysis("p", "head", 0.02, 0.005)).rejects.toThrow(/timed out/);
  });
});
