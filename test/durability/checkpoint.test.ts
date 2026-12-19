import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointError, CheckpointStore, type CellCheckpoint } from "../../src/durability/checkpoint.js";
import { makeCell } from "../fixtures/cell.js";
import { killHard, makeTempDir, removeTempDir, spawnUntil } from "../helpers/child.js";

let root: string;
let store: CheckpointStore;

beforeEach(async () => {
  root = await makeTempDir("checkpoint");
  store = new CheckpointStore(root);
});

afterEach(async () => {
  await removeTempDir(root);
});

function checkpointFor(id: `sw-${number}-${string}`, step: CellCheckpoint["lastDoneStep"] = "pick"): CellCheckpoint {
  return { cell: makeCell({ id }), lastDoneStep: step, savedAt: "2026-12-19T21:00:00.000Z" };
}

describe("CheckpointStore", () => {
  it("saves to state/cells/<cellId>.checkpoint.json and loads it back", async () => {
    const checkpoint = checkpointFor("sw-7343-5.x");
    await store.save(checkpoint);
    const path = join(root, "cells", "sw-7343-5.x.checkpoint.json");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(checkpoint);
    expect(await store.load("sw-7343-5.x")).toEqual(checkpoint);
  });

  it("overwrites in place and leaves no temp files behind", async () => {
    await store.save(checkpointFor("sw-7343-5.x", "pick"));
    await store.save(checkpointFor("sw-7343-5.x", "resolve"));
    expect((await store.load("sw-7343-5.x"))?.lastDoneStep).toBe("resolve");
    expect(await readdir(store.cellsDir)).toEqual(["sw-7343-5.x.checkpoint.json"]);
  });

  it("returns undefined for a missing checkpoint", async () => {
    expect(await store.load("sw-1-4.x")).toBeUndefined();
  });

  it.each([
    ["not JSON", "{ half"],
    ["JSON without a cell", '{"savedAt":"x"}'],
    ["JSON that is not an object", "null"],
  ])("throws CheckpointError for a corrupt file (%s)", async (_label, text) => {
    await mkdir(store.cellsDir, { recursive: true });
    await writeFile(store.pathFor("sw-1-4.x"), text);
    await expect(store.load("sw-1-4.x")).rejects.toThrow(CheckpointError);
    await expect(store.load("sw-1-4.x")).rejects.toThrow(/corrupt checkpoint .*sw-1-4\.x/);
  });

  it("throws when a file holds another cell", async () => {
    await mkdir(store.cellsDir, { recursive: true });
    await writeFile(store.pathFor("sw-1-4.x"), JSON.stringify(checkpointFor("sw-2-4.x")));
    await expect(store.load("sw-1-4.x")).rejects.toThrow(/holds cell "sw-2-4.x"/);
  });

  it("refuses cell ids that could escape the cells folder", () => {
    expect(() => store.pathFor("sw-1-../../etc")).toThrow(CheckpointError);
  });

  it("rethrows read errors other than a missing file", async () => {
    await mkdir(store.pathFor("sw-1-4.x"), { recursive: true });
    await expect(store.load("sw-1-4.x")).rejects.not.toBeInstanceOf(CheckpointError);
  });

  it("lists every checkpoint sorted by cell id, ignoring temp and foreign files", async () => {
    expect(await store.list()).toEqual([]);
    await store.save(checkpointFor("sw-9-5.x"));
    await store.save(checkpointFor("sw-1-4.x"));
    await writeFile(join(store.cellsDir, "sw-1-4.x.checkpoint.json.123.ab.tmp"), "{ half");
    await writeFile(join(store.cellsDir, "notes.txt"), "hello");
    await writeFile(join(store.cellsDir, "bad id.checkpoint.json"), "{}");
    expect((await store.list()).map((checkpoint) => checkpoint.cell.id)).toEqual(["sw-1-4.x", "sw-9-5.x"]);
  });

  it("rethrows list errors other than a missing folder", async () => {
    await writeFile(join(root, "cells"), "not a directory");
    await expect(store.list()).rejects.toThrow();
  });

  it("removes the temp file when the rename fails", async () => {
    await mkdir(store.pathFor("sw-1-4.x"), { recursive: true });
    await writeFile(join(store.pathFor("sw-1-4.x"), "occupied"), "x");
    await expect(store.save(checkpointFor("sw-1-4.x"))).rejects.toThrow();
    expect((await readdir(store.cellsDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  }, 10_000);

  it("never leaves a half-written checkpoint when the writer is killed mid-save", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 5; round++) {
      const child = await spawnUntil("checkpoint-crash-child.ts", [root], "SAVING");
      await new Promise((resolve) => setTimeout(resolve, 20 + round * 37));
      await killHard(child);

      const checkpoint = await store.load("sw-7343-5.x");
      expect(checkpoint?.cell.id).toBe("sw-7343-5.x");
      expect(checkpoint?.lastDoneStep).toBe("pick");
      expect((await store.list()).map((saved) => saved.cell.id)).toEqual(["sw-7343-5.x"]);
    }
  });
});
