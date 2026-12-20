// An in-memory read-only GitHub for the bench pickers: pulls per base, commits' parents, PR files, advisories.
import { GitHubReader, type GitHubReadClient, type PullSummary, type SecurityAdvisory } from "../../src/adapters/github.js";

export interface FakePull {
  number: number;
  title: string;
  body?: string;
  base: string;
  author: string;
  authorType?: string;
  mergedAt: string | null;
  mergeSha?: string;
  files?: string[];
}

export interface FakeReaderData {
  pulls: FakePull[];
  parents: Record<string, string>;
  commitPulls?: Record<string, number[]>;
  repoAdvisories?: SecurityAdvisory[];
  globalAdvisories?: SecurityAdvisory[];
}

export function shaOf(n: number): string {
  return n.toString(16).padStart(40, "a");
}

function summary(pull: FakePull): PullSummary {
  return {
    number: pull.number,
    title: pull.title,
    body: pull.body ?? null,
    html_url: `https://github.com/acme/fastify/pull/${pull.number}`,
    state: "closed",
    updated_at: pull.mergedAt ?? "2026-01-01T00:00:00Z",
    merged_at: pull.mergedAt,
    merge_commit_sha: pull.mergedAt === null ? null : (pull.mergeSha ?? shaOf(pull.number)),
    labels: [],
    user: { login: pull.author, ...(pull.authorType === undefined ? {} : { type: pull.authorType }) },
  };
}

export function fakeReadClient(data: FakeReaderData): GitHubReadClient & { calls: string[] } {
  const calls: string[] = [];
  const find = (number: number): FakePull => {
    const pull = data.pulls.find((candidate) => candidate.number === number);
    if (pull === undefined) throw new Error(`no PR #${number}`);
    return pull;
  };
  return {
    calls,
    pulls: {
      list: async (params) => {
        calls.push(`pulls.list ${params.base ?? ""} ${params.page ?? 1}`);
        const pulls = data.pulls.filter((pull) => pull.base === params.base).map(summary);
        return { data: (params.page ?? 1) === 1 ? pulls : [] };
      },
      listFiles: async (params) => ({
        data: params.page === 1 ? (find(params.pull_number).files ?? []).map((filename) => ({ filename, additions: 1, deletions: 0 })) : [],
      }),
      get: async (params) => ({ data: summary(find(params.pull_number)) }),
    },
    repos: {
      listPullRequestsAssociatedWithCommit: async (params) => ({
        data: (params.page ?? 1) === 1 ? (data.commitPulls?.[params.commit_sha] ?? []).map((number) => summary(find(number))) : [],
      }),
      getCommit: async (params) => {
        const parent = data.parents[params.ref];
        return { data: { sha: params.ref, parents: parent === undefined ? [] : [{ sha: parent }] } };
      },
    },
    securityAdvisories: {
      listRepositoryAdvisories: async () => ({ data: data.repoAdvisories ?? [] }),
      listGlobalAdvisories: async () => ({ data: data.globalAdvisories ?? [] }),
    },
  };
}

export function fakeReader(data: FakeReaderData): GitHubReader {
  return new GitHubReader(fakeReadClient(data));
}

export function advisoryOf(id: string, extra: Partial<SecurityAdvisory>): SecurityAdvisory {
  return { ghsa_id: id, summary: id, description: null, html_url: `https://github.com/advisories/${id}`, published_at: "2026-01-01T00:00:00Z", vulnerabilities: [], ...extra };
}
