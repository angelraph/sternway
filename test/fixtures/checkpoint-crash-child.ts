// Crash fixture: saves the same cell's checkpoint in a tight loop until it is killed.
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { makeCell } from "./cell.js";

const [stateRoot] = process.argv.slice(2);
if (stateRoot === undefined) throw new Error("usage: checkpoint-crash-child <stateRoot>");

const store = new CheckpointStore(stateRoot);
// A large evidence payload makes each write slow enough for the kill to land mid-save.
const padding = "x".repeat(256 * 1024);
for (let saves = 0; ; saves++) {
  const cell = makeCell({ updatedAt: new Date().toISOString(), evidenceDir: `evidence/${saves}/${padding}` });
  await store.save({ cell, lastDoneStep: "pick", savedAt: cell.updatedAt });
  if (saves === 0) process.stdout.write("SAVING\n");
}
