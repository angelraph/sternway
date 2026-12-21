// Tiny real git repos in temp folders for adapter and crew tests.
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { authorAndCommitterEnv } from "../../src/adapters/git-identity.js";

const run = promisify(execFile);

/** The fixtures' commit identity, set in each git call's environment so no global (or repo) user.name is needed. */
export const TEST_GIT_IDENTITY_ENV = authorAndCommitterEnv({ name: "Test", email: "test@example.com" });

/**
 * Runs `fn` with git's global and system config pointed at nothing (HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL at an
 * empty folder and file, GIT_CONFIG_NOSYSTEM), as on a CI runner or a fresh VPS without user.name/user.email.
 */
export async function withoutGlobalGitConfig<T>(emptyDir: string, fn: () => Promise<T>): Promise<T> {
  await mkdir(emptyDir, { recursive: true });
  const globalFile = join(emptyDir, "gitconfig");
  await writeFile(globalFile, "");
  const isolated = { HOME: emptyDir, USERPROFILE: emptyDir, XDG_CONFIG_HOME: emptyDir, GIT_CONFIG_GLOBAL: globalFile, GIT_CONFIG_NOSYSTEM: "1" };
  const saved = { ...process.env };
  Object.assign(process.env, isolated);
  try {
    return await fn();
  } finally {
    process.env = saved;
  }
}

export async function git(dir: string, ...args: string[]): Promise<string> {
  return (await run("git", args, { cwd: dir, env: { ...process.env, ...TEST_GIT_IDENTITY_ENV } })).stdout.trim();
}

/** `git init -b main` with settings that make tests deterministic (the identity comes from TEST_GIT_IDENTITY_ENV). */
export async function initRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await git(dir, "init", "-q", "-b", "main");
  for (const [key, value] of [
    ["core.autocrlf", "false"],
    ["merge.conflictStyle", "merge"],
    ["commit.gpgsign", "false"],
  ] as const) {
    await git(dir, "config", key, value);
  }
}

/** Writes the files (creating folders), commits them and returns the new HEAD. */
export async function commitFiles(dir: string, files: Record<string, string>, message: string): Promise<string> {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), text);
    await git(dir, "add", file);
  }
  await git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

export async function commitFile(dir: string, file: string, text: string, message: string): Promise<string> {
  return commitFiles(dir, { [file]: text }, message);
}
