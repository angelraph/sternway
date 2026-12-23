// Offline link check: the links a reader can click in the docs, the Trust page and the night reports keep working.
// No network and no git. Each failure names the file and the link.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fixLinkFailures, linkTargets, relativeLinkFailures, trustFailures } from "./helpers/docs-links.js";
import { makeTempDir, removeTempDir } from "./helpers/child.js";
import { NIGHT, writeNightFixture } from "./fixtures/purser-night.js";

const repository = fileURLToPath(new URL("../", import.meta.url));

describe("links in the repository", () => {
  it("resolves every relative link and image in the documents and the night reports", () => {
    expect(relativeLinkFailures(repository)).toEqual([]);
  });

  it("names a file for every place on the Trust page", () => {
    expect(trustFailures(repository)).toEqual([]);
  });

  it("links the fixes of each night on the upstream, or by the entry in runs/upstream-links.json", () => {
    expect(fixLinkFailures(repository)).toEqual([]);
  });
});

describe("reading links", () => {
  it("finds inline links, images, reference definitions and HTML attributes, and skips code", () => {
    const markdown = [
      "See [a](docs/a.md), [b](<docs/b c.md> \"title\") and ![i](media/i.png).",
      "[![badge](media/badge.png)](https://example.com/x)",
      "A function [link](nested(1).md) and `[code](code.md)`.",
      "<img src=\"media/h.png\"> <a href='ignored.md'>x</a>",
      "[ref]: docs/ref.md \"Title\"",
      "```",
      "[fenced](fenced.md)",
      "```",
    ].join("\n");
    expect(linkTargets(markdown)).toEqual(["docs/a.md", "docs/b c.md", "media/i.png", "media/badge.png", "https://example.com/x",
      "nested(1).md", "media/h.png", "docs/ref.md"]);
  });
});

describe("link failures on a small repository", () => {
  let root: string;
  const put = async (name: string, text: string) => {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  };
  beforeEach(async () => { root = await makeTempDir("links"); });
  afterEach(async () => { await removeTempDir(root); });

  it("passes when every link resolves", async () => {
    await put("README.md", "[docs](docs/GUIDE.md#top), [home](/README.md), [site](https://example.com/a), [mail](mailto:a@b.c), [here](#x), ![i](media/i.png)");
    await put("docs/GUIDE.md", "[back](../README.md) [tpl]({{url}}) [folder](../media/)");
    await put("media/i.png", "png");
    expect(relativeLinkFailures(root)).toEqual([]);
  });

  it("names the file and the link of a relative link that does not exist, and of one that leaves the repository", async () => {
    await put("README.md", "[gone](docs/GONE.md) and [out](../../etc/passwd)");
    await put("docs/GUIDE.md", "![shot](shot.png)");
    await put("runs/2026-12-21/morning-report.md", "[OSV](advisories/1.osv.json)");
    expect(relativeLinkFailures(root)).toEqual([
      "docs/GUIDE.md: shot.png does not exist",
      "README.md: docs/GONE.md does not exist",
      "README.md: ../../etc/passwd leaves the repository",
      "runs/2026-12-21/morning-report.md: advisories/1.osv.json does not exist",
    ]);
  });

  it("reports a Trust place that is not a file", async () => {
    await put("src/a.ts", "export {};");
    await put("docs/TRUST.md", [
      "| Rule | Where enforced (file: function) | Test (file: test name) |",
      "|---|---|---|",
      "| A rule | `src/a.ts`: `run`; `src/a.ts`: `pushForBenchSonar` (calls `x`) | `src/missing.test.ts`: \"it\" |",
      "| Another | `pushForBenchSonar` | no file here |",
    ].join("\n"));
    expect(trustFailures(root)).toEqual([
      "docs/TRUST.md: src/missing.test.ts is not a file (rule: A rule)",
      "docs/TRUST.md: pushForBenchSonar is not a file (rule: Another)",
    ]);
  });

  describe("fix links in a night", () => {
    beforeEach(async () => { await writeNightFixture(join(root, "runs"), join(root, "state")); });
    const report = (name: string) => `runs/${NIGHT}/${name}`;

    it("accepts the upstream's PR link, and the fork's draft PR link", async () => {
      await put(report("morning-report.md"), "[#7343](https://github.com/acme/patient/pull/7343) and a draft [#101](https://github.com/acme/fork/pull/101)");
      expect(fixLinkFailures(root)).toEqual([]);
    });

    it("fails a fix link that points at the fork", async () => {
      await put(report("morning-report.md"), "[#7343](https://github.com/acme/fork/pull/7343)");
      expect(fixLinkFailures(root)).toEqual([
        `${report("morning-report.md")}: https://github.com/acme/fork/pull/7343 links fix #7343 on acme/fork, not on the upstream acme/patient`,
      ]);
    });

    it("fails a PR link for a fix that runs/upstream-links.json replaces", async () => {
      const url = "https://github.com/acme/patient/commit/5c081d4b7237f0eb2db9f1204dc6400e3aa1325e";
      await put("runs/upstream-links.json", JSON.stringify({ 7343: { url, reason: "GitHub no longer serves this PR." } }));
      await put(report("advisories/7343.md"), "[PR](https://github.com/acme/patient/pull/7343)");
      const failures = fixLinkFailures(root);
      expect(failures).toContain(
        `${report("advisories/7343.md")}: https://github.com/acme/patient/pull/7343 is a PR link, but runs/upstream-links.json replaces it with ${url}`);
      // The night's OSV record links the same PR, so it fails too: the replacement has to reach every file.
      expect(failures.some(failure => failure.startsWith(report("advisories/7343.osv.json")))).toBe(true);
      await put("runs/upstream-links.json", "{}");
      expect(fixLinkFailures(root)).toEqual([]);
    });
  });
});
