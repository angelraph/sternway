import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  abortCherryPick,
  branchExists,
  checkoutFiles,
  cherryPick,
  cherryPickInProgress,
  ensureWorktree,
  parseConflictHunks,
  push,
  remoteSha,
  resolveCommit,
  restoreWorktree,
} from "../../src/adapters/git.js";
import { DEFAULT_GIT_IDENTITY } from "../../src/adapters/git-identity.js";
import { BranchGuardError } from "../../src/policy/branch-guard.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";
import { commitFile, git, initRepo, withoutGlobalGitConfig } from "../helpers/git-repo.js";

let root: string;
let repo: string;
let state: string;
let conflictingFix: string;
let cleanFix: string;

beforeAll(async () => {
  root = await makeTempDir("git");
  repo = join(root, "repo");
  state = join(root, "state");
  const origin = join(root, "origin.git");
  await git(root, "init", "-q", "--bare", origin);
  await initRepo(repo);
  await git(repo, "remote", "add", "origin", origin);
  await commitFile(repo, "a.txt", "one\ntwo\nthree\n", "base");
  await git(repo, "branch", "5.x");
  conflictingFix = await commitFile(repo, "a.txt", "one\nmain-fix\nthree\n", "fix: a");
  cleanFix = await commitFile(repo, "b.txt", "new file\n", "fix: b");
  await git(repo, "checkout", "-q", "5.x");
  await commitFile(repo, "a.txt", "one\nline-change\nthree\n", "line change");
  await git(repo, "checkout", "-q", "main");
}, 60_000);

afterAll(async () => {
  await removeTempDir(root);
});

describe("git adapter", { timeout: 30_000 }, () => {
  it("adds a worktree on sternway/<cellId> at the base and reuses it", async () => {
    const lineSha = await git(repo, "rev-parse", "5.x");
    const first = await ensureWorktree(repo, "sw-1-5.x", "5.x", "5.x", state);
    expect(first).toEqual({ path: join(state, "worktrees", "sw-1-5.x"), line: "5.x", baseSha: lineSha });
    expect(await git(first.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("sternway/sw-1-5.x");
    expect(await ensureWorktree(repo, "sw-1-5.x", "5.x", "5.x", state)).toEqual(first);
  });

  it("re-adds a removed worktree on its existing branch, keeping its commits", async () => {
    const wt = await ensureWorktree(repo, "sw-2-5.x", "5.x", "5.x", state);
    const head = await commitFile(wt.path, "c.txt", "c\n", "work");
    await git(repo, "worktree", "remove", "--force", wt.path);
    const again = await ensureWorktree(repo, "sw-2-5.x", "5.x", "5.x", state);
    expect(await git(again.path, "rev-parse", "HEAD")).toBe(head);
  });

  it("refuses a worktree folder that is on another branch", async () => {
    await git(repo, "worktree", "add", "-q", "-b", "other", join(state, "worktrees", "sw-3-5.x"), "5.x");
    await expect(ensureWorktree(repo, "sw-3-5.x", "5.x", "5.x", state)).rejects.toThrow(/expected "sternway\/sw-3-5.x"/);
  });

  it("cherry-picks cleanly with -x, then reports a real conflict with its hunks and aborts it", async () => {
    const wt = await ensureWorktree(repo, "sw-4-5.x", "5.x", "5.x", state);

    const clean = await cherryPick(wt.path, cleanFix);
    expect(clean).toMatchObject({ clean: true, conflictedFiles: [], hunks: {} });
    expect(clean.headSha).toBe(await git(wt.path, "rev-parse", "HEAD"));
    expect(await git(wt.path, "log", "-1", "--format=%B")).toContain(`(cherry picked from commit ${cleanFix})`);

    const conflict = await cherryPick(wt.path, conflictingFix);
    expect(conflict).toEqual({
      clean: false,
      conflictedFiles: ["a.txt"],
      hunks: { "a.txt": [{ ours: "line-change", theirs: "main-fix" }] },
    });
    expect(await cherryPickInProgress(wt.path)).toBe(true);

    await abortCherryPick(wt.path);
    expect(await cherryPickInProgress(wt.path)).toBe(false);
    expect(await readFile(join(wt.path, "a.txt"), "utf8")).toBe("one\nline-change\nthree\n");
    await abortCherryPick(wt.path); // nothing in progress: a no-op
  });

  it("cherry-picks with no global git identity: Sternway commits, the original author stays, no config is written", async () => {
    await withoutGlobalGitConfig(join(root, "empty-home"), async () => {
      const wt = await ensureWorktree(repo, "sw-9-5.x", "5.x", "5.x", state);
      expect(await cherryPick(wt.path, cleanFix)).toMatchObject({ clean: true });
      expect(await git(wt.path, "log", "-1", "--format=%an <%ae>|%cn <%ce>")).toBe(`Test <test@example.com>|${DEFAULT_GIT_IDENTITY.name} <${DEFAULT_GIT_IDENTITY.email}>`);

      const bot = { name: "Night Bot", email: "bot@example.org" };
      const other = await ensureWorktree(repo, "sw-10-5.x", "5.x", "5.x", state);
      await cherryPick(other.path, cleanFix, { committer: bot });
      expect(await git(other.path, "log", "-1", "--format=%cn <%ce>")).toBe("Night Bot <bot@example.org>");
    });
    expect(await readFile(join(repo, ".git", "config"), "utf8")).not.toMatch(/^\s*(\[user\]|name\s*=|email\s*=)/m);
  });

  it("aborts and rethrows a failed pick that has no conflicted files and is not empty", async () => {
    const wt = await ensureWorktree(repo, "sw-5-5.x", "5.x", "5.x", state);
    await writeFile(join(wt.path, "b.txt"), "in the way\n"); // an untracked file the pick would overwrite
    await expect(cherryPick(wt.path, cleanFix)).rejects.toThrow();
    expect(await cherryPickInProgress(wt.path)).toBe(false);
    expect(await readFile(join(wt.path, "b.txt"), "utf8")).toBe("in the way\n");
  });

  it("aborts a pick whose result is empty and reports it, leaving the branch where it was", async () => {
    const wt = await ensureWorktree(repo, "sw-11-5.x", "5.x", "5.x", state);
    await cherryPick(wt.path, cleanFix);
    const head = await git(wt.path, "rev-parse", "HEAD");
    expect(await cherryPick(wt.path, cleanFix)).toEqual({ clean: false, empty: true, conflictedFiles: [], hunks: {} });
    expect(await cherryPickInProgress(wt.path)).toBe(false);
    expect(await git(wt.path, "rev-parse", "HEAD")).toBe(head);
    expect(await git(wt.path, "status", "--porcelain")).toBe("");
  });

  it("pushes with a lease, then skips when the remote already has HEAD", async () => {
    const wt = await ensureWorktree(repo, "sw-6-5.x", "5.x", "5.x", state);
    const branch = "sternway/sw-6-5.x";
    expect(await branchExists(wt.path, "origin", branch)).toBe(false);
    expect(await push(wt.path, branch)).toBe("pushed");
    expect(await remoteSha(wt.path, "origin", branch)).toBe(await git(wt.path, "rev-parse", "HEAD"));
    expect(await push(wt.path, branch)).toBe("skipped");

    await commitFile(wt.path, "d.txt", "d\n", "more");
    expect(await push(wt.path, branch, "origin")).toBe("pushed");
    expect(await branchExists(repo, "origin", branch)).toBe(true);
  });

  it("refuses to push a non-Sternway branch before calling git", async () => {
    const wt = await ensureWorktree(repo, "sw-7-5.x", "5.x", "5.x", state);
    await expect(push(wt.path, "main")).rejects.toBeInstanceOf(BranchGuardError);
    await expect(push(wt.path, "5.x", "no-such-remote")).rejects.toBeInstanceOf(BranchGuardError);
    await expect(push(wt.path, "feature/x", "no-such-remote")).rejects.toBeInstanceOf(BranchGuardError);
    await expect(push(wt.path, "sternway/bench-b-1", "no-such-remote")).rejects.toBeInstanceOf(BranchGuardError);
    expect(await branchExists(repo, "origin", "main")).toBe(false);
  });

  it("checks out only the given paths from a commit", async () => {
    const wt = await ensureWorktree(repo, "sw-8-5.x", "5.x", "5.x", state);
    await checkoutFiles(wt.path, cleanFix, []);
    await checkoutFiles(wt.path, cleanFix, ["b.txt"]);
    expect(await readFile(join(wt.path, "b.txt"), "utf8")).toBe("new file\n");
    expect(await readFile(join(wt.path, "a.txt"), "utf8")).toBe("one\nline-change\nthree\n");
    expect(await git(wt.path, "diff", "--cached", "--name-only")).toBe("b.txt");
  });

  it("restores a worktree to a commit, dropping staged, changed and untracked files", async () => {
    const wt = await ensureWorktree(repo, "sw-9-5.x", "5.x", "5.x", state);
    await checkoutFiles(wt.path, cleanFix, ["b.txt"]);
    await writeFile(join(wt.path, "a.txt"), "dirty\n");
    await writeFile(join(wt.path, "stray.txt"), "stray\n");
    await restoreWorktree(wt.path, wt.baseSha);
    expect(await git(wt.path, "status", "--porcelain")).toBe("");
    expect(await resolveCommit(wt.path, "HEAD")).toBe(wt.baseSha);
  });
});

describe("parseConflictHunks", () => {
  it("reads several hunks, with the diff3 base when present", () => {
    const text = [
      "keep",
      "<<<<<<< HEAD",
      "a1",
      "a2",
      "=======",
      "b1",
      ">>>>>>> abc",
      "middle",
      "<<<<<<< HEAD",
      "x",
      "||||||| base",
      "o",
      "=======",
      "y",
      ">>>>>>> abc",
      "",
    ].join("\r\n");
    expect(parseConflictHunks(text)).toEqual([
      { ours: "a1\na2", theirs: "b1" },
      { ours: "x", base: "o", theirs: "y" },
    ]);
  });

  it("returns no hunks for a file without markers", () => {
    expect(parseConflictHunks("plain\n=======\ntext\n")).toEqual([]);
  });
});
