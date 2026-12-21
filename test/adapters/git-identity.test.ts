import { describe, expect, it } from "vitest";
import { DEFAULT_GIT_IDENTITY, authorAndCommitterEnv, committerEnv, resolveGitIdentity } from "../../src/adapters/git-identity.js";
import { loadConfig } from "../../src/config.js";

const MINIMAL = ["source: main", "lines: [1.x]", 'since: "2026-12-01"', "tests: { suite: npm test }", "package: { ecosystem: npm, name: p }", "sonar: { organization: o, projectKey: p }"];

describe("git identity", () => {
  it("defaults to Sternway's noreply identity, in the config and without one", () => {
    expect(DEFAULT_GIT_IDENTITY).toEqual({ name: "Sternway", email: "sternway@users.noreply.github.com" });
    expect(resolveGitIdentity(undefined, {})).toEqual(DEFAULT_GIT_IDENTITY);
    expect(loadConfig(MINIMAL.join("\n")).git.identity).toEqual(DEFAULT_GIT_IDENTITY);
  });

  it("takes git.identity from .sternway.yml, and the environment over both, field by field", () => {
    const configured = loadConfig([...MINIMAL, "git: { identity: { name: Backports, email: backports@example.org } }"].join("\n")).git.identity;
    expect(resolveGitIdentity(configured, {})).toEqual({ name: "Backports", email: "backports@example.org" });
    expect(resolveGitIdentity(configured, { STERNWAY_GIT_NAME: " Ops ", STERNWAY_GIT_EMAIL: "" })).toEqual({ name: "Ops", email: "backports@example.org" });
    expect(resolveGitIdentity(undefined, { STERNWAY_GIT_EMAIL: "ops@example.org" })).toEqual({ name: "Sternway", email: "ops@example.org" });
    expect(() => loadConfig([...MINIMAL, "git: { identity: { name: '' } }"].join("\n"))).toThrow(/git\.identity\.name/);
  });

  it("sets only the committer for a pick, author and committer for an own commit", () => {
    const id = { name: "N", email: "e@x" };
    expect(committerEnv(id)).toEqual({ GIT_COMMITTER_NAME: "N", GIT_COMMITTER_EMAIL: "e@x" });
    expect(authorAndCommitterEnv(id)).toEqual({ GIT_AUTHOR_NAME: "N", GIT_AUTHOR_EMAIL: "e@x", GIT_COMMITTER_NAME: "N", GIT_COMMITTER_EMAIL: "e@x" });
  });
});
