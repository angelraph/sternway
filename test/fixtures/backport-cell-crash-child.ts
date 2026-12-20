// Crash fixture for the plug test: runs one backport cell whose fake Tirion hangs in `resolve`, until killed.
// Usage: backport-cell-crash-child <args.json>
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createWrightSupervisor } from "../../src/crew/wright.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { Journal } from "../../src/durability/journal.js";
import { RunLog } from "../../src/durability/runlog.js";
import { runBackportCell, type BackportCellInput } from "../../src/workflow/backport-cell.js";
import type { TirionCommand } from "../../src/adapters/tirion.js";
import { FileGitHub, fakeOmega } from "./fake-github.js";
import { scriptedSonar, semanticClassifier } from "./cell-repo.js";

interface ChildArgs {
  input: BackportCellInput;
  runsRoot: string;
  night: string;
  tirion: TirionCommand;
  omegaLog: string;
}

const [argsPath] = process.argv.slice(2);
if (argsPath === undefined) throw new Error("usage: backport-cell-crash-child <args.json>");
const args = JSON.parse(await readFile(argsPath, "utf8")) as ChildArgs;
const { stateRoot } = args.input;

process.stdout.write("STARTED\n");
await runBackportCell(args.input, {
  checkpoints: new CheckpointStore(stateRoot),
  journal: new Journal(stateRoot),
  runLog: new RunLog(args.runsRoot, { night: args.night }),
  github: new FileGitHub(join(stateRoot, "..")).adapter(stateRoot),
  sonar: scriptedSonar(["OK"]),
  supervisor: createWrightSupervisor(stateRoot),
  tirion: args.tirion,
  omega: fakeOmega(args.omegaLog),
  classifier: semanticClassifier,
});
process.stdout.write("FINISHED\n");
