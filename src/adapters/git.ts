// Local git operations (simple-git): worktrees, cherry-pick, bisect, push to sternway/* only.
import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { simpleGit, type SimpleGit } from "simple-git";
import { assertBenchSonarPush, assertLocalBranch, assertSternwayBranch, branchForCell } from "../policy/branch-guard.js";
import type { CellId, LineName } from "../types.js";
import { committerEnv, gitWithIdentity, resolveGitIdentity, type GitIdentity } from "./git-identity.js";

export interface WorktreeRef {
  path: string;
  line: string;
  baseSha: string;
}

/** One conflict region of a file: the text between the markers on each side. */
export interface ConflictHunk {
  ours: string;
  theirs: string;
  /** Present only when the file was written with diff3/zdiff3 markers. */
  base?: string;
}

export interface CherryPickResult {
  clean: boolean;
  conflictedFiles: string[];
  /** Per conflicted file, its conflict hunks (empty for a delete/modify conflict). */
  hunks: Record<string, ConflictHunk[]>;
  /** HEAD after a clean pick. */
  headSha?: string;
  /** True when the pick stopped because its result is empty (the change is already on the branch); it was aborted. */
  empty?: true;
}

export type PushResult = "pushed" | "skipped";

function git(dir: string): SimpleGit {
  return simpleGit({ baseDir: dir });
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Full SHA of the commit `ref` names; throws when it names none. */
export async function resolveCommit(dir: string, ref: string): Promise<string> {
  return (await git(dir).raw(["rev-parse", "--verify", `${ref}^{commit}`])).trim();
}

/** Full SHA of the tree `ref` names. Two commits with the same tree changed nothing between them. */
export async function resolveTree(dir: string, ref: string): Promise<string> {
  return (await git(dir).raw(["rev-parse", "--verify", `${ref}^{tree}`])).trim();
}

// simple-git only rejects when git also writes to stderr, so `--quiet` probes would never fail:
// existence is read from output instead.
async function localBranchExists(dir: string, branch: string): Promise<boolean> {
  return (await git(dir).raw(["branch", "--list", branch])).trim() !== "";
}

/**
 * Adds (or reuses) the worktree of a cell at `<stateRoot>/worktrees/<cellId>` on the local branch
 * `sternway/<cellId>` (or `branchName`, a bench result branch). A new branch starts at `baseRef`; an existing one
 * keeps its commits.
 */
export async function ensureWorktree(
  repo: string,
  cellId: CellId,
  line: LineName,
  baseRef: string,
  stateRoot = "state",
  branchName?: string,
): Promise<WorktreeRef> {
  const branch = branchName ?? branchForCell(cellId);
  assertLocalBranch(branch);
  const path = resolve(stateRoot, "worktrees", cellId);
  const baseSha = await resolveCommit(repo, baseRef);

  if (await exists(path)) {
    const current = await currentBranch(path);
    if (current !== branch) {
      throw new Error(`worktree ${path} is on "${current}", expected "${branch}"`);
    }
    return { path, line, baseSha };
  }

  await git(repo).raw(["worktree", "prune"]);
  if (await localBranchExists(repo, branch)) {
    await git(repo).raw(["worktree", "add", path, branch]);
  } else {
    await git(repo).raw(["worktree", "add", "-b", branch, path, baseSha]);
  }
  return { path, line, baseSha };
}

/** Splits a file written with conflict markers into its hunks. */
export function parseConflictHunks(text: string): ConflictHunk[] {
  const hunks: ConflictHunk[] = [];
  let section: "none" | "ours" | "base" | "theirs" = "none";
  let ours: string[] = [];
  let base: string[] | undefined;
  let theirs: string[] = [];

  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("<<<<<<<")) {
      section = "ours";
      ours = [];
      base = undefined;
      theirs = [];
    } else if (section === "ours" && line.startsWith("|||||||")) {
      section = "base";
      base = [];
    } else if ((section === "ours" || section === "base") && line.startsWith("=======")) {
      section = "theirs";
    } else if (section === "theirs" && line.startsWith(">>>>>>>")) {
      const hunk: ConflictHunk = { ours: ours.join("\n"), theirs: theirs.join("\n") };
      if (base !== undefined) hunk.base = base.join("\n");
      hunks.push(hunk);
      section = "none";
    } else if (section === "ours") {
      ours.push(line);
    } else if (section === "base") {
      base?.push(line);
    } else if (section === "theirs") {
      theirs.push(line);
    }
  }
  return hunks;
}

async function conflictedFiles(worktree: string): Promise<string[]> {
  const out = await git(worktree).raw(["diff", "--name-only", "--diff-filter=U"]);
  return out
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter((name) => name !== "");
}

async function readHunks(worktree: string, file: string): Promise<ConflictHunk[]> {
  try {
    return parseConflictHunks(await readFile(join(worktree, file), "utf8"));
  } catch {
    return []; // deleted on one side: no markers to read
  }
}

/** True while a cherry-pick is stopped in the worktree (CHERRY_PICK_HEAD exists). */
export async function cherryPickInProgress(worktree: string): Promise<boolean> {
  const marker = (await git(worktree).raw(["rev-parse", "--git-path", "CHERRY_PICK_HEAD"])).trim();
  return exists(resolve(worktree, marker));
}

/** Abandons a stopped cherry-pick and restores the worktree to HEAD. */
export async function abortCherryPick(worktree: string): Promise<void> {
  if (await cherryPickInProgress(worktree)) {
    await git(worktree).raw(["cherry-pick", "--abort"]);
  }
}

/** A pick stopped with nothing unmerged and nothing staged: git's "The previous cherry-pick is now empty". */
async function pickIsEmpty(worktree: string): Promise<boolean> {
  if (!(await cherryPickInProgress(worktree))) return false;
  return nonEmptyLines(await git(worktree).raw(["diff", "--cached", "--name-only"])).length === 0;
}

export interface CherryPickOptions {
  /** "diff3" writes the common ancestor into each conflict, so hunks carry `base`. Default: git's own setting. */
  conflictStyle?: "diff3";
  /** The committer, set in the pick's own environment; the author stays the original one. Default: resolveGitIdentity(). */
  committer?: GitIdentity;
}

/**
 * `git cherry-pick -x <sha>` (with `-m 1` for a merge commit). On a conflict the pick stays
 * stopped so the files can be resolved; the result says so (clean: false) and the caller must
 * either commit the resolution or call abortCherryPick. A pick that stops because its result is empty
 * (the change is already there) is aborted and returned as `empty: true`. Any other failure is aborted and rethrown.
 * The committer identity goes into the environment of the pick alone, so no global git identity is needed.
 */
export async function cherryPick(worktree: string, sha: string, options: CherryPickOptions = {}): Promise<CherryPickResult> {
  const parents = (await git(worktree).raw(["rev-list", "--parents", "-n", "1", sha])).trim().split(/\s+/);
  const style = options.conflictStyle === undefined ? [] : ["-c", `merge.conflictStyle=${options.conflictStyle}`];
  const args = [...style, "cherry-pick", "-x", ...(parents.length > 2 ? ["-m", "1"] : []), sha];
  try {
    await gitWithIdentity(worktree, args, committerEnv(options.committer ?? resolveGitIdentity()));
  } catch (error) {
    const files = await conflictedFiles(worktree);
    if (files.length === 0) {
      const empty = await pickIsEmpty(worktree);
      await abortCherryPick(worktree);
      if (empty) return { clean: false, empty: true, conflictedFiles: [], hunks: {} };
      throw error;
    }
    const hunks: Record<string, ConflictHunk[]> = {};
    for (const file of files) hunks[file] = await readHunks(worktree, file);
    return { clean: false, conflictedFiles: files, hunks };
  }
  return { clean: true, conflictedFiles: [], hunks: {}, headSha: await resolveCommit(worktree, "HEAD") };
}

/**
 * The newest commit in `since..HEAD` whose message has the `-x` line for `sourceSha`
 * ("(cherry picked from commit <sha>)"), or undefined when the branch has no such pick.
 */
export async function findCherryPick(worktree: string, sourceSha: string, since: string): Promise<string | undefined> {
  return findCommitWithMessage(worktree, cherryPickLine(sourceSha), since);
}

/** The line `git cherry-pick -x` adds to the message of a pick of `sourceSha`. */
export function cherryPickLine(sourceSha: string): string {
  return `(cherry picked from commit ${sourceSha})`;
}

/** The newest commit in `since..HEAD` whose message contains `text` literally, or undefined. */
export async function findCommitWithMessage(worktree: string, text: string, since: string): Promise<string | undefined> {
  const out = await git(worktree).raw(["log", "--format=%H", "--fixed-strings", `--grep=${text}`, `${since}..HEAD`]);
  return nonEmptyLines(out)[0];
}

export interface CommitSubject {
  sha: string;
  subject: string;
}

/** Commits reachable from `ref` whose message contains `text` literally, newest first. */
export async function commitsWithText(dir: string, ref: string, text: string): Promise<CommitSubject[]> {
  const out = await git(dir).raw(["log", "--format=%H%x09%s", "--fixed-strings", `--grep=${text}`, ref]);
  return nonEmptyLines(out).map(toCommitSubject);
}

/** First-parent commits of `ref` committed at or after `iso` (ISO 8601), oldest first. */
export async function commitsSince(dir: string, ref: string, iso: string): Promise<CommitSubject[]> {
  const out = await git(dir).raw(["log", "--first-parent", "--reverse", `--since=${iso}`, "--format=%H%x09%s", ref]);
  return nonEmptyLines(out).map(toCommitSubject);
}

function toCommitSubject(line: string): CommitSubject {
  const tab = line.indexOf("\t");
  return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
}

/** The patch a commit made against its first parent (for a merge: everything the merged branch brought). */
export async function commitPatch(dir: string, sha: string): Promise<string> {
  return git(dir).raw(["diff", "--no-color", `${sha}^1`, sha]);
}

/** `git diff --numstat --no-renames <from> <to>`: per file added and deleted lines, renames as delete + add. */
export async function diffNumstat(dir: string, from: string, to: string): Promise<string> {
  return git(dir).raw(["diff", "--numstat", "--no-renames", from, to]);
}

/** Which of `paths` are files in the tree of `rev`. */
export async function filesAt(dir: string, rev: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  return new Set(nonEmptyLines(await git(dir).raw(["ls-tree", "-r", "--name-only", rev, "--", ...paths])));
}

/** The text of `path` at `rev`, or undefined when that tree has no such file. */
export async function readFileAt(dir: string, rev: string, path: string): Promise<string | undefined> {
  if (!(await filesAt(dir, rev, [path])).has(path)) return undefined;
  return git(dir).raw(["show", `${rev}:${path}`]);
}

/**
 * Adds `pattern` to the repository's local exclude file (info/exclude, shared by its worktrees) once,
 * so files Sternway keeps in a worktree neither show in `git status` nor are removed by `git clean`.
 */
export async function excludeLocally(worktree: string, pattern: string): Promise<void> {
  const path = resolve(worktree, (await git(worktree).raw(["rev-parse", "--git-path", "info/exclude"])).trim());
  let text = "";
  try {
    text = await readFile(path, "utf8");
  } catch {
    await mkdir(dirname(path), { recursive: true });
  }
  if (text.split(/\r?\n/).includes(pattern)) return;
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  await appendFile(path, `${separator}${pattern}\n`);
}

/** SHA of `refs/heads/<branch>` on the remote, or undefined when the branch does not exist. */
export async function remoteSha(repo: string, remote: string, branch: string): Promise<string | undefined> {
  const out = await git(repo).raw(["ls-remote", "--heads", remote, `refs/heads/${branch}`]);
  const sha = out.trim().split(/\s+/)[0];
  return sha === undefined || sha === "" ? undefined : sha;
}

export async function branchExists(repo: string, remote: string, branch: string): Promise<boolean> {
  return (await remoteSha(repo, remote, branch)) !== undefined;
}

/**
 * Pushes the worktree HEAD to `refs/heads/<branch>` on the remote. The branch guard runs first,
 * so a non-Sternway branch throws before git is called. Skips when the remote already has HEAD;
 * otherwise uses --force-with-lease against the SHA just observed.
 */
export async function push(worktree: string, branch: string, remote = "origin"): Promise<PushResult> {
  assertSternwayBranch(branch);
  return pushCommit(worktree, "HEAD", branch, remote);
}

/**
 * The bench's Sonar check only (bench.sonar enabled): pushes `ref` to `refs/heads/<branch>` where the branch is a
 * bench result branch or a replay branch. Cell branches and everything else are refused before git is called.
 */
export async function pushForBenchSonar(dir: string, ref: string, branch: string, remote = "origin"): Promise<PushResult> {
  assertBenchSonarPush(branch);
  return pushCommit(dir, ref, branch, remote);
}

async function pushCommit(dir: string, ref: string, branch: string, remote: string): Promise<PushResult> {
  const local = await resolveCommit(dir, ref);
  const current = await remoteSha(dir, remote, branch);
  if (current === local) return "skipped";
  const target = `refs/heads/${branch}`;
  await git(dir).raw(["push", `--force-with-lease=${target}:${current ?? ""}`, remote, `${local}:${target}`]);
  return "pushed";
}

/** Creates the local branch at `sha`, or checks that an existing one is still there. Guarded (assertLocalBranch). */
export async function ensureLocalBranch(repo: string, branch: string, sha: string): Promise<void> {
  assertLocalBranch(branch);
  const target = await resolveCommit(repo, sha);
  if (await localBranchExists(repo, branch)) {
    const at = await resolveCommit(repo, `refs/heads/${branch}`);
    if (at !== target) throw new Error(`local branch ${branch} is at ${at}, expected ${target}`);
    return;
  }
  await git(repo).raw(["branch", branch, target]);
}

/** The commit `ref` pointed at, following first parents, at or before `iso` (undefined when none). */
export async function firstParentAt(repo: string, ref: string, iso: string): Promise<string | undefined> {
  return nonEmptyLines(await git(repo).raw(["rev-list", "-1", "--first-parent", `--before=${iso}`, ref]))[0];
}

export interface CommitInfo {
  sha: string;
  /** Committer date, ISO 8601. */
  date: string;
  subject: string;
  body: string;
}

export async function commitInfo(repo: string, ref: string): Promise<CommitInfo> {
  const out = await git(repo).raw(["show", "-s", "--format=%H%x00%cI%x00%s%x00%b", ref]);
  const [sha = "", date = "", subject = "", ...body] = out.split("\0");
  return { sha: sha.trim(), date: date.trim(), subject, body: body.join("\0").trim() };
}

/** Clones `source` into `dest` once; later calls fetch branches and tags into the existing clone. */
export async function ensureClone(source: string, dest: string): Promise<string> {
  const path = resolve(dest);
  if (await exists(join(path, ".git"))) {
    await git(path).raw(["fetch", "-q", "--tags", "--force", "origin"]);
  } else {
    await simpleGit().raw(["clone", "-q", source, path]);
  }
  return path;
}

/** The branch checked out in `dir`, or "HEAD" when HEAD is detached. */
export async function currentBranch(dir: string): Promise<string> {
  return (await git(dir).raw(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
}

/** Checks out the local branch `branch`, discarding local changes first. */
export async function checkoutBranch(dir: string, branch: string): Promise<void> {
  await restoreWorktree(dir, "HEAD");
  await git(dir).raw(["checkout", "-q", branch]);
}

/** Detaches HEAD at `ref`, discarding local changes first. */
export async function checkoutDetached(dir: string, ref: string): Promise<string> {
  const sha = await resolveCommit(dir, ref);
  await restoreWorktree(dir, "HEAD");
  await git(dir).raw(["checkout", "-q", "--detach", sha]);
  return sha;
}

function nonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

export interface TagQuery {
  /** Only tags reachable from this ref. */
  mergedInto?: string;
  /** Only tags that contain this commit. */
  contains?: string;
  /** Version order of the tag names (git's `v:refname`). */
  order: "oldest-first" | "newest-first";
}

/** Tag names matching `pattern`, filtered and sorted by git. */
export async function listTags(dir: string, pattern: RegExp, query: TagQuery): Promise<string[]> {
  const args = ["tag", "--list", `--sort=${query.order === "newest-first" ? "-" : ""}v:refname`];
  if (query.mergedInto !== undefined) args.push("--merged", query.mergedInto);
  if (query.contains !== undefined) args.push("--contains", query.contains);
  return nonEmptyLines(await git(dir).raw(args)).filter((tag) => pattern.test(tag));
}

/** Number of commits reachable from `to` but not from `from`. */
export async function countCommits(dir: string, from: string, to: string): Promise<number> {
  return Number((await git(dir).raw(["rev-list", "--count", to, `^${from}`])).trim());
}

export type BisectState = { kind: "testing"; sha: string } | { kind: "found"; sha: string } | { kind: "ambiguous"; detail: string };

/**
 * Where the bisection stands, read from the refs git keeps under refs/bisect/ rather than from its
 * human-readable output, whose wording and stream differ between git versions. The candidates are the
 * commits reachable from refs/bisect/bad but from no refs/bisect/good-*; while one of them other than
 * bad is neither bad nor skipped, git has checked it out for testing. Undefined before bad is marked.
 */
async function readBisectState(dir: string): Promise<BisectState | undefined> {
  const refs = nonEmptyLines(await git(dir).raw(["for-each-ref", "--format=%(refname) %(objectname)", "refs/bisect/"]));
  let bad: string | undefined;
  const goods: string[] = [];
  const skipped = new Set<string>();
  for (const line of refs) {
    const [name = "", sha = ""] = line.split(" ");
    if (name === "refs/bisect/bad") bad = sha;
    else if (name.startsWith("refs/bisect/good-")) goods.push(sha);
    else if (name.startsWith("refs/bisect/skip-")) skipped.add(sha);
  }
  if (bad === undefined) return undefined;
  const candidates = nonEmptyLines(await git(dir).raw(["rev-list", bad, ...goods.map((sha) => `^${sha}`)]));
  if (candidates.some((sha) => sha !== bad && !skipped.has(sha))) return { kind: "testing", sha: await resolveCommit(dir, "HEAD") };
  if (candidates.length <= 1) return { kind: "found", sha: bad };
  return { kind: "ambiguous", detail: `only skipped commits left to test; the first bad commit is one of ${candidates.join(", ")}` };
}

/** Runs one bisect command and reports where the bisection stands afterwards. */
async function bisectStep(dir: string, args: string[]): Promise<BisectState> {
  try {
    await git(dir).raw(["bisect", ...args]);
  } catch (error) {
    // Some git versions exit non-zero once only skipped commits are left; the refs still tell.
    const state = await readBisectState(dir);
    if (state?.kind === "ambiguous" || state?.kind === "found") return state;
    throw error;
  }
  return (await readBisectState(dir)) ?? { kind: "testing", sha: await resolveCommit(dir, "HEAD") };
}

export function bisectStart(dir: string, bad: string, good: string): Promise<BisectState> {
  return bisectStep(dir, ["start", bad, good]);
}

export function bisectMark(dir: string, verdict: "good" | "bad" | "skip", sha: string): Promise<BisectState> {
  return bisectStep(dir, [verdict, sha]);
}

/** Replays a log written from `git bisect log`; the bisection continues where it stopped. */
export function bisectReplay(dir: string, logPath: string): Promise<BisectState> {
  return bisectStep(dir, ["replay", logPath]);
}

export async function bisectLog(dir: string): Promise<string> {
  return git(dir).raw(["bisect", "log"]);
}

/** Ends any bisection and returns to the branch it started from (a no-op when none runs). */
export async function bisectReset(dir: string): Promise<void> {
  await git(dir).raw(["bisect", "reset"]);
}

/** Brings only `paths` from commit `sha` into the worktree (and index). */
export async function checkoutFiles(worktree: string, sha: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  await git(worktree).raw(["checkout", sha, "--", ...paths]);
}

/**
 * Puts the worktree back at `sha` with nothing left over: index and tracked files reset, untracked
 * files and folders removed (ignored files such as node_modules are kept).
 */
export async function restoreWorktree(worktree: string, sha: string): Promise<void> {
  await git(worktree).raw(["reset", "-q", "--hard", sha]);
  await git(worktree).raw(["clean", "-q", "-f", "-d"]);
}
