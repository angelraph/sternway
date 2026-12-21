// Crash fixture for `sternway audit` resumability: audits fix #1 on its lines with the real test runner, but hangs
// (printing HANGING) when the test run reaches the line in args.hangOn, until killed.
// Usage: audit-crash-child <args.json>
import { readFile } from "node:fs/promises";
import { runAudit } from "../../src/audit/audit.js";
import { runShellCommand, type CommandRunner } from "../../src/crew/surveyor.js";
import { auditConfig } from "./audit-repo.js";

interface ChildArgs {
  clone: string;
  stateRoot: string;
  runsRoot: string;
  lines: string[];
  hangOn: string;
}

const [argsPath] = process.argv.slice(2);
if (argsPath === undefined) throw new Error("usage: audit-crash-child <args.json>");
const args = JSON.parse(await readFile(argsPath, "utf8")) as ChildArgs;

const runner: CommandRunner = async (command, options) => {
  if (options.cwd.includes(`sw-1-${args.hangOn}`)) {
    process.stdout.write("HANGING\n");
    await new Promise(() => undefined);
  }
  return runShellCommand(command, options);
};

await runAudit({ only: 1, lines: args.lines }, { config: auditConfig(args.lines), clone: args.clone, repoRef: { owner: "acme", repo: "patient" }, stateRoot: args.stateRoot, runsRoot: args.runsRoot, runner });
process.stdout.write("FINISHED\n");
