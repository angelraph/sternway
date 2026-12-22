// SPEC section 8 checks that read the code itself: nothing in src can merge or mark a PR ready, and Omega
// comes only from @future-agi packages. docs/TRUST.md maps every rule to its code and its test.
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url);
const srcDir = fileURLToPath(new URL("src/", root));

/** GitHub REST and GraphQL calls (and the git verb) that would merge a PR or take it out of draft. */
const FORBIDDEN = [
  { what: "REST merge (Octokit)", pattern: /\b(?:pulls|repos)\.merge\b/ },
  { what: "REST merge endpoint", pattern: /\/pulls\/[^/\s]+\/merge\b|\/merges\b/ },
  { what: "GraphQL merge or auto-merge", pattern: /\bmergePullRequest\b|\benablePullRequestAutoMerge\b/i },
  { what: "mark ready for review", pattern: /ready_for_review|markPullRequestReadyForReview|markReady/i },
  { what: "draft: false", pattern: /\bdraft"?\s*:\s*false\b/ },
  { what: "git merge", pattern: /\["merge"|git\("merge"|"git merge/ },
];

async function sourceFiles(): Promise<{ path: string; text: string }[]> {
  const names = (await readdir(srcDir, { recursive: true })).filter((name) => name.endsWith(".ts"));
  return Promise.all(names.map(async (name) => ({ path: name.replaceAll("\\", "/"), text: await readFile(srcDir + name, "utf8") })));
}

describe("never merges, never marks a PR ready", () => {
  it("has no merge endpoint, no ready-for-review call and no draft: false anywhere in src", async () => {
    const files = await sourceFiles();
    expect(files.length).toBeGreaterThan(30);
    const hits = files.flatMap(({ path, text }) => FORBIDDEN.filter(({ pattern }) => pattern.test(text)).map(({ what }) => `${path}: ${what}`));
    expect(hits).toEqual([]);
  });

  it("uses the word merge as a command only for Omega's delegated-work receipt, never for GitHub or git", async () => {
    const lines = (await sourceFiles()).flatMap(({ path, text }) =>
      text
        .split("\n")
        .filter((line) => line.includes('"merge"'))
        .map((line) => ({ path, line })),
    );
    expect(lines.map(({ path }) => path)).toEqual(["crew/registrar.ts"]);
    for (const { line } of lines) expect(line).toContain('"delegated-work", "merge"');
  });

  it("catches each forbidden call in a sample", () => {
    const samples = [
      "await octokit.pulls.merge({ owner, repo, pull_number })",
      'client.request("PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge")',
      "mutation { enablePullRequestAutoMerge(input: $input) { clientMutationId } }",
      "await octokit.pulls.update({ ...repo, draft: false })",
      "markPullRequestReadyForReview",
      'await git(["merge", "--no-ff", branch])',
    ];
    for (const sample of samples) expect(FORBIDDEN.some(({ pattern }) => pattern.test(sample)), sample).toBe(true);
  });
});

describe("upstream only builds links", () => {
  it("never lets an adapter read config.upstream", async () => {
    const adapters = (await sourceFiles()).filter(({ path }) => path.startsWith("adapters/"));
    expect(adapters.length).toBeGreaterThan(3);
    expect(adapters.filter(({ text }) => /upstream/i.test(text)).map(({ path }) => path)).toEqual([]);
  });
});

describe("Omega packages", () => {
  it("come only from @future-agi: no @omega/ package in package.json or package-lock.json", async () => {
    const manifest = await readFile(new URL("package.json", root), "utf8");
    const lock = await readFile(new URL("package-lock.json", root), "utf8");
    expect(manifest).not.toContain('"@omega/');
    expect(lock).not.toContain('"@omega/');
    expect(lock).not.toContain("node_modules/@omega/");
    const pkg = JSON.parse(manifest) as { dependencies: Record<string, string> };
    const omega = Object.keys(pkg.dependencies).filter((name) => name.includes("omega"));
    expect(omega.length).toBeGreaterThan(0);
    for (const name of omega) expect(name.startsWith("@future-agi/")).toBe(true);
  });
});
