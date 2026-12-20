// Crash fixture for BackportBench resumability: runs the bench (one case) whose fake Tirion hangs in `resolve`,
// until killed. Usage: bench-crash-child <args.json>
import { readFile } from "node:fs/promises";
import type { TirionCommand } from "../../src/adapters/tirion.js";
import { runBench, type BenchRunInput } from "../../src/bench/replay.js";
import { createWrightSupervisor } from "../../src/crew/wright.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { Journal } from "../../src/durability/journal.js";
import { RunLog } from "../../src/durability/runlog.js";
import { scriptedSonar, semanticClassifier } from "./cell-repo.js";
import { fakeOmega } from "./fake-github.js";

interface ChildArgs {
  input: BenchRunInput;
  runsRoot: string;
  night: string;
  tirion: TirionCommand;
  omegaLog: string;
}

const [argsPath] = process.argv.slice(2);
if (argsPath === undefined) throw new Error("usage: bench-crash-child <args.json>");
const args = JSON.parse(await readFile(argsPath, "utf8")) as ChildArgs;
const { stateRoot } = args.input;

process.stdout.write("STARTED\n");
await runBench(args.input, {
  cellDeps: {
    checkpoints: new CheckpointStore(stateRoot),
    journal: new Journal(stateRoot),
    sonar: scriptedSonar(["OK"]),
    supervisor: createWrightSupervisor(stateRoot),
    tirion: args.tirion,
    omega: fakeOmega(args.omegaLog),
    classifier: semanticClassifier,
  },
  runLog: new RunLog(args.runsRoot, { night: args.night }),
});
process.stdout.write("FINISHED\n");
