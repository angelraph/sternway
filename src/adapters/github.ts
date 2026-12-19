// GitHub REST access (Octokit) for merged PRs, draft PRs and the nightly comment (SPEC section 9).
// There is deliberately no function that merges, closes, marks ready or edits branch protection.
import { Octokit } from "@octokit/rest";
import type { SternwayConfig } from "../config.js";
import type { Journal } from "../durability/journal.js";
import { assertSternwayBranch } from "../policy/branch-guard.js";

export interface RepoRef {
  owner: string;
  repo: string;
}

export interface DraftPrRequest {
  head: string;
  base: string;
  title: string;
  body: string;
}

export interface PullSummary {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: string;
  draft?: boolean;
  updated_at: string;
  merged_at: string | null;
  merge_commit_sha: string | null;
  labels: { name?: string }[];
}

export interface PullFile {
  filename: string;
  additions: number;
  deletions: number;
}

export interface IssueComment {
  id: number;
  html_url: string;
  body?: string;
}

type Page = { per_page: number; page: number };
/** Same shape as RepoRef, as a type alias so Octokit's indexed parameter types accept it. */
type Repo = { owner: string; repo: string };

/** The slice of Octokit this adapter uses; tests pass a fake. */
export interface GitHubClient {
  pulls: {
    list(params: Repo & Partial<Page> & { state: "open" | "closed" | "all"; base?: string; head?: string; sort?: "updated"; direction?: "desc" }): Promise<{ data: PullSummary[] }>;
    listFiles(params: Repo & Page & { pull_number: number }): Promise<{ data: PullFile[] }>;
    create(params: Repo & { head: string; base: string; title: string; body: string; draft: true }): Promise<{ data: PullSummary }>;
    update(params: Repo & { pull_number: number; title: string; body: string }): Promise<{ data: PullSummary }>;
  };
  repos: {
    listPullRequestsAssociatedWithCommit(params: Repo & Partial<Page> & { commit_sha: string }): Promise<{ data: PullSummary[] }>;
  };
  issues: {
    listComments(params: Repo & Page & { issue_number: number }): Promise<{ data: IssueComment[] }>;
    createComment(params: Repo & { issue_number: number; body: string }): Promise<{ data: IssueComment }>;
  };
}

export function createGitHubClient(token: string): GitHubClient {
  return new Octokit({ auth: token });
}

export interface MergedPr {
  number: number;
  title: string;
  body: string;
  mergeSha: string;
  mergedAt: string;
  labels: string[];
  files: string[];
  additions: number;
  deletions: number;
}

export interface PrRef {
  number: number;
  url: string;
  draft: boolean;
  state: string;
}

export interface DraftPrResult extends PrRef {
  action: "created" | "updated";
}

/** A PR that contains a commit (GET /repos/{o}/{r}/commits/{sha}/pulls). */
export interface CommitPull {
  number: number;
  title: string;
  mergedAt: string | null;
  mergeSha: string | null;
}

export interface CommentRef {
  id: number;
  url: string;
}

const PER_PAGE = 100;
const KEY_PATTERN = /^[\w.:/-]+$/;

/** Hidden marker that ties a GitHub object to its journal key. */
export function idempotencyMarker(key: string): string {
  if (!KEY_PATTERN.test(key)) throw new Error(`invalid idempotency key "${key}"`);
  return `<!-- sternway:${key} -->`;
}

function withMarker(body: string, key: string): string {
  const marker = idempotencyMarker(key);
  return body.includes(marker) ? body : `${body}\n\n${marker}`;
}

function toPrRef(pull: PullSummary): PrRef {
  return { number: pull.number, url: pull.html_url, draft: pull.draft === true, state: pull.state };
}

function labelNames(pull: PullSummary): string[] {
  return pull.labels.flatMap((label) => (label.name === undefined ? [] : [label.name]));
}

/** A PR is selected when it carries one of the labels or its title starts with one of the prefixes. */
export function isSelected(pull: Pick<PullSummary, "title" | "labels">, select: SternwayConfig["select"]): boolean {
  const labels = new Set(select.labels.map((label) => label.toLowerCase()));
  const title = pull.title.toLowerCase();
  return (
    pull.labels.some((label) => label.name !== undefined && labels.has(label.name.toLowerCase())) ||
    select.titlePrefixes.some((prefix) => title.startsWith(prefix.toLowerCase()))
  );
}

/** Fetches pages until one comes back short or `more` says to stop. */
async function paginate<T>(fetchPage: (page: Page) => Promise<{ data: T[] }>, more: (items: T[]) => boolean = () => true): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const { data } = await fetchPage({ per_page: PER_PAGE, page });
    all.push(...data);
    if (data.length < PER_PAGE || !more(data)) return all;
  }
}

export class GitHubAdapter {
  private readonly client: GitHubClient;
  private readonly journal: Journal;

  constructor(client: GitHubClient, journal: Journal) {
    this.client = client;
    this.journal = journal;
  }

  /** PRs merged into `base` at or after `since` that match the selection, newest update first. */
  async listMergedPrs(repo: RepoRef, base: string, since: string, select: SternwayConfig["select"]): Promise<MergedPr[]> {
    const sinceMs = Date.parse(since);
    const pulls = await paginate(
      (page) => this.client.pulls.list({ ...repo, ...page, state: "closed", base, sort: "updated", direction: "desc" }),
      (items) => items.every((pull) => Date.parse(pull.updated_at) >= sinceMs),
    );
    const merged = pulls.filter(
      (pull) => pull.merged_at !== null && pull.merge_commit_sha !== null && Date.parse(pull.merged_at) >= sinceMs && isSelected(pull, select),
    );
    const result: MergedPr[] = [];
    for (const pull of merged) {
      const files = await paginate((page) => this.client.pulls.listFiles({ ...repo, ...page, pull_number: pull.number }));
      result.push({
        number: pull.number,
        title: pull.title,
        body: pull.body ?? "",
        mergeSha: pull.merge_commit_sha ?? "",
        mergedAt: pull.merged_at ?? "",
        labels: labelNames(pull),
        files: files.map((file) => file.filename),
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      });
    }
    return result;
  }

  /** PRs associated with a commit, the merged ones first (read-only). */
  async listPullsForCommit(repo: RepoRef, sha: string): Promise<CommitPull[]> {
    const pulls = await paginate((page) => this.client.repos.listPullRequestsAssociatedWithCommit({ ...repo, ...page, commit_sha: sha }));
    const merged = (pull: PullSummary): number => (pull.merged_at === null ? 1 : 0);
    return [...pulls]
      .sort((a, b) => merged(a) - merged(b))
      .map((pull) => ({ number: pull.number, title: pull.title, mergedAt: pull.merged_at, mergeSha: pull.merge_commit_sha }));
  }

  /** The PR (any state) whose head is `<owner>:<headBranch>`, if one exists. */
  async findPrByHead(repo: RepoRef, headBranch: string): Promise<PrRef | undefined> {
    const { data } = await this.client.pulls.list({ ...repo, state: "all", head: `${repo.owner}:${headBranch}`, per_page: 1 });
    const pull = data[0];
    return pull === undefined ? undefined : toPrRef(pull);
  }

  /**
   * Exactly one draft PR per head branch. GitHub is checked first, so a crash between intent and
   * done (or a lost done) finds the PR it already created and updates it instead of opening another.
   */
  async createOrUpdateDraftPr(repo: RepoRef, req: DraftPrRequest, idempotencyKey: string): Promise<DraftPrResult> {
    assertSternwayBranch(req.head);
    const key = `gh.pr:${idempotencyKey}`;
    const body = withMarker(req.body, key);
    const existing = await this.findPrByHead(repo, req.head);
    if (existing !== undefined) {
      await this.journal.recordIntent(key, "gh.pr.update", { number: existing.number });
      const { data } = await this.client.pulls.update({ ...repo, pull_number: existing.number, title: req.title, body });
      await this.journal.recordDone(key, { number: data.number, url: data.html_url });
      return { ...toPrRef(data), action: "updated" };
    }
    await this.journal.recordIntent(key, "gh.pr.create", { head: req.head, base: req.base });
    const { data } = await this.client.pulls.create({ ...repo, head: req.head, base: req.base, title: req.title, body, draft: true });
    await this.journal.recordDone(key, { number: data.number, url: data.html_url });
    return { ...toPrRef(data), action: "created" };
  }

  /**
   * Posts one comment per key. When the journal already knows the key (a pending intent from a
   * crash, or a done), the issue is searched for the hidden marker before anything is created.
   */
  async postComment(repo: RepoRef, issueNumber: number, body: string, idempotencyKey: string): Promise<CommentRef> {
    const key = `gh.comment:${idempotencyKey}`;
    const marker = idempotencyMarker(key);
    const known = (await this.journal.entries()).some((entry) => entry.key === key);
    if (known) {
      const comments = await paginate((page) => this.client.issues.listComments({ ...repo, ...page, issue_number: issueNumber }));
      const found = comments.find((comment) => comment.body?.includes(marker) === true);
      if (found !== undefined) {
        if (await this.isPending(key)) {
          await this.journal.recordDone(key, { id: found.id, url: found.html_url });
        }
        return { id: found.id, url: found.html_url };
      }
    }
    await this.journal.recordIntent(key, "gh.comment.create", { issue: issueNumber });
    const { data } = await this.client.issues.createComment({ ...repo, issue_number: issueNumber, body: withMarker(body, key) });
    await this.journal.recordDone(key, { id: data.id, url: data.html_url });
    return { id: data.id, url: data.html_url };
  }

  private async isPending(key: string): Promise<boolean> {
    return (await this.journal.pendingIntents()).some((entry) => entry.key === key);
  }
}
