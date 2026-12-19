import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Journal } from "../../src/durability/journal.js";
import { killHard, makeTempDir, removeTempDir, spawnUntil } from "../helpers/child.js";

let root: string;

beforeEach(async () => {
  root = await makeTempDir("journal");
});

afterEach(async () => {
  await removeTempDir(root);
});

describe("Journal", () => {
  it("is empty when the file does not exist", async () => {
    const journal = new Journal(root);
    expect(await journal.entries()).toEqual([]);
    expect(await journal.pendingIntents()).toEqual([]);
    expect(await journal.isDone("x")).toBe(false);
  });

  it("writes one flushed line per append with key, kind, phase, ts and data", async () => {
    const journal = new Journal(root, () => new Date("2026-12-19T21:00:00.000Z"));
    await journal.recordIntent("push:a", "git.push", { branch: "sternway/sw-1-5.x" });
    await journal.recordDone("push:a");
    const lines = (await readFile(journal.path, "utf8")).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("");
    expect(JSON.parse(lines[0] ?? "")).toEqual({
      key: "push:a",
      kind: "git.push",
      phase: "intent",
      ts: "2026-12-19T21:00:00.000Z",
      data: { branch: "sternway/sw-1-5.x" },
    });
    expect(JSON.parse(lines[1] ?? "")).toEqual({
      key: "push:a",
      kind: "git.push",
      phase: "done",
      ts: "2026-12-19T21:00:00.000Z",
    });
  });

  it("tracks pending intents and done keys", async () => {
    const journal = new Journal(root);
    await journal.recordIntent("a", "git.push");
    await journal.recordIntent("b", "gh.pr.create");
    await journal.recordDone("a", { sha: "1" });
    expect((await journal.pendingIntents()).map((entry) => entry.key)).toEqual(["b"]);
    expect(await journal.isDone("a")).toBe(true);
    expect(await journal.isDone("b")).toBe(false);
  });

  it("treats a retried intent after done as pending again", async () => {
    const journal = new Journal(root);
    await journal.recordIntent("a", "git.push");
    await journal.recordDone("a");
    await journal.recordIntent("a", "git.push");
    expect((await journal.pendingIntents()).map((entry) => entry.key)).toEqual(["a"]);
  });

  it("marks a done without an intent as kind unknown", async () => {
    const journal = new Journal(root);
    const entry = await journal.recordDone("orphan");
    expect(entry.kind).toBe("unknown");
  });

  it("ignores a truncated last line and keeps appending on a fresh line", async () => {
    const journal = new Journal(root);
    await journal.recordIntent("a", "git.push");
    await journal.recordDone("a");
    await appendFile(journal.path, '{"key":"b","kind":"git.push","pha');
    expect((await journal.entries()).map((entry) => `${entry.key}:${entry.phase}`)).toEqual(["a:intent", "a:done"]);

    await journal.recordIntent("c", "gh.pr.create");
    expect((await journal.pendingIntents()).map((entry) => entry.key)).toEqual(["c"]);
  });

  it("skips lines that are JSON but not journal entries", async () => {
    const journal = new Journal(root);
    await writeFile(journal.path, '42\n{"key":"a"}\n\n{"key":"b","kind":"k","phase":"intent","ts":"t"}\n');
    expect((await journal.pendingIntents()).map((entry) => entry.key)).toEqual(["b"]);
  });

  it("rethrows read errors other than a missing file", async () => {
    const journal = new Journal(root);
    await mkdir(journal.path);
    await expect(journal.entries()).rejects.toThrow();
  });

  it("finds exactly the killed child's pending intent after a hard kill", { timeout: 30_000 }, async () => {
    const child = await spawnUntil("journal-crash-child.ts", [root], "INTENT_RECORDED");
    await killHard(child);

    const journal = new Journal(root);
    const pending = await journal.pendingIntents();
    expect(pending.map((entry) => entry.key)).toEqual(["pr:sw-1-5.x"]);
    expect(pending[0]?.kind).toBe("gh.pr.create");
    expect(await journal.isDone("push:sw-1-5.x")).toBe(true);
  });
});
