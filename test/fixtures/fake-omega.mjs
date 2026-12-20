// A stand-in for the Omega CLI's `delegated-work` receipts, run by absolute path as:
//   node fake-omega.mjs --fake-log <calls.jsonl> [--fake-gate pass|fail] [--fake-fail <subcommand>] delegated-work <subcommand> ...
// Each call is appended to the log. Every subcommand prints `{ record: { id } }` as `--json` does; patch-release-gate
// exits 0 with a consolidated gate (pass) or 1 with Omega's blocked reason (fail); --fake-fail makes one subcommand exit 1.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const take = (flag) => {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const [, found] = argv.splice(index, 2);
  return found;
};

const log = take("--fake-log");
const gate = take("--fake-gate") ?? "pass";
const failing = take("--fake-fail");
const [group, subcommand, ...rest] = argv;
if (log === undefined || group !== "delegated-work" || subcommand === undefined) {
  process.stderr.write("usage: fake-omega --fake-log <file> delegated-work <subcommand> ...\n");
  process.exit(2);
}

const count = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "").length : 0;
appendFileSync(log, `${JSON.stringify({ subcommand, args: rest })}\n`);
const id = `odw-fake-${subcommand}-${count + 1}`;

if (failing === subcommand) {
  process.stderr.write(`fake omega: ${subcommand} failed\n`);
  process.exit(1);
}
if (subcommand === "patch-release-gate") {
  const passed = gate === "pass";
  const summary = passed
    ? { status: "consolidated", blocked: false, consolidated: true }
    : { status: "rejected", blocked: true, consolidated: false, blockedReason: "Rest-cycle consolidation status is needs_review." };
  process.stdout.write(JSON.stringify({ record: { id, status: summary.status, summary } }));
  process.exit(passed ? 0 : 1);
}
process.stdout.write(JSON.stringify({ record: { id, status: "succeeded" } }));
