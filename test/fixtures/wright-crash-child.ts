// Crash fixture: runs the Wright with a fake tirion that hangs after logging its session id, until killed.
import { readFile } from "node:fs/promises";
import { createWrightSupervisor, runWright, type WrightInput } from "../../src/crew/wright.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { RunLog } from "../../src/durability/runlog.js";
import { fakeTirion } from "./wright-repo.js";

const [inputPath, runsRoot] = process.argv.slice(2);
if (inputPath === undefined || runsRoot === undefined) throw new Error("usage: wright-crash-child <input.json> <runsRoot>");

const input = JSON.parse(await readFile(inputPath, "utf8")) as WrightInput;
process.stdout.write("STARTED\n");
await runWright(input, {
  supervisor: createWrightSupervisor(input.stateRoot),
  tirion: fakeTirion("hang"),
  checkpoints: new CheckpointStore(input.stateRoot),
  runLog: new RunLog(runsRoot, { night: "2026-12-19" }),
});
