// `sternway audit`: builds the audit's inputs from the environment (PATIENT_REPO, optional GITHUB_TOKEN,
// STERNWAY_SOURCE_REPO, STERNWAY_CONFIG), runs it and prints the headline. GitHub is only read, never written.
import { join } from "node:path";
import { ensureClone } from "../adapters/git.js";
import { GitHubAdapter, GitHubReader, createGitHubClient, createGitHubReadClient, type GitHubClient, type GitHubReadClient, type RepoRef } from "../adapters/github.js";
import { tryResolve } from "../bench/local.js";
import type { CliIo, Command, CommandHandler } from "../cli.js";
import type { SternwayConfig } from "../config.js";
import { testFilesOf, toFix } from "../crew/harbormaster.js";
import type { CommandRunner } from "../crew/surveyor.js";
import { Journal } from "../durability/journal.js";
import type { Fix } from "../types.js";
import { parseRepoRef, readCrewConfig } from "../workflow/night-crew.js";
import { auditHeadline } from "./report.js";
import { auditStateRoot, runAudit, type FixLister, type LinePullsReader } from "./audit.js";

/** Fixes from the GitHub API (labels and title prefixes, as the Harbormaster selects them); merges missing from the clone are noted. */
export function apiFixLister(github: Pick<GitHubAdapter, "listMergedPrs">, repo: RepoRef, config: SternwayConfig, clone: string): FixLister {
  return async (sinceIso) => {
    const fixes: Fix[] = [];
    const notes: string[] = [];
    for (const pr of await github.listMergedPrs(repo, config.source, sinceIso, config.select)) {
      if ((await tryResolve(clone, pr.mergeSha)) === undefined) {
        notes.push(`PR #${pr.number}: its merge commit ${pr.mergeSha} is not in the clone; skipped`);
        continue;
      }
      fixes.push(toFix(pr, testFilesOf(pr.files, config.tests.testGlobs)));
    }
    return { fixes, from: "api", notes };
  };
}

/** Merged PRs into a line from the read-only GitHub reader. */
export function readerPulls(reader: GitHubReader, repo: RepoRef): LinePullsReader {
  return (line, notBefore) => reader.listMergedPullsInto(repo, line, notBefore);
}

export interface AuditCommandDeps {
  io: CliIo;
  env?: NodeJS.ProcessEnv;
  stateRoot?: string;
  runsRoot?: string;
  runner?: CommandRunner;
  now?: () => Date;
  /** Tests pass fakes; by default Octokit, and only when GITHUB_TOKEN is set. */
  client?: GitHubClient;
  readClient?: GitHubReadClient;
}

/** `sternway audit`: exit 0 once audit.json and audit.md are written (whatever they say), 1 on an error. */
export function createAuditHandler(deps: AuditCommandDeps): CommandHandler {
  return async (command: Command) => {
    const io = deps.io;
    try {
      if (command.kind !== "audit") throw new Error(`not an audit command: ${command.kind}`);
      const env = deps.env ?? process.env;
      env.GIT_TERMINAL_PROMPT = "0";
      env.GCM_INTERACTIVE = "never";
      const stateRoot = deps.stateRoot ?? "state";
      const repoRef = parseRepoRef(env.PATIENT_REPO?.trim() ?? "");
      const sourceRepo = env.STERNWAY_SOURCE_REPO?.trim() || `https://github.com/${repoRef.owner}/${repoRef.repo}.git`;
      io.err(`audit: cloning ${sourceRepo}\n`);
      const clone = await ensureClone(sourceRepo, join(auditStateRoot(stateRoot), "clone"));
      const config = await readCrewConfig(env, clone);
      const token = env.GITHUB_TOKEN?.trim() ?? "";
      const online = token !== "" || deps.client !== undefined;
      const github = online ? new GitHubAdapter(deps.client ?? createGitHubClient(token), new Journal(auditStateRoot(stateRoot))) : undefined;
      const reader = online ? new GitHubReader(deps.readClient ?? createGitHubReadClient(token)) : undefined;
      const result = await runAudit(
        { since: command.since, lines: command.lines, limit: command.limit, only: command.only, queue: command.queue },
        {
          config,
          clone,
          repoRef,
          stateRoot,
          runsRoot: deps.runsRoot ?? "runs",
          listFixes: github === undefined ? undefined : apiFixLister(github, repoRef, config, clone),
          pullsInto: reader === undefined ? undefined : readerPulls(reader, repoRef),
          runner: deps.runner,
          now: deps.now,
          progress: io.err,
        },
      );
      if (!online) io.err("audit: GITHUB_TOKEN is not set: fixes came from git history and merged backport PRs were not looked up\n");
      const queued = result.queued.length === 0 ? "" : `queued for the night: ${result.queued.join(", ")}\n`;
      io.out(`${auditHeadline(result.file)}\n${result.jsonPath}\n${result.mdPath}\n${queued}`);
      return 0;
    } catch (error) {
      io.err(`sternway audit: ${(error as Error).message}\n`);
      return 1;
    }
  };
}
