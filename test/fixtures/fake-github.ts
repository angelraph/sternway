// A GitHub that keeps its pull requests in a JSON file, so a crashed child process and its restart see the same PRs.
// Wrapped by the real GitHubAdapter (journal, idempotency marker, branch guard); every call is recorded.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitHubAdapter, type GitHubClient, type PullSummary } from "../../src/adapters/github.js";
import { Journal } from "../../src/durability/journal.js";
import { omegaCli, type OmegaCli } from "../../src/crew/registrar.js";
import { fixturePath } from "../helpers/child.js";

export interface FakeGitHubState {
  pulls: (PullSummary & { head: string; base: string })[];
  calls: { method: string; params: Record<string, unknown> }[];
}

export class FileGitHub {
  readonly path: string;

  constructor(dir: string) {
    this.path = join(dir, "fake-github.json");
  }

  read(): FakeGitHubState {
    try {
      return JSON.parse(readFileSync(this.path, "utf8")) as FakeGitHubState;
    } catch {
      return { pulls: [], calls: [] };
    }
  }

  private write(state: FakeGitHubState): void {
    writeFileSync(this.path, JSON.stringify(state, null, 2));
  }

  private record(method: string, params: object): FakeGitHubState {
    const state = this.read();
    state.calls.push({ method, params: { ...params } });
    this.write(state);
    return state;
  }

  createCalls(): Record<string, unknown>[] {
    return this.read().calls.filter((call) => call.method === "pulls.create").map((call) => call.params);
  }

  client(): GitHubClient {
    const unused = async (): Promise<never> => Promise.reject(new Error("not used by these tests"));
    return {
      pulls: {
        list: async (params) => {
          const state = this.record("pulls.list", params);
          return { data: state.pulls.filter((pull) => params.head === undefined || `${params.owner}:${pull.head}` === params.head) };
        },
        listFiles: unused,
        create: async (params) => {
          const state = this.record("pulls.create", params);
          const number = 100 + state.pulls.length;
          const pull = {
            number,
            title: params.title,
            body: params.body,
            html_url: `https://github.com/${params.owner}/${params.repo}/pull/${number}`,
            state: "open",
            draft: params.draft,
            updated_at: "2026-12-19T20:00:00Z",
            merged_at: null,
            merge_commit_sha: null,
            labels: [],
            head: params.head,
            base: params.base,
          };
          state.pulls.push(pull);
          this.write(state);
          return { data: pull };
        },
        update: async (params) => {
          const state = this.record("pulls.update", params);
          const pull = state.pulls.find((candidate) => candidate.number === params.pull_number);
          if (pull === undefined) throw new Error(`no PR #${params.pull_number}`);
          Object.assign(pull, { title: params.title, body: params.body });
          this.write(state);
          return { data: pull };
        },
      },
      repos: { listPullRequestsAssociatedWithCommit: unused },
      issues: { listComments: unused, createComment: unused },
    };
  }

  adapter(stateRoot: string): GitHubAdapter {
    return new GitHubAdapter(this.client(), new Journal(stateRoot));
  }
}

/** The fake Omega CLI by absolute path (node + script), logging its calls to `log`. */
export function fakeOmega(log: string, ...extra: string[]): OmegaCli {
  return omegaCli({ command: process.execPath, args: [fixturePath("fake-omega.mjs"), "--fake-log", log, ...extra] });
}

export function omegaCalls(log: string): { subcommand: string; args: string[] }[] {
  try {
    return readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as { subcommand: string; args: string[] });
  } catch {
    return [];
  }
}
