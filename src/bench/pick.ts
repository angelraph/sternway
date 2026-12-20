// `sternway bench pick` and `sternway bench pick-advisories`: build the case files from the GitHub API
// (docs/BENCH.md "Picking cases" and Track 2). Read-only; deterministic for the same API answers.
import type { GitHubReader, MergedPull, RepoRef, SecurityAdvisory } from "../adapters/github.js";
import { DEFAULT_TEST_GLOBS } from "../config.js";
import { matchesAnyGlob } from "../policy/glob.js";
import { assignSplits, type AdvisoryLine, type BenchCase, type TraceCase } from "./cases.js";
import { parseRange } from "./semver.js";

// ---------------------------------------------------------------- pure helpers

const MAX_PR_DIGITS = 7;

function isDigit(char: string): boolean {
  return char >= "0" && char <= "9";
}

function isWordChar(char: string): boolean {
  return isDigit(char) || (char >= "a" && char <= "z") || (char >= "A" && char <= "Z") || char === "_";
}

/** Every `#NNNN` PR reference in the text, in order. A '#' glued to a word (e.g. "abc#12") is not one. */
export function prReferences(text: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf("#"); at !== -1; at = text.indexOf("#", at + 1)) {
    if (at > 0 && isWordChar(text.charAt(at - 1))) continue;
    let end = at + 1;
    while (end < text.length && isDigit(text.charAt(end)) && end - at <= MAX_PR_DIGITS) end++;
    if (end === at + 1 || isWordChar(text.charAt(end))) continue;
    found.push(Number(text.slice(at + 1, end)));
  }
  return found;
}

/** The source PR of a backport: the first reference in its title, else in its body; never the PR itself. */
export function sourceReferenceOf(pull: Pick<MergedPull, "number" | "title" | "body">): number | undefined {
  const other = (refs: number[]): number | undefined => refs.find((ref) => ref !== pull.number);
  return other(prReferences(pull.title)) ?? other(prReferences(pull.body));
}

export function isBackportTitle(title: string): boolean {
  return title.toLowerCase().includes("backport");
}

/** github-actions[bot] and every other `[bot]` account (or an author GitHub types as Bot). */
export function isBotAuthor(pull: Pick<MergedPull, "author" | "authorType">): boolean {
  return pull.authorType === "Bot" || pull.author.endsWith("[bot]");
}

export function isFixTitle(title: string): boolean {
  const lower = title.trim().toLowerCase();
  return lower.startsWith("fix:") || lower.startsWith("fix(");
}

const byNumber = (a: { number: number }, b: { number: number }): number => a.number - b.number;

export interface FixLinks {
  commits: string[];
  pulls: number[];
}

function readWhile(text: string, from: number, accept: (char: string) => boolean, max: number): string {
  let end = from;
  while (end < text.length && end - from < max && accept(text.charAt(end))) end++;
  return text.slice(from, end);
}

const isHex = (char: string): boolean => isDigit(char) || (char >= "a" && char <= "f");

/** Links to `github.com/<owner>/<repo>/commit/<sha>` and `/pull/<n>` of this repo in the text (case-insensitive). */
export function findFixLinks(text: string, repo: RepoRef): FixLinks {
  const lower = text.toLowerCase();
  const prefix = `github.com/${repo.owner}/${repo.repo}/`.toLowerCase();
  const links: FixLinks = { commits: [], pulls: [] };
  for (let at = lower.indexOf(prefix); at !== -1; at = lower.indexOf(prefix, at + prefix.length)) {
    const rest = at + prefix.length;
    if (lower.startsWith("commit/", rest)) {
      const sha = readWhile(lower, rest + "commit/".length, isHex, 40);
      if (sha.length >= 7 && !links.commits.includes(sha)) links.commits.push(sha);
    } else if (lower.startsWith("pull/", rest)) {
      const digits = readWhile(lower, rest + "pull/".length, isDigit, MAX_PR_DIGITS);
      if (digits !== "" && !links.pulls.includes(Number(digits))) links.pulls.push(Number(digits));
    }
  }
  return links;
}

/** The release line a range is about, as `<major>.x`: its lower bound's major, else its upper bound's. */
export function lineForRange(range: string): string | undefined {
  const parsed = parseRange(range);
  const set = parsed?.[0];
  if (set === undefined) return undefined;
  const lower = set.find((comparator) => comparator.op === ">=" || comparator.op === ">" || comparator.op === "=");
  const bound = lower ?? set[0];
  return bound === undefined ? undefined : `${bound.version.major}.x`;
}

/** Per line, the advisory's vulnerable range and patched versions for the package; ranges of one line join with ||. */
export function advisoryLines(advisory: SecurityAdvisory, packageName: string): AdvisoryLine[] {
  const lines = new Map<string, AdvisoryLine>();
  for (const vulnerability of advisory.vulnerabilities ?? []) {
    const range = vulnerability.vulnerable_version_range;
    if (vulnerability.package?.name !== packageName || range === null || range.trim() === "") continue;
    const line = lineForRange(range);
    if (line === undefined) continue;
    const patched = vulnerability.patched_versions ?? vulnerability.first_patched_version ?? null;
    const known = lines.get(line);
    lines.set(line, {
      line,
      vulnerableRange: known === undefined ? range : `${known.vulnerableRange} || ${range}`,
      patchedVersions: known?.patchedVersions ?? patched,
    });
  }
  return [...lines.values()].sort((a, b) => a.line.localeCompare(b.line));
}

// ---------------------------------------------------------------- BackportBench cases

export interface PickOptions {
  repo: RepoRef;
  line: string;
  /** The branch fixes land on first (where "none" cases come from). */
  source: string;
  hand: number;
  bot: number;
  none: number;
  dev: number;
}

export interface PickResult<T> {
  cases: T[];
  /** Why candidates were left out, for the command's output. */
  skipped: string[];
}

interface Backport {
  pull: MergedPull;
  sourcePr: number;
  kind: "hand" | "bot";
}

/** Backport PRs into the line, one per source PR (the earliest), in PR number order. */
function backportsOf(pulls: readonly MergedPull[], skipped: string[]): Backport[] {
  const seen = new Set<number>();
  const result: Backport[] = [];
  for (const pull of [...pulls].sort(byNumber)) {
    const sourcePr = sourceReferenceOf(pull);
    if (sourcePr === undefined) {
      skipped.push(`#${pull.number}: no #NNNN source reference in its title or body`);
      continue;
    }
    if (seen.has(sourcePr)) continue;
    seen.add(sourcePr);
    result.push({ pull, sourcePr, kind: isBotAuthor(pull) ? "bot" : "hand" });
  }
  return result;
}

async function backportCase(reader: GitHubReader, options: PickOptions, backport: Backport, skipped: string[]): Promise<{ item: Omit<BenchCase, "split">; mergedAt: string } | undefined> {
  const source = await reader.getMergedPull(options.repo, backport.sourcePr);
  if (source === undefined) {
    skipped.push(`#${backport.pull.number}: source PR #${backport.sourcePr} is not merged`);
    return undefined;
  }
  const preBackportSha = await reader.firstParent(options.repo, backport.pull.mergeSha);
  const item: Omit<BenchCase, "split"> = {
    id: `b-${backport.sourcePr}`,
    kind: backport.kind,
    sourcePr: backport.sourcePr,
    sourceMergeSha: source.mergeSha,
    line: options.line,
    humanBackportPr: backport.pull.number,
    humanBackportMergeSha: backport.pull.mergeSha,
    ...(preBackportSha === undefined ? {} : { preBackportSha }),
  };
  return { item, mergedAt: source.mergedAt };
}

/** Merged fix PRs on the source branch inside [from, to] that no backport PR references. */
async function noneCases(reader: GitHubReader, options: PickOptions, window: { from: string; to: string }, referenced: ReadonlySet<number>): Promise<Omit<BenchCase, "split">[]> {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  const pulls = await reader.listMergedPullsInto(options.repo, options.source, window.from);
  return pulls
    .filter((pull) => isFixTitle(pull.title) && !referenced.has(pull.number) && Date.parse(pull.mergedAt) >= from && Date.parse(pull.mergedAt) <= to)
    .sort(byNumber)
    .slice(-options.none)
    .map((pull) => ({ id: `n-${pull.number}`, kind: "none", sourcePr: pull.number, sourceMergeSha: pull.mergeSha, line: options.line }));
}

/** Builds the BackportBench cases (docs/BENCH.md "Picking cases"); the newest of each kind up to its count. */
export async function pickBackportCases(reader: GitHubReader, options: PickOptions): Promise<PickResult<BenchCase>> {
  const skipped: string[] = [];
  const pulls = (await reader.listMergedPullsInto(options.repo, options.line)).filter((pull) => isBackportTitle(pull.title));
  const referenced = new Set(pulls.flatMap((pull) => [...prReferences(pull.title), ...prReferences(pull.body)]));
  const backports = backportsOf(pulls, skipped);
  const chosen = [...backports.filter((b) => b.kind === "hand").slice(-options.hand), ...backports.filter((b) => b.kind === "bot").slice(-options.bot)];

  const picked: { item: Omit<BenchCase, "split">; mergedAt: string }[] = [];
  for (const backport of chosen) {
    const found = await backportCase(reader, options, backport, skipped);
    if (found !== undefined) picked.push(found);
  }
  const cases: Omit<BenchCase, "split">[] = picked.map((entry) => entry.item);
  const dates = picked.map((item) => item.mergedAt).sort((a, b) => Date.parse(a) - Date.parse(b));
  const [from] = dates;
  const to = dates.at(-1);
  if (from !== undefined && to !== undefined && options.none > 0) {
    cases.push(...(await noneCases(reader, options, { from, to }, referenced)));
  } else if (options.none > 0) {
    skipped.push("no backported case, so no date window for the not-backported cases");
  }
  cases.sort((a, b) => a.sourcePr - b.sourcePr);
  return { cases: assignSplits(cases, options.dev), skipped };
}

// ---------------------------------------------------------------- TraceBench cases

export interface AdvisoryPickOptions {
  repo: RepoRef;
  packageName: string;
  source: string;
  controls: number;
  /** Control fixes are looked for among PRs merged after this date. */
  controlsSince: string;
}

async function advisoryFix(reader: GitHubReader, repo: RepoRef, advisory: SecurityAdvisory): Promise<{ fixPr: number; fixCommit: string } | undefined> {
  const links = findFixLinks([advisory.description ?? "", ...(advisory.references ?? [])].join("\n"), repo);
  const [commit] = links.commits;
  const [pull] = links.pulls;
  if (commit !== undefined) {
    const [owner] = await reader.listPullsForCommit(repo, commit);
    const fixPr = owner?.number ?? pull;
    return fixPr === undefined ? undefined : { fixPr, fixCommit: commit };
  }
  if (pull === undefined) return undefined;
  const merged = await reader.getMergedPull(repo, pull);
  return merged === undefined ? undefined : { fixPr: pull, fixCommit: merged.mergeSha };
}

async function controlCases(reader: GitHubReader, options: AdvisoryPickOptions, exclude: ReadonlySet<number>): Promise<TraceCase[]> {
  const pulls = (await reader.listMergedPullsInto(options.repo, options.source, options.controlsSince))
    .filter((pull) => isFixTitle(pull.title) && !exclude.has(pull.number) && Date.parse(pull.mergedAt) >= Date.parse(options.controlsSince))
    .sort((a, b) => b.number - a.number);
  const controls: TraceCase[] = [];
  for (const pull of pulls) {
    if (controls.length >= options.controls) break;
    const files = await reader.listPullFileNames(options.repo, pull.number);
    if (!files.some((file) => matchesAnyGlob(file, DEFAULT_TEST_GLOBS))) continue;
    controls.push({ id: `c-${pull.number}`, kind: "control", fixPr: pull.number, fixCommit: pull.mergeSha, lines: [] });
  }
  return controls.sort((a, b) => a.fixPr - b.fixPr);
}

/** Published advisories with a linked fix (and ranges for the package), plus up to `controls` non-security fixes. */
export async function pickAdvisoryCases(reader: GitHubReader, options: AdvisoryPickOptions): Promise<PickResult<TraceCase>> {
  const skipped: string[] = [];
  const advisories = [...(await reader.listAdvisories(options.repo, options.packageName))].sort((a, b) => a.ghsa_id.localeCompare(b.ghsa_id));
  const cases: TraceCase[] = [];
  for (const advisory of advisories) {
    const lines = advisoryLines(advisory, options.packageName);
    if (lines.length === 0) {
      skipped.push(`${advisory.ghsa_id}: no readable vulnerable range for ${options.packageName}`);
      continue;
    }
    const fix = await advisoryFix(reader, options.repo, advisory);
    if (fix === undefined) {
      skipped.push(`${advisory.ghsa_id}: no linked fix PR or commit`);
      continue;
    }
    cases.push({ id: advisory.ghsa_id.toLowerCase(), kind: "advisory", advisoryId: advisory.ghsa_id, ...fix, lines });
  }
  const controls = await controlCases(reader, options, new Set(cases.map((item) => item.fixPr)));
  return { cases: [...cases, ...controls], skipped };
}
