// `sternway verify [runs/<night>] [--json]`: runs the six checks on a committed night and prints the table (or JSON).
// GitHub is read only when PATIENT_REPO names the repository (GITHUB_TOKEN optional: public reads otherwise).
import { GitHubReader, createGitHubReadClient, type GitHubReadClient, type HeadPull, type RepoRef } from "../adapters/github.js";
import type { CliIo, Command, CommandHandler } from "../cli.js";
import { parseRepoRef } from "../workflow/night-crew.js";
import { latestNightDir, verifyNight, verifyTable, type OnlineChecker, type VerifyReport } from "./verify.js";

/** Reads every PR whose head is sternway/<cellId>, one cell after another. */
export function headPullsChecker(reader: Pick<GitHubReader, "listPullsByHead">, repo: RepoRef): OnlineChecker {
  return async (cellIds) => {
    const pulls = new Map<string, HeadPull[]>();
    for (const cell of cellIds) pulls.set(cell, await reader.listPullsByHead(repo, "sternway/" + cell));
    return { kind: "checked", pulls };
  };
}

export interface VerifyCommandDeps {
  io: CliIo;
  env?: NodeJS.ProcessEnv;
  runsRoot?: string;
  /** Tests pass a fake; by default Octokit, unauthenticated without GITHUB_TOKEN. */
  readClient?: GitHubReadClient;
}

function onlineChecker(deps: VerifyCommandDeps, env: NodeJS.ProcessEnv): OnlineChecker | undefined {
  const repo = env.PATIENT_REPO?.trim() ?? "";
  if (repo === "") return undefined;
  const client = deps.readClient ?? createGitHubReadClient(env.GITHUB_TOKEN?.trim());
  return headPullsChecker(new GitHubReader(client), parseRepoRef(repo));
}

/** The report as JSON; GitHub's PRs per cell become a plain object. */
export function reportJson(report: VerifyReport): string {
  const online = report.online.kind === "checked" ? { kind: "checked", pulls: Object.fromEntries(report.online.pulls) } : report.online;
  return JSON.stringify({ ...report, online }, null, 2) + "\n";
}

/** `sternway verify`: exit 0 when every required check passes, 1 when one fails or there is no night log to read. */
export function createVerifyHandler(deps: VerifyCommandDeps): CommandHandler {
  return async (command: Command) => {
    const io = deps.io;
    try {
      if (command.kind !== "verify") throw new Error(`not a verify command: ${command.kind}`);
      const env = deps.env ?? process.env;
      const dir = command.dir ?? (await latestNightDir(deps.runsRoot ?? "runs"));
      const report = await verifyNight(dir, { online: onlineChecker(deps, env) });
      io.out(command.json === true ? reportJson(report) : verifyTable(report));
      return report.ok ? 0 : 1;
    } catch (error) {
      io.err(`sternway verify: ${(error as Error).message}\n`);
      return 1;
    }
  };
}
