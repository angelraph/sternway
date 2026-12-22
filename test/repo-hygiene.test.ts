// The repository root holds only Sternway's own entries. A stray file (a scratch output, an experiment's a.txt)
// fails here instead of reaching a commit silently. Add a new top-level entry to the allowlist on purpose.
import { readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);

/** Tracked top-level entries. */
const TRACKED = [
  ".env.example",
  ".github",
  ".gitignore",
  ".sternway.example.yml",
  "AGENTS.md",
  "AUDIT.md",
  "LICENSE",
  "README.md",
  "SUBMISSION.md",
  "console",
  "docs",
  "eslint.config.js",
  "media",
  "package-lock.json",
  "package.json",
  "prompts",
  "runs",
  "scripts",
  "sonar-project.properties",
  "src",
  "test",
  "tsconfig.build.json",
  "tsconfig.json",
  "video",
  "vitest.config.ts",
  "worker.manifest.json",
];

/** Written by the bench commands and committed with their results. */
const BENCH_OUTPUTS = ["bench", "tracebench"];

/** Local only: git, installs, build and test outputs, runtime state, secrets (all in .gitignore), and the builder's folders. */
const LOCAL = [".git", "node_modules", "coverage", "dist", "state", ".env", ".agents", ".tirion"];

const ALLOWED = new Set([...TRACKED, ...BENCH_OUTPUTS, ...LOCAL]);

describe("repository root", () => {
  it("holds only the expected top-level entries", async () => {
    const entries = await readdir(root);
    const unexpected = entries.filter((name) => !ALLOWED.has(name));
    expect(unexpected, "unexpected entries at the repository root; delete them or add them to the allowlist").toEqual([]);
  });

  it("still has every tracked entry the allowlist names", async () => {
    const entries = new Set(await readdir(root));
    expect(TRACKED.filter((name) => !entries.has(name))).toEqual([]);
  });
});
