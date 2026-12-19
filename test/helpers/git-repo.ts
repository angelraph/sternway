// Tiny real git repos in temp folders for adapter and crew tests.
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function git(dir: string, ...args: string[]): Promise<string> {
  return (await run("git", args, { cwd: dir })).stdout.trim();
}

/** `git init -b main` with a fixed identity and settings that make tests deterministic. */
export async function initRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await git(dir, "init", "-q", "-b", "main");
  for (const [key, value] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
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
