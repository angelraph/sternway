import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GitHubAdapter,
  createGitHubClient,
  idempotencyMarker,
  isSelected,
  type GitHubClient,
  type IssueComment,
  type PullFile,
  type PullSummary,
} from "../../src/adapters/github.js";
import { Journal } from "../../src/durability/journal.js";
import { BranchGuardError } from "../../src/policy/branch-guard.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const repo = { owner: "acme", repo: "fastify" };
const select = { labels: ["backport"], titlePrefixes: ["fix:"] };
const head = "sternway/sw-7-5.x";

function pull(number: number, overrides: Partial<PullSummary> = {}): PullSummary {
  return {
    number,
    title: `chore ${number}`,
    body: null,
    html_url: `https://github.com/acme/fastify/pull/${number}`,
    state: "open",
    updated_at: "2026-12-10T00:00:00Z",
    merged_at: null,
    merge_commit_sha: null,
    labels: [],
    ...overrides,
  };
}

function slice<T>(items: T[], page: number, perPage: number): { data: T[] } {
  return { data: items.slice((page - 1) * perPage, page * perPage) };
}

/** In-memory GitHub. `failAfterCreate` simulates a crash after the server side effect. */
class FakeGitHub implements GitHubClient {
  pullsData: PullSummary[] = [];
  heads = new Map<number, string>();
  files = new Map<number, PullFile[]>();
  comments: IssueComment[] = [];
  calls: string[] = [];
  failAfterCreate = false;

  private crash(): void {
    if (this.failAfterCreate) {
      this.failAfterCreate = false;
      throw new Error("connection reset");
    }
  }

  pulls: GitHubClient["pulls"] = {
    list: async (params) => {
      this.calls.push(`list:${params.state}:${params.page ?? 1}`);
      if (params.head !== undefined) {
        return { data: this.pullsData.filter((item) => `${repo.owner}:${this.heads.get(item.number)}` === params.head) };
      }
      return slice(this.pullsData, params.page ?? 1, params.per_page ?? 30);
    },
    listFiles: async (params) => slice(this.files.get(params.pull_number) ?? [], params.page, params.per_page),
    create: async (params) => {
      this.calls.push("create");
      const created = pull(this.pullsData.length + 1, { title: params.title, body: params.body, draft: params.draft });
      this.pullsData.push(created);
      this.heads.set(created.number, params.head);
      this.crash();
      return { data: created };
    },
    update: async (params) => {
      this.calls.push("update");
      const found = this.pullsData.find((item) => item.number === params.pull_number);
      if (found === undefined) throw new Error("404");
      Object.assign(found, { title: params.title, body: params.body });
      return { data: found };
    },
  };

  commitPulls = new Map<string, PullSummary[]>();

  repos: GitHubClient["repos"] = {
    listPullRequestsAssociatedWithCommit: async (params) => {
      this.calls.push(`commitPulls:${params.commit_sha}`);
      return slice(this.commitPulls.get(params.commit_sha) ?? [], params.page ?? 1, params.per_page ?? 30);
    },
  };

  issues: GitHubClient["issues"] = {
    listComments: async (params) => slice(this.comments, params.page, params.per_page),
    createComment: async (params) => {
      this.calls.push("comment");
      const created = { id: 900 + this.comments.length, html_url: `c/${this.comments.length}`, body: params.body };
      this.comments.push(created);
      this.crash();
      return { data: created };
    },
  };
}

let root: string;
let journal: Journal;
let fake: FakeGitHub;
let adapter: GitHubAdapter;

beforeEach(async () => {
  root = await makeTempDir("github");
  journal = new Journal(root);
  fake = new FakeGitHub();
  adapter = new GitHubAdapter(fake, journal);
});

afterEach(async () => {
  await removeTempDir(root);
});

describe("GitHubAdapter.listMergedPrs", () => {
  it("pages through closed PRs, stops at an old page, and selects merged fixes with their files", async () => {
    const pulls = Array.from({ length: 250 }, (_, index) => pull(index + 1));
    pulls[3] = pull(4, { title: "Fix: crash", merged_at: "2026-12-05T00:00:00Z", merge_commit_sha: "m4", body: "b" });
    pulls[4] = pull(5, { labels: [{ name: "Backport" }, {}], merged_at: "2026-12-06T00:00:00Z", merge_commit_sha: "m5" });
    pulls[5] = pull(6, { title: "fix: unmerged" });
    pulls[6] = pull(7, { title: "fix: too old", merged_at: "2026-11-01T00:00:00Z", merge_commit_sha: "m7" });
    pulls[150] = pull(151, { updated_at: "2026-11-01T00:00:00Z" });
    fake.pullsData = pulls;
    fake.files.set(
      4,
      Array.from({ length: 101 }, (_, index) => ({ filename: `f${index}.ts`, additions: 1, deletions: 2 })),
    );

    const merged = await adapter.listMergedPrs(repo, "main", "2026-12-01", select);

    expect(fake.calls).toEqual(["list:closed:1", "list:closed:2"]);
    expect(merged.map((item) => item.number)).toEqual([4, 5]);
    expect(merged[0]).toMatchObject({ mergeSha: "m4", body: "b", labels: [], additions: 101, deletions: 202 });
    expect(merged[0]?.files).toHaveLength(101);
    expect(merged[1]).toMatchObject({ body: "", labels: ["Backport"], files: [], mergedAt: "2026-12-06T00:00:00Z" });
  });

  it("selects by label or title prefix, case-insensitively", () => {
    expect(isSelected({ title: "FIX: x", labels: [] }, select)).toBe(true);
    expect(isSelected({ title: "docs", labels: [{ name: "BACKPORT" }] }, select)).toBe(true);
    expect(isSelected({ title: "docs", labels: [{ name: "other" }] }, select)).toBe(false);
  });
});

describe("GitHubAdapter.listPullsForCommit", () => {
  it("lists the PRs of a commit, merged ones first", async () => {
    fake.commitPulls.set("abc", [
      pull(3, { title: "open follow-up" }),
      pull(2, { title: "feat: x", merged_at: "2026-01-02T00:00:00Z", merge_commit_sha: "m2" }),
    ]);
    expect(await adapter.listPullsForCommit(repo, "abc")).toEqual([
      { number: 2, title: "feat: x", mergedAt: "2026-01-02T00:00:00Z", mergeSha: "m2" },
      { number: 3, title: "open follow-up", mergedAt: null, mergeSha: null },
    ]);
    expect(await adapter.listPullsForCommit(repo, "none")).toEqual([]);
    expect(fake.calls).toEqual(["commitPulls:abc", "commitPulls:none"]);
  });
});

describe("GitHubAdapter draft PRs", () => {
  const req = { head, base: "5.x", title: "Backport #7 to 5.x", body: "evidence" };

  it("creates one draft PR with the hidden marker and journals intent and done", async () => {
    const created = await adapter.createOrUpdateDraftPr(repo, req, "sw-7-5.x");
    expect(created).toMatchObject({ number: 1, draft: true, action: "created" });
    expect(fake.pullsData[0]?.body).toBe(`evidence\n\n${idempotencyMarker("gh.pr:sw-7-5.x")}`);
    expect((await journal.entries()).map((entry) => `${entry.kind}:${entry.phase}`)).toEqual(["gh.pr.create:intent", "gh.pr.create:done"]);
    expect(await adapter.findPrByHead(repo, head)).toMatchObject({ number: 1, url: created.url });
    expect(await adapter.findPrByHead(repo, "sternway/sw-8-5.x")).toBeUndefined();
  });

  it("never creates a duplicate after a crash between intent and done", async () => {
    fake.failAfterCreate = true;
    await expect(adapter.createOrUpdateDraftPr(repo, req, "sw-7-5.x")).rejects.toThrow("connection reset");
    expect((await journal.pendingIntents()).map((entry) => entry.key)).toEqual(["gh.pr:sw-7-5.x"]);

    const retried = await adapter.createOrUpdateDraftPr(repo, { ...req, body: "evidence v2" }, "sw-7-5.x");

    expect(retried).toMatchObject({ number: 1, action: "updated" });
    expect(fake.pullsData).toHaveLength(1);
    expect(fake.calls.filter((call) => call === "create")).toHaveLength(1);
    expect(fake.pullsData[0]?.body).toContain("evidence v2");
    expect(await journal.pendingIntents()).toEqual([]);
  });

  it("refuses a head branch outside sternway/* before any call", async () => {
    await expect(adapter.createOrUpdateDraftPr(repo, { ...req, head: "main" }, "k")).rejects.toBeInstanceOf(BranchGuardError);
    expect(fake.calls).toEqual([]);
  });

  it("exposes no merge, close or branch-protection operation", () => {
    const methods = Object.getOwnPropertyNames(GitHubAdapter.prototype).join(",");
    expect(methods).not.toMatch(/merge(?!d)|close|protect|ready/i);
  });

  it("rejects an idempotency key that could break the marker", () => {
    expect(() => idempotencyMarker("a -->")).toThrow(/invalid idempotency key/);
  });

  it("builds an Octokit client without network access", () => {
    expect(typeof createGitHubClient("t").pulls.create).toBe("function");
  });
});

describe("GitHubAdapter.postComment", () => {
  it("posts once per key and returns the same comment on a repeat", async () => {
    const first = await adapter.postComment(repo, 42, "night report", "night-2026-12-19");
    const second = await adapter.postComment(repo, 42, "night report", "night-2026-12-19");
    expect(second).toEqual(first);
    expect(fake.comments).toHaveLength(1);
    expect(fake.comments[0]?.body).toContain("<!-- sternway:gh.comment:night-2026-12-19 -->");
    expect((await journal.entries()).map((entry) => entry.phase)).toEqual(["intent", "done"]);
  });

  it("finds the comment by its marker after a crash and records done without reposting", async () => {
    fake.comments.push({ id: 1, html_url: "c/other" });
    fake.failAfterCreate = true;
    await expect(adapter.postComment(repo, 42, "report", "night-1")).rejects.toThrow("connection reset");

    const recovered = await adapter.postComment(repo, 42, "report", "night-1");

    expect(recovered).toEqual({ id: 901, url: "c/1" });
    expect(fake.comments).toHaveLength(2);
    expect(await journal.isDone("gh.comment:night-1")).toBe(true);
    expect(await journal.pendingIntents()).toEqual([]);
  });

  it("posts again when a journaled comment was deleted on GitHub", async () => {
    await adapter.postComment(repo, 42, "report", "night-2");
    fake.comments = [];
    await adapter.postComment(repo, 42, "report", "night-2");
    expect(fake.calls.filter((call) => call === "comment")).toHaveLength(2);
  });
});
