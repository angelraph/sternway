// A stand-in for the tirion CLI (like cookbook 52's reviewer-cli). Run as:
//   node fake-tirion.mjs --fake <mode> --fake-git <absolute git path> [--fake-edit <path>] [--fake-lines <n>]
//        [--fake-text-b64 <base64 text appended instead of the lines>] [--fake-take <sha>:<path checked out from sha>] <tirion args...>
// git is run by the absolute path the test passes, never looked up on PATH (Sonar S4036).
// It reads the tirion flags Sternway passes (--cd, --prompt @file, --result-file, --resume, --timeout),
// logs each call to <cd>/.sternway/fake-calls.jsonl and behaves by mode:
//   ok         log the session id, append lines to a file, commit with the task's trailer, write the result, exit 0
//   hang       log the session id, write <cd>/.sternway/fake.pid, never exit
//   timeout    log the session id, honour --timeout, then exit 143 (as tirion does)
//   exit75-once / exit1-once   the first call exits 75 / 1, later calls behave as ok
//   exit1      always exit 1
//   usage      exit 2 (usage error)
//   no-commit  exit 0 without committing
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const argv = process.argv.slice(2);
const value = (flag) => {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
};

const mode = value("--fake") ?? "ok";
const cd = value("--cd") ?? process.cwd();
const resultFile = value("--result-file");
const resume = value("--resume");
const timeoutSec = Number(value("--timeout") ?? "900");
const taskFile = (value("--prompt") ?? "@").slice(1);
const editPath = value("--fake-edit") ?? "src/sem.js";
const lines = Number(value("--fake-lines") ?? "1");
const gitPath = value("--fake-git");
const textB64 = value("--fake-text-b64");
const take = value("--fake-take");
const dir = join(cd, ".sternway");

appendFileSync(join(dir, "fake-calls.jsonl"), `${JSON.stringify({ mode, argv, resume: resume ?? null, env: Object.keys(process.env).sort((a, b) => a.localeCompare(b)) })}\n`);

const sessionId = resume ?? `sess_fake${process.pid}`;
process.stderr.write(`session ${sessionId} (fake tirion)\n`);

function writeResult(classification, costUsd) {
  if (resultFile !== undefined) writeFileSync(resultFile, JSON.stringify({ session_id: sessionId, exit_classification: classification, cost: { total_cost_usd: costUsd } }));
}

/** Counts calls per worktree so "-once" modes fail only the first time. */
function firstCall() {
  const counter = join(dir, "fake-count");
  const count = existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0;
  writeFileSync(counter, String(count + 1));
  return count === 0;
}

function resolveAndCommit() {
  const trailer = readFileSync(taskFile, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("Sternway-Cell:"));
  const added = textB64 === undefined ? Array.from({ length: lines }, (_, i) => `// backported line ${i + 1}\n`).join("") : Buffer.from(textB64, "base64").toString("utf8");
  appendFileSync(join(cd, editPath), added);
  if (gitPath === undefined || !isAbsolute(gitPath)) throw new Error("fake tirion needs --fake-git <absolute path of git>");
  execFileSync(gitPath, ["add", "--", editPath], { cwd: cd });
  if (take !== undefined) {
    const colon = take.indexOf(":");
    const path = take.slice(colon + 1);
    execFileSync(gitPath, ["checkout", take.slice(0, colon), "--", path], { cwd: cd });
    execFileSync(gitPath, ["add", "--", path], { cwd: cd });
  }
  execFileSync(gitPath, ["commit", "-q", "-m", `fix: backport\n\n${trailer}`], { cwd: cd });
}

function ok() {
  if (mode !== "no-commit") resolveAndCommit();
  writeResult("success", 0.25);
  process.exit(0);
}

switch (mode) {
  case "hang":
    writeFileSync(join(dir, "fake.pid"), String(process.pid));
    setInterval(() => {}, 60_000);
    break;
  case "timeout":
    setTimeout(() => {
      writeResult("timed_out", 0.1);
      process.exit(143);
    }, timeoutSec * 1000);
    break;
  case "exit75-once":
    if (firstCall()) {
      writeResult("connection_lost", 0.05);
      process.exit(75);
    }
    ok();
    break;
  case "exit1-once":
    if (firstCall()) {
      writeResult("failed", 0.05);
      process.exit(1);
    }
    ok();
    break;
  case "exit1":
    writeResult("failed", 0.05);
    process.exit(1);
    break;
  case "usage":
    process.stderr.write("error: unexpected argument '--bogus'\n");
    process.exit(2);
    break;
  default:
    ok();
}
