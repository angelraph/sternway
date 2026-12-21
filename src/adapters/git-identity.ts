// The identity Sternway's commits carry. Every git command that creates a commit gets it through the environment of
// that one child process (GIT_AUTHOR_* / GIT_COMMITTER_*), so it never depends on a global user.name/user.email and
// no git config file is ever written.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

export interface GitIdentity {
  name: string;
  email: string;
}

/** Used when neither the environment nor `.sternway.yml` (`git.identity`) names one. */
export const DEFAULT_GIT_IDENTITY: Readonly<GitIdentity> = { name: "Sternway", email: "sternway@users.noreply.github.com" };

/** Environment overrides; they win over `git.identity` in `.sternway.yml`. */
export const GIT_IDENTITY_ENV = { name: "STERNWAY_GIT_NAME", email: "STERNWAY_GIT_EMAIL" } as const;

function firstSet(...values: (string | undefined)[]): string | undefined {
  return values.map((value) => value?.trim()).find((value) => value !== undefined && value !== "");
}

/** The identity to commit under: STERNWAY_GIT_NAME/STERNWAY_GIT_EMAIL, else `configured`, else DEFAULT_GIT_IDENTITY. */
export function resolveGitIdentity(configured?: Partial<GitIdentity>, env: NodeJS.ProcessEnv = process.env): GitIdentity {
  return {
    name: firstSet(env[GIT_IDENTITY_ENV.name], configured?.name) ?? DEFAULT_GIT_IDENTITY.name,
    email: firstSet(env[GIT_IDENTITY_ENV.email], configured?.email) ?? DEFAULT_GIT_IDENTITY.email,
  };
}

/** Committer only: a cherry-pick keeps the original author (the `-x` provenance) and records Sternway as committer. */
export function committerEnv(identity: GitIdentity): Record<string, string> {
  return { GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email };
}

/** Author and committer, for a commit Sternway (or Tirion working for it) writes itself. */
export function authorAndCommitterEnv(identity: GitIdentity): Record<string, string> {
  return { GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, ...committerEnv(identity) };
}

let cachedGitPath: string | undefined;

/** git's absolute path, found once on PATH (absolute entries only), so commands never resolve it through PATH. */
export function gitExecutablePath(env: NodeJS.ProcessEnv = process.env): string {
  if (cachedGitPath !== undefined) return cachedGitPath;
  const name = process.platform === "win32" ? "git.exe" : "git";
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (dir === "" || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return (cachedGitPath = candidate);
  }
  throw new Error("git not found on PATH");
}

const run = promisify(execFile);

/**
 * Runs one commit-creating git command in `dir` with `identityEnv` added to that child's environment only.
 * (simple-git drops inherited GIT_* variables and refuses explicit ones next to guarded keys, so these run directly.)
 */
export async function gitWithIdentity(dir: string, args: readonly string[], identityEnv: Record<string, string>): Promise<string> {
  const { stdout } = await run(gitExecutablePath(), [...args], {
    cwd: dir,
    env: { ...process.env, ...identityEnv },
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}
